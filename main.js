const { app, BrowserWindow, ipcMain, screen, Menu, globalShortcut, shell, Tray, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const prompts = require('./prompts');
const todos = require('./todos');
const shared = require('./shared');
const claudeToken = require('./claude-token');
const priorities = require('./priorities');

if (!app.isPackaged) {
  // Run from source, Bunny keeps the settings folder it has always used.
  app.setPath('userData', path.join(app.getPath('appData'), 'content-bunny'));
}
// Installed, the app's own files are read-only (inside app.asar), so logs and Claude's working
// folder live in the user's settings folder; run from source, they stay next to the code.
const WORK_DIR = app.isPackaged ? app.getPath('userData') : __dirname;
fs.mkdirSync(WORK_DIR, { recursive: true });
const logPath = path.join(WORK_DIR, 'bunny.log');
// The log is for troubleshooting only: past 1 MB it starts over, keeping one older file.
function appendLog(line) {
  try {
    try { if (fs.statSync(logPath).size > 1024 * 1024) fs.renameSync(logPath, `${logPath}.old`); } catch {}
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}
// Main-process errors would otherwise vanish (Bunny runs without a console).
const logError = (e) => appendLog(`main error: ${e && e.stack || e}`);
process.on('uncaughtException', logError);
process.on('unhandledRejection', logError);

// Keep drawing when Windows thinks the transparent window is covered or idle;
// otherwise Chromium pauses painting and the bunny vanishes.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// The creatures are small 2D drawings, so the CPU draws them easily; skipping the GPU
// process saves ~120 MB.
app.disableHardwareAcceleration();
// Fold the helper processes (graphics, network) into the main one instead of separate processes.
app.commandLine.appendSwitch('in-process-gpu');
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');

const SUMMON_KEY = 'CommandOrControl+Alt+B';
const HOME_OFFSET = 40;
// Sits low, feet just above the taskbar.
const HOME_DROP = 40;

const W = 280;
const H = 500;
const CLAUDE_TIMEOUT_MS = 5 * 60 * 1000;

let win;
// The rabbit hole is off until the user switches it on (it sends window titles to Claude).
let state = { date: null, sessionId: null, sessionStarted: false, fired: {}, lastMessage: null, watch: false, focus: null };
let queue = Promise.resolve();

// ---------- persistence ----------
const statePath = () => path.join(app.getPath('userData'), 'state.json');
function loadState() {
  try { state = { ...state, ...JSON.parse(fs.readFileSync(statePath(), 'utf8')) }; } catch {}
}
function saveState() {
  try { shared.writeAtomic(statePath(), JSON.stringify(state, null, 2)); } catch (e) { logError(e); }
}

// ---------- finding the Claude CLI ----------
function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function findClaude() {
  if (process.env.CLAUDE_BIN && fs.existsSync(process.env.CLAUDE_BIN)) return process.env.CLAUDE_BIN;
  const home = app.getPath('home');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  for (const c of [path.join(home, '.local', 'bin', 'claude.exe'), path.join(appData, 'npm', 'claude.cmd')]) {
    if (fs.existsSync(c)) return c;
  }
  // Installed some other way (winget, a custom npm folder): look along the PATH.
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of ['claude.exe', 'claude.cmd']) {
      const c = path.join(dir.replace(/"/g, ''), name);
      if (fs.existsSync(c)) return c;
    }
  }
  // The copy bundled with the Claude desktop app lives in a versioned folder; pick the newest.
  const bundled = path.join(appData, 'Claude', 'claude-code');
  try {
    const versions = fs.readdirSync(bundled).filter((v) => /^\d/.test(v)).sort(compareVersions).reverse();
    for (const v of versions) {
      for (const sub of fs.readdirSync(path.join(bundled, v))) {
        const exe = path.join(bundled, v, sub, 'claude.exe');
        if (fs.existsSync(exe)) return exe;
      }
    }
  } catch {}
  return null;
}

// claude.exe runs directly. The npm version is a .cmd, which only runs through cmd.exe, so it and its
// arguments need quotes there (a user folder like "C:\\Users\\Jane Doe" has a space in it).
function spawnClaude(bin, args, env) {
  const viaCmd = /\.(cmd|bat)$/i.test(bin);
  const q = (s) => `"${String(s).replace(/"/g, '')}"`;
  return spawn(viaCmd ? q(bin) : bin, viaCmd ? args.map(q) : args, { cwd: WORK_DIR, shell: viaCmd, windowsHide: true, ...(env ? { env } : {}) });
}
// Stopping the npm version means stopping what cmd.exe started too.
function stopClaude(child) {
  if (child.spawnargs[0] && /cmd\.exe/i.test(child.spawnfile)) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
  else child.kill();
}
// Only these tools exist for a call, whatever the user's own Claude Code settings allow.
const toolNames = (tools) => [...new Set(tools.map((t) => t.split('(')[0]))].join(',');

const isAuthError = (s) => /authenticat|not logged in|\/login|oauth|invalid api key|401/i.test(s);
const LOGIN_EXPIRED = 'I can\'t reach Claude: the Claude login has expired. Right-click me and choose "🔑 Year-long Claude login…" to fix it in a minute.';

function runClaude(prompt, tools = chatTools()) {
  // With the year-long token first; if that's rejected, once more with the normal login.
  // A call that ran out of time (often because the computer went to sleep) gets one more try.
  const job = () => attempt(true).then((r) => (r.timedOut ? attempt(true) : r))
    .then((r) => (r.authFailed && claudeToken.has() ? attempt(false) : r))
    .then((r) => {
      noteHealth(r);
      return r.authFailed ? { ok: false, text: LOGIN_EXPIRED } : r;
    });
  const attempt = (useToken) => new Promise((resolve) => {
    const bin = findClaude();
    if (!bin) return resolve({ ok: false, missing: true, text: "I can't find Claude Code on this computer, so I can't think right now." });

    // --strict-mcp-config with no config: the bunny loads none of the user's MCP servers.
    const args = ['-p', '--output-format', 'text', '--strict-mcp-config'];
    if (state.sessionId && state.sessionStarted) args.push('--resume', state.sessionId);
    else {
      state.sessionId = crypto.randomUUID();
      args.push('--session-id', state.sessionId);
    }
    args.push('--tools', toolNames(tools));
    if (tools.length) args.push('--allowedTools', ...tools);

    const child = spawnClaude(bin, args, claudeToken.env(useToken));
    let out = '', err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stopClaude(child); }, CLAUDE_TIMEOUT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, text: `Couldn't start Claude: ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) {
        state.sessionStarted = true;
        saveState();
        return resolve({ ok: true, text: out.trim() });
      }
      // A failed first call leaves no usable session behind.
      if (!state.sessionStarted) state.sessionId = null;
      const detail = (err || out).trim();
      if (timedOut) return resolve({ ok: false, timedOut: true, text: 'Claude took too long to answer, so I stopped waiting. Please try again.' });
      if (isAuthError(detail)) return resolve({ ok: false, authFailed: true });
      if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|can't reach the API/i.test(detail)) return resolve({ ok: false, text: "I can't reach Claude right now. Check your internet connection, then try again." });
      resolve({ ok: false, text: `Something went wrong (exit ${code}).\n${detail.slice(0, 400)}` });
    });
    child.stdin.end(prompt);
  });

  const p = queue.then(job);
  queue = p.catch(() => {});
  return p;
}

// One-off call outside the chat session, on the small fast model, with no tools allowed.
function runClaudeOnce(prompt, useToken = true) {
  return new Promise((resolve) => {
    const bin = findClaude();
    if (!bin) { noteHealth({ missing: true }); return resolve({ ok: false, text: '' }); }
    const child = spawnClaude(bin, ['-p', '--output-format', 'text', '--strict-mcp-config', '--model', 'haiku', '--tools', ''], claudeToken.env(useToken));
    let out = '', err = '';
    const timer = setTimeout(() => stopClaude(child), 90 * 1000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false, text: '' }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && useToken && claudeToken.has() && isAuthError(`${out}\n${err}`)) return resolve(runClaudeOnce(prompt, false));
      const r = { ok: code === 0, text: out.trim(), authFailed: code !== 0 && isAuthError(`${out}\n${err}`) };
      noteHealth(r);
      resolve(r);
    });
    child.stdin.end(prompt);
  });
}

// ---------- health: when Bunny can't do its job, it shows a headache instead of failing quietly ----------
// problem: 'missing' (no Claude Code), 'login' (signed out), 'stuck' (its schedule keeps failing).
let health = null;
const HEALTH_TEXT = {
  missing: '🤕 I need Claude Code to think. Install it, then check again.',
  login: "🤕 I can't reach Claude. Please sign in again.",
  stuck: "🤕 Something's stuck. A restart should fix it.",
};
function setHealth(problem) {
  const next = problem ? { problem, text: HEALTH_TEXT[problem] } : null;
  if ((health && health.problem) === (next && next.problem)) return;
  health = next;
  if (health) logError(`health: ${health.problem}`);
  if (win && !win.isDestroyed()) win.webContents.send('health', health);
  updateTray();
}
function noteHealth(r) {
  if (r.missing) setHealth('missing');
  else if (r.authFailed) setHealth('login');
  else if (r.ok && health && health.problem !== 'stuck') setHealth(null);
}
// A quick check that costs nothing: is Claude Code installed, and is someone signed in?
function checkClaude() {
  return new Promise((resolve) => {
    const bin = findClaude();
    if (!bin) { setHealth('missing'); return resolve(); }
    // "auth status" still says logged in after a login has expired, so once a real call was refused
    // only another real call can show that it works again (runClaudeOnce updates the health itself).
    if (health && health.problem === 'login') return runClaudeOnce('Reply with just: ok').then(resolve);
    if (claudeToken.has()) { if (health && health.problem !== 'stuck') setHealth(null); return resolve(); }
    const child = spawnClaude(bin, ['auth', 'status']);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve());
    child.on('close', () => {
      try {
        const loggedIn = JSON.parse(out).loggedIn;
        if (!loggedIn) setHealth('login');
        else if (health && health.problem !== 'stuck') setHealth(null);
      } catch {}
      resolve();
    });
  });
}
// The rabbit hole is opt-in: the first-run tour or the right-click menu switches it on.
function setWatch(on) {
  state.watch = !!on;
  saveState();
  state.watch ? startWatcher() : stopWatcher();
}
ipcMain.on('set-watch', (_e, on) => setWatch(on));
// First-run tour: shown once. Anyone who already set up their priorities has met Bunny before.
ipcMain.handle('tour-get', () => !state.toured && !priorities.load().priorities.length);
ipcMain.on('tour-done', () => { state.toured = true; saveState(); });

ipcMain.handle('health-get', () => health);
ipcMain.handle('health-check', async () => { await checkClaude(); return health; });
ipcMain.on('health-action', (_e, kind) => {
  const bin = findClaude();
  if (kind === 'signin' && bin) {
    openConsole('Claude sign-in', `& '${bin.replace(/'/g, "''")}' auth login`);
  } else if (kind === 'token') startTokenSetup();
  else if (kind === 'install') shell.openExternal('https://claude.com/product/claude-code');
  else if (kind === 'restart') { app.relaunch(); app.exit(0); }
});

// ---------- the year-long Claude login (claude setup-token) ----------
// Opens a PowerShell window running `claude setup-token`; the user pastes the token into the chat.
function startTokenSetup() {
  const bin = findClaude();
  if (!bin) return send('message', { kind: 'token', text: "I can't find Claude Code on this computer.", ok: false, at: Date.now() });
  openConsole('Claude login', `& '${bin.replace(/'/g, "''")}' setup-token`);
  send('token-setup');
}
// A visible PowerShell window of its own. The line goes to cmd verbatim: when Node escaped the
// window title's quotes, cmd misread the line and no window ever appeared.
function openConsole(title, command) {
  spawn('cmd.exe', ['/c', `start "${title}" powershell.exe -NoExit -Command "${command}"`],
    { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
}
ipcMain.handle('token-save', async (_e, raw) => {
  const token = String(raw || '').replace(/\s+/g, '');   // a wrapped copy may carry line breaks
  if (!/^sk-ant-[\w-]{20,}$/.test(token)) return { ok: false, text: 'That doesn\'t look like a Claude token. It starts with sk-ant- and is one long line.' };
  const prev = claudeToken.load();
  claudeToken.save(token);
  const res = await runClaudeOnce('Reply with just: ok', true);
  if (res.ok) return { ok: true, text: `Connected 🔑 This login lasts about a year. I'll remind you two weeks before it runs out.` };
  if (prev) claudeToken.save(prev.token); else claudeToken.clear();
  return { ok: false, text: 'Claude didn\'t accept that token. Try making a new one.' };
});
// Two weeks before the token runs out, Bunny says so once a day.
function checkTokenAge() {
  const left = claudeToken.daysLeft();
  if (left === null || left > 14 || state.fired.tokenWarn) return;
  state.fired.tokenWarn = true;
  state.lastMessage = {
    kind: 'token', ok: true, at: Date.now(), seen: false, actions: [],
    text: left > 0
      ? `🔑 Your year-long Claude login runs out in ${left} day${left === 1 ? '' : 's'}. Right-click me and choose "🔑 Year-long Claude login…" to renew it (about a minute).`
      : '🔑 Your year-long Claude login has run out. Right-click me and choose "🔑 Year-long Claude login…" to renew it.',
  };
  pushLog('bunny', state.lastMessage.text);
  saveState();
  send('message', state.lastMessage);
}

// ---------- Mad Hatter: the idea hat ----------
const hatPath = shared.sharedPath('idea-hat.json');
function readHat() {
  try { return JSON.parse(fs.readFileSync(hatPath, 'utf8')); } catch { return []; }
}
// Before a change the file must read cleanly: a failed read must never be saved over the ideas.
function readHatForChange() {
  return fs.existsSync(hatPath) ? JSON.parse(fs.readFileSync(hatPath, 'utf8')) : [];
}
function writeHat(list) {
  shared.writeAtomic(hatPath, JSON.stringify(list, null, 2));
}
function hatContext(instruction) {
  const list = readHat().slice(0, 20);
  if (!list.length) return '';
  return `\n\nIdeas the user dropped into their idea hat (newest first):\n${list.map((i) => `- ${i.text}`).join('\n')}\n${instruction}`;
}

// ---------- Rabbit hole: which window is in front, kept in memory only ----------
const SAMPLE_MS = 5000;
const timeline = [];   // { app, title, start, end }
let watcher = null;
let quitting = false;
// One AI check an hour at most, looking back over the same hour.
const HOLE_EVERY_MIN = 60;
let lastHoleCheck = 0, holeQuietUntil = 0, holeChecking = false;

function startWatcher() {
  if (watcher || !state.watch) return;
  watcher = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'watch-window.ps1')], { windowsHide: true });
  let buf = '';
  watcher.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onWindowSample(line);
    }
  });
  watcher.on('exit', () => {
    watcher = null;
    if (state.watch && !quitting) setTimeout(startWatcher, 10000);
  });
}
function stopWatcher() {
  if (watcher) { watcher.kill(); watcher = null; }
  timeline.length = 0;
}

function onWindowSample(line) {
  let s;
  try { s = JSON.parse(line); } catch { return; }
  const t = Date.now();
  // Away from the keyboard, or looking at the bunny itself: not work time.
  if (s.idle > 300 || !s.title || ['Bunny', 'Content Bunny'].includes(s.title)) return;
  const title = s.title.slice(0, 120);
  const last = timeline[timeline.length - 1];
  if (last && last.app === s.app && last.title === title && t - last.end < SAMPLE_MS * 2) last.end = t + SAMPLE_MS;
  else timeline.push({ app: s.app, title, start: t, end: t + SAMPLE_MS });
  while (timeline.length && timeline[0].end < t - 2 * 3600 * 1000) timeline.shift();
}

function activitySummary(minutes) {
  const since = Date.now() - minutes * 60000;
  const rows = timeline.filter((s) => s.end > since).map((s) => ({ ...s, start: Math.max(s.start, since) }));
  const byKey = new Map();
  for (const s of rows) {
    const k = `${s.app} | ${s.title}`;
    byKey.set(k, (byKey.get(k) || 0) + s.end - s.start);
  }
  return {
    activeMin: rows.reduce((a, s) => a + s.end - s.start, 0) / 60000,
    lines: [...byKey].sort((a, b) => b[1] - a[1]).slice(0, 25)
      .map(([k, ms]) => `${Math.max(1, Math.round(ms / 60000))} min  ${k}`),
    recent: rows.slice(-8).map((s) => `${s.app} | ${s.title}`),
  };
}

async function maybeCheckHole() {
  if (!state.watch || holeChecking) return;
  const t = Date.now();
  if (new Date().getHours() < 8 || t < holeQuietUntil) return;
  if (t - lastHoleCheck < HOLE_EVERY_MIN * 60000) return;
  const sum = activitySummary(HOLE_EVERY_MIN);
  if (sum.activeMin < 30) return;   // only when they've actually been working a while
  lastHoleCheck = t;
  holeChecking = true;
  const res = await runClaudeOnce(prompts.rabbitHole(state.focus && state.focus.goal, sum, state.focusOk || [],
    prompts.aboutUser(priorities.load()), todos.pending().map((t) => t.text)));
  holeChecking = false;
  lastHoleWindows = sum.lines.slice(0, 4).map((l) => l.replace(/^\d+ min\s+/, ''));
  const m = res.ok && res.text.match(/\{[\s\S]*\}/);
  if (!m) return;
  let v;
  try { v = JSON.parse(m[0]); } catch { return; }
  if (v.status === 'rabbit_hole' || v.status === 'maybe') {
    holeQuietUntil = Date.now() + 60 * 60000;
    pushLog('bunny', `🕳️ ${String(v.message || '').slice(0, 300)}`);
    saveState();
    send('rabbit-hole', { status: v.status, message: String(v.message || '').slice(0, 300) });
  }
}

// ---------- scheduled check-ins ----------
const dayKey = (d = new Date()) => d.toLocaleDateString('en-CA');

// Tools a priority may use: only the skill it names and the sites it lists (from the user's own priorities.json).
function skillTools(p) {
  const tools = p.skill ? [`Skill(${p.skill})`, `Read(~/.claude/skills/${p.skill}/**)`] : [];
  return [...tools, ...(p.sites || []).map((d) => `WebFetch(domain:${d})`)];
}
// In chat, Bunny may use whatever its priorities may.
const chatTools = () => [...new Set(priorities.load().priorities.flatMap(skillTools))];
const setupSites = (setup) => [...new Set(setup.priorities.flatMap((p) => p.sites || []))];
const setupSkills = (setup) => [...new Set(setup.priorities.map((p) => p.skill).filter(Boolean))];

async function sendResult(kind, res) {
  state.lastMessage = { kind, text: res.text, ok: res.ok, at: Date.now(), seen: false };
  pushLog('bunny', res.text);
  saveState();
  send('thinking', false);
  send('message', state.lastMessage);
}

// One of the user's priorities: on schedule ("due"), as an early heads-up ("before"), or tapped ("tap").
async function deliverPriority(p, mode = 'tap', info = {}) {
  send('thinking', true);
  const setup = priorities.load();
  const hat = hatContext('If any of these fit this priority, use them first and say which.');
  const res = await runClaude(prompts.priorityRun(p, mode, info, setup, localNow()) + hat + memoryContext(), skillTools(p));
  sendResult(`p:${p.id}`, res);
}

async function deliverEvening() {
  send('thinking', true);
  const setup = priorities.load();
  sendResult('evening', await runClaude(prompts.evening(setup) + memoryContext(), []));
}

// ---------- Memory: the chat log and the things the user needs to do ----------
// The chat log survives restarts, and so does the to-do list.
function pushLog(from, text) {
  state.log = [...(state.log || []), { from, text: String(text).slice(0, 2000), at: Date.now() }].slice(-60);
}

function localNow() {
  const d = new Date();
  const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return `${d.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} (${iso})`;
}

function memoryContext() {
  const open = todos.pending();
  const list = open.length
    ? open.map((t) => `- ${t.text}${t.due ? ` (due ${new Date(t.due).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })})` : ''}`).join('\n')
    : '(nothing saved yet)';
  return `\n\nThe user's to-do list (exactly what their To do tab shows):\n${list}\nWhen they ask about their to-dos, tasks, list or what's next, answer from THIS list. The top 3 above are scheduled reminder buttons, not to-dos.`;
}

// "What are my to-dos?" is answered straight from the list, instantly and always in step with the To do tab.
function isListQuestion(text) {
  const t = text.toLowerCase().trim();
  if (!/\b(to.?dos?|my list|my tasks|on my list)\b/.test(t)) return false;
  if (/\b(add|remind|remember|done|finished|remove|delete|drop|move|change|tick|due|by|at|sooner|later)\b/.test(t)) return false;
  return /^(what|whats|what's|show|list|give|tell|any|which|my|to.?do)/.test(t) || t.endsWith('?');
}
function listAnswer() {
  const open = todos.pending();
  if (!open.length) return 'Your list is empty. 🐰 Tell me anything you want on it.';
  const due = (t) => (t.due ? ` (⏰ ${new Date(t.due).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})` : '');
  return `${open.length} on your list:\n${open.map((t) => `• ${t.text}${due(t)}`).join('\n')}`;
}

// Claude ends a reply with [[remember: task | due: YYYY-MM-DDTHH:MM]] lines; save and strip them.
// Best match on the list for "done: <text>": most words in common.
function findTodo(text) {
  const words = (x) => new Set(x.toLowerCase().match(/[a-z0-9]+/g) || []);
  const want = words(text);
  let best = null, bestScore = 0;
  for (const t of todos.pending()) {
    const have = words(t.text);
    const common = [...want].filter((w) => have.has(w)).length;
    const score = common / Math.max(1, Math.min(want.size, have.size));
    if (score > bestScore) { best = t; bestScore = score; }
  }
  return bestScore >= 0.6 ? best : null;
}

// Applies the list-change lines at the end of a reply and returns what really changed, so the chat
// can confirm it (the reply itself is told never to claim a change).
function saveRemembered(text) {
  const changes = [];
  const when = (s) => (s && !Number.isNaN(Date.parse(s)) ? Date.parse(s) : null);
  const onList = (task, fn) => {
    const t = findTodo(task);
    if (t) fn(t); else changes.push({ kind: 'missing', text: task.trim() });
  };
  const clean = text
    .replace(/\[\[done:\s*([^\]]+?)\s*\]\]/gi, (_m, task) => {
      onList(task, (t) => { todos.done(t.id); changes.push({ kind: 'done', text: t.text }); });
      return '';
    })
    .replace(/\[\[remove:\s*([^\]]+?)\s*\]\]/gi, (_m, task) => {
      onList(task, (t) => { todos.remove(t.id); changes.push({ kind: 'removed', text: t.text }); });
      return '';
    })
    .replace(/\[\[due:\s*([^\]|]+?)\s*\|\s*([^\]]*?)\s*\]\]/gi, (_m, task, due) => {
      const ms = when(due);
      onList(task, (t) => {
        if (!ms) return;
        todos.update(t.id, (x) => { x.due = ms; x.notified = false; });
        changes.push({ kind: 'due', text: t.text, due: ms });
      });
      return '';
    })
    .replace(/\[\[remember:\s*([^\]|]+?)\s*(?:\|\s*due:\s*([^\]]*?)\s*)?\]\]/gi, (_m, task, due) => {
      const ms = when(due);
      todos.add(task.trim(), { due: ms });
      changes.push({ kind: 'saved', text: task.trim(), due: ms });
      return '';
    })
    .trim();
  return { text: clean, changes };
}

// Ping when a remembered task with a time comes due.
function checkDueTodos() {
  for (const t of todos.takeDue()) {
    state.lastMessage = { kind: 'todo', text: `⏰ Reminder: ${t.text}`, actions: [`todo-done:${t.id}`, `todo-snooze:${t.id}`], ok: true, at: Date.now(), seen: false };
    pushLog('bunny', state.lastMessage.text);
    saveState();
    send('message', state.lastMessage);
  }
}

// One failing step must never stop the schedule (Bunny once sat on screen for days doing nothing).
let tickFailures = 0;
let lastTickAt = 0;
function tick() {
  lastTickAt = Date.now();
  try {
    runTick();
    tickFailures = 0;
    if (health && health.problem === 'stuck') setHealth(null);
  } catch (e) {
    logError(e);
    if (++tickFailures >= 3) setHealth('stuck');
  }
}
function runTick() {
  const now = new Date();
  const key = dayKey(now);
  if (state.date !== key) {
    state = { ...state, date: key, sessionId: null, sessionStarted: false, fired: {}, focus: null };
    saveState();
  }
  checkTokenAge();
  checkDueTodos();
  // The user's own priorities, each at most once a day (on the day, or as a heads-up before it).
  for (const p of priorities.load().priorities) {
    const due = priorities.dueNow(p, now);
    if (!due || state.fired[`p:${p.id}`]) continue;
    state.fired[`p:${p.id}`] = true;
    saveState();
    deliverPriority(p, due.mode, due);
  }
  const weekday = now.getDay() >= 1 && now.getDay() <= 5;
  if (weekday && now.getHours() >= 23 && !state.fired.evening) {
    state.fired.evening = true; saveState();
    deliverEvening();
  }
}

// ---------- tray: always shows where Bunny is and how it's doing ----------
let tray = null;
const NAME = 'Bunny';
function trayStatus() {
  if (health) return `${NAME} needs help: ${health.problem === 'login' ? 'Claude sign-in' : health.problem === 'missing' ? 'Claude Code is missing' : 'please restart me'}`;
  if (win && !win.isDestroyed() && !win.isVisible()) return `${NAME} is hidden. Click to call ${NAME} back`;
  return `${NAME} is on your desktop`;
}
function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setToolTip(trayStatus());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: trayStatus(), enabled: false },
    { type: 'separator' },
    { label: `Call ${NAME}`, click: summonByUser },
    { label: '📌 To do', click: () => { summonByUser(); send('show-tab', 'todo'); } },
    { label: '🎩 Ideas', click: () => { summonByUser(); send('show-tab', 'hat'); } },
    { label: '⚙️ My top 3…', click: () => { summonByUser(); send('setup-priorities'); } },
    ...(health ? [{ label: "🤕 What's wrong?", click: () => { summonByUser(); send('show-health'); } }] : []),
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: startsWithWindows(), click: (item) => setStartWithWindows(item.checked) },
    { label: 'Quit', click: () => app.quit() },
  ]));
}
function createTray() {
  const file = path.join(__dirname, 'assets', 'tray.png');
  if (!fs.existsSync(file)) return;
  tray = new Tray(nativeImage.createFromPath(file));
  tray.on('click', summonByUser);
  updateTray();
  setInterval(updateTray, 60 * 1000);
}

// ---------- window ----------
function send(channel, ...args) {
  if (!win || win.isDestroyed()) return;
  // Flung away? Come back on our own when there's something to say.
  if (!win.isVisible() && (channel === 'message' || channel === 'rabbit-hole')) {
    summon();
  }
  win.webContents.send(channel, ...args);
}

function workAreaFor(x, y) {
  return screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea;
}

// Always anchored to the taskbar: dragging slides sideways, never up.
const floorY = (a) => a.y + a.height - H + HOME_DROP;
// free: while being dragged it can go anywhere; on release it drops back to the taskbar.
function clampPos(x, y, free = false) {
  const a = workAreaFor(x + W / 2, y + H / 2);
  return {
    x: Math.round(Math.min(Math.max(x, a.x - W / 2 + 60), a.x + a.width - W / 2 - 60)),
    y: Math.round(free ? Math.min(Math.max(y, a.y - H + 140), floorY(a)) : floorY(a)),
  };
}
// Dropped mid-air: fall back down onto the taskbar where it was let go.
let landTimer = null;
function land() {
  if (!win || win.isDestroyed()) return;
  clearInterval(landTimer);
  const [x, y0] = win.getPosition();
  const target = clampPos(x, y0);
  if (target.y === y0) return;
  let y = y0, v = 0;
  landTimer = setInterval(() => {
    if (win.isDestroyed()) return clearInterval(landTimer);
    v += 3; y = Math.min(target.y, y + v);
    placeAt(target.x, y);
    if (y >= target.y) { clearInterval(landTimer); send('landed'); }
  }, 16);
}
// Re-anchor if the taskbar or screen size changes.
function reanchor() {
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  const [x, y] = win.getPosition();
  const p = clampPos(x, y);
  if (p.y !== y || p.x !== x) placeAt(p.x, p.y);
}

// Move with setBounds, never setPosition: on scaled displays (e.g. 150%) setPosition
// rounds the size up a little on every call, so the window grew with each hop
// until the bunny sank below the bottom of the screen.
function placeAt(x, y) {
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
}

function createWindow() {
  const a = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: W, height: H,
    x: a.x + a.width - W - HOME_OFFSET,
    y: a.y + a.height - H + HOME_DROP,
    transparent: true, frame: false, resizable: false, hasShadow: false,
    alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // Bunny's window only ever shows its own page.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.setAlwaysOnTop(true, 'floating');
  // Other apps can push it down the stack; reclaim the top whenever focus moves away.
  win.on('blur', () => { if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'floating'); });
  win.setIgnoreMouseEvents(true, { forward: true });
  // Renderer errors and crashes go to bunny.log next to the app, for troubleshooting.
  const logLine = appendLog;
  win.webContents.on('console-message', (e) => logLine(e.message.startsWith('heartbeat')
    ? `${e.message} pos=${win.getPosition()} visible=${win.isVisible()} min=${win.isMinimized()} top=${win.isAlwaysOnTop()}`
    : `console[${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`));
  win.webContents.on('render-process-gone', (_e, d) => logLine(`renderer gone: ${d.reason}`));
  win.on('moved', () => logLine(`moved to ${win.getPosition()}`));
  logLine(`window created at ${win.getPosition()} on work area ${JSON.stringify(screen.getPrimaryDisplay().workArea)}`);
  win.loadFile('index.html');
  win.webContents.on('did-finish-load', () => {
    // Already in the restored chat log, so the page only needs to know it's still unread.
    if (state.lastMessage && !state.lastMessage.seen) send('message', { ...state.lastMessage, replay: true });
    if (health) win.webContents.send('health', health);
  });
}

ipcMain.on('move-by', (_e, dx, dy) => {
  const [x, y] = win.getPosition();
  const p = clampPos(x + dx, y + dy);
  placeAt(p.x, p.y);
});
ipcMain.on('land', () => land());
ipcMain.on('move-to', (_e, x, y, free) => {
  clearInterval(landTimer);
  const p = clampPos(x, y, free);
  placeAt(p.x, p.y);
});
// Flung away: fly off in the throw direction, then hide until summoned.
ipcMain.on('dismiss', (_e, vx, vy) => flyAway(vx, vy));
function flyAway(vx, vy) {
  if (!win || win.isDestroyed()) return;
  const [x0, y0] = win.getPosition();
  const sp = Math.hypot(vx, vy) || 1;
  const dx = vx / sp, dy = vy / sp;
  let i = 0;
  const timer = setInterval(() => {
    if (win.isDestroyed()) return clearInterval(timer);
    i++;
    const d = 12 * i * i;   // accelerate away
    win.setBounds({ x: Math.round(x0 + dx * d), y: Math.round(y0 + dy * d), width: W, height: H });
    if (i >= 14) {
      clearInterval(timer);
      win.hide();
      updateTray();
    }
  }, 16);
}

ipcMain.on('set-ignore', (_e, ignore) => {
  win.setIgnoreMouseEvents(ignore, { forward: true });
});
ipcMain.handle('bounds', () => {
  const [x, y] = win.getPosition();
  const a = workAreaFor(x + W / 2, y + H / 2);
  return { x, y, w: W, h: H, areaX: a.x, areaW: a.width };
});
ipcMain.handle('ask', async (_e, text) => {
  if (isListQuestion(text)) {
    const res = { ok: true, text: listAnswer(), changes: [] };
    pushLog('me', text);
    pushLog('bunny', res.text);
    saveState();
    return res;
  }
  send('thinking', true);
  const now = `\n\nCurrent local date and time: ${localNow()}\n${prompts.REMEMBER_RULE}`;
  const res = await runClaude(prompts.chat(
    text, hatContext('Use these if the user asks about their hat or ideas.') + memoryContext() + now,
    priorities.load(), setupSkills(priorities.load()), setupSites(priorities.load())));
  send('thinking', false);
  if (res.ok) {
    const r = saveRemembered(res.text);
    res.text = r.text;
    res.changes = r.changes;
  }
  pushLog('me', text);
  // The log keeps the reply plus what changed, so today's chat reads the same after a restart.
  const LABEL = { saved: '📌 Saved', due: '⏰ New time', done: '✓ Ticked off', removed: '🗑 Removed' };
  const noted = (res.changes || []).filter((c) => LABEL[c.kind]).map((c) => `${LABEL[c.kind]}: ${c.text}`);
  pushLog('bunny', [res.text, ...noted].filter(Boolean).join('\n'));
  saveState();
  return res;
});

// Only today's messages.
ipcMain.handle('log-get', () => {
  const start = new Date().setHours(0, 0, 0, 0);
  return (state.log || []).filter((m) => (m.at || 0) >= start);
});
ipcMain.handle('todos-get', () => todos.pending());
ipcMain.handle('todo-done', (_e, id) => { todos.done(id); return true; });
ipcMain.handle('todo-snooze', (_e, id) => { todos.snooze(id, 60); return true; });
ipcMain.handle('todo-remove', (_e, id) => { todos.remove(id); return true; });

// ---------- the To do tab: everything open, plus what was ticked off in the last day ----------
const listView = () => ({
  tasks: todos.read().filter((t) => !t.dropped && (!t.done || (t.doneAt || 0) > Date.now() - 24 * 3600 * 1000)),
});
ipcMain.handle('plan-get', listView);
ipcMain.handle('plan-add', (_e, text) => { todos.add(text); return listView(); });
ipcMain.handle('plan-toggle', (_e, id) => { todos.toggle(id); return listView(); });
ipcMain.handle('plan-remove', (_e, id) => { todos.remove(id); return listView(); });
ipcMain.handle('last-message', () => {
  if (state.lastMessage) { state.lastMessage.seen = true; saveState(); }
  return state.lastMessage;
});
ipcMain.on('run-now', (_e, kind) => { if (kind === 'evening') deliverEvening(); });

// ---------- the user's top 3 priorities ----------
const withLabels = (data) => ({ ...data, priorities: data.priorities.map((p) => ({ ...p, when: priorities.describe(p.schedule) })) });
ipcMain.handle('priorities-get', () => withLabels(priorities.load()));
// A second tap while that priority is still running is ignored, so one tap means one answer.
const runningPriorities = new Set();
ipcMain.on('run-priority', async (_e, id) => {
  const p = priorities.load().priorities.find((x) => x.id === id);
  if (!p || runningPriorities.has(id)) return;
  runningPriorities.add(id);
  try { await deliverPriority(p, 'tap'); } finally { runningPriorities.delete(id); }
});
// Setup by chat: Claude turns the user's words into a proposal; nothing is saved until they confirm.
ipcMain.handle('priorities-setup', async (_e, text) => {
  send('thinking', true);
  const current = priorities.load();
  const res = await runClaudeOnce(prompts.setupPriorities(text, current, localNow()));
  send('thinking', false);
  const m = res.ok && res.text.match(/\{[\s\S]*\}/);
  let v = null;
  try { v = m && JSON.parse(m[0]); } catch {}
  if (!v || !Array.isArray(v.priorities)) {
    logError(`top 3 setup failed (${res.ok ? 'reply had no usable JSON' : 'Claude call failed'}): ${String(res.text || res.error || '').slice(0, 300)}`);
    return { ok: false };
  }
  const proposal = {
    profile: { ...(current.profile || {}), ...(v.profile || {}) },
    priorities: priorities.normalize(v.priorities, current.priorities),
  };
  pushLog('me', text);
  pushLog('bunny', String(v.reply || ''));
  saveState();
  return { ok: true, reply: String(v.reply || ''), proposal: withLabels(proposal) };
});
ipcMain.handle('priorities-save', (_e, data) => {
  const clean = { profile: data.profile || null, priorities: priorities.normalize(data.priorities, priorities.load().priorities) };
  // normalize() keeps existing ids/skills; carry over ids the proposal already had
  clean.priorities.forEach((p, i) => { if (data.priorities[i] && data.priorities[i].id) p.id = data.priorities[i].id; });
  priorities.save(clean);
  return withLabels(clean);
});

ipcMain.handle('hat-list', () => readHat());
ipcMain.handle('hat-add', (_e, text) => {
  const list = readHatForChange();
  list.unshift({ id: crypto.randomUUID(), text: String(text).slice(0, 500), at: new Date().toISOString() });
  writeHat(list);
  return list.length;
});
ipcMain.handle('hat-remove', (_e, id) => {
  writeHat(readHatForChange().filter((i) => i.id !== id));
  return true;
});

ipcMain.handle('get-focus', () => (state.focus ? state.focus.goal : null));
ipcMain.handle('set-focus', (_e, goal) => {
  state.focus = goal ? { goal: String(goal).slice(0, 200), at: Date.now() } : null;
  lastHoleCheck = Date.now();   // give the new focus a fair run before the first check
  saveState();
  return true;
});
let lastHoleWindows = [];
ipcMain.on('hole-response', (_e, kind) => {
  if (kind === 'focusing') {
    // A false alarm: back off longer, and remember these windows count as focused work.
    holeQuietUntil = Date.now() + 90 * 60000;
    state.focusOk = [...new Set([...(state.focusOk || []), ...lastHoleWindows])].slice(-15);
    pushLog('me', 'I was focusing');
    saveState();
    return;
  }
  holeQuietUntil = Date.now() + 60 * 60000;
});

// Start with Windows: a shortcut in the user's Startup folder.
const startupLink = () => path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Bunny.lnk');
const startsWithWindows = () => fs.existsSync(startupLink());
function setStartWithWindows(on) {
  if (!on) { try { fs.unlinkSync(startupLink()); } catch {} return; }
  // Installed: start the app itself. From source: the hidden .vbs launcher next to the code.
  shell.writeShortcutLink(startupLink(), app.isPackaged ? {
    target: process.execPath,
    description: 'Bunny',
  } : {
    target: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'),
    args: `"${path.join(__dirname, 'Start Bunny.vbs')}"`,
    cwd: __dirname,
    description: 'Bunny',
  });
}

const commonMenu = (mono, calm) => [
  { label: 'Monochrome', type: 'checkbox', checked: !!mono, click: (item) => send('set-mono', item.checked) },
  { label: 'Reduce motion', type: 'checkbox', checked: !!calm, click: (item) => send('set-calm', item.checked) },
  { type: 'separator' },
  { label: '🔑 Year-long Claude login…', click: startTokenSetup },
  { label: 'Start a fresh conversation', click: () => { state.sessionId = null; state.sessionStarted = false; saveState(); } },
  { label: 'Start with Windows', type: 'checkbox', checked: startsWithWindows(), click: (item) => setStartWithWindows(item.checked) },
  { type: 'separator' },
  { label: 'Goodbye (quit)', click: () => app.quit() },
];

ipcMain.on('context-menu', (_e, mono, calm) => {
  Menu.buildFromTemplate([
    ...priorities.load().priorities.map((p) => ({ label: `${p.emoji} ${p.name} now`, click: () => deliverPriority(p, 'tap') })),
    { label: '⚙️ Change my top 3…', click: () => send('setup-priorities') },
    { label: 'Evening check-in now', click: () => deliverEvening() },
    { type: 'separator' },
    { label: '🎩 Drop an idea in the hat', click: () => send('enter-hat') },
    { label: '🎩 What\'s in the hat', click: () => send('show-hat') },
    { label: '🕳️ Set my focus…', click: () => send('ask-focus') },
    {
      label: 'Watch for rabbit holes', type: 'checkbox', checked: !!state.watch,
      click: (item) => setWatch(item.checked),
    },
    { type: 'separator' },
    ...commonMenu(mono, calm),
  ]).popup({ window: win });
});

// Bring the bunny back to the bottom-right corner, visible and on top.
// Called back by the user (hotkey, tray or starting Bunny again).
function summonByUser() {
  summon();
}

function summon() {
  if (!win || win.isDestroyed()) return createWindow();
  const a = screen.getPrimaryDisplay().workArea;
  placeAt(a.x + a.width - W - HOME_OFFSET, a.y + a.height - H + HOME_DROP);
  win.showInactive();
  win.setAlwaysOnTop(true, 'floating');
  win.moveTop();
  win.webContents.invalidate();
  send('summoned');
  updateTray();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Double-clicking "Start Bunny" again while it's running calls it back.
  app.on('second-instance', summonByUser);
  // Each start-up step is guarded and logged, so one failing step can't leave Bunny on screen
  // with no schedule (that happened twice, with nothing in the log).
  const step = (name, fn) => {
    try { fn(); } catch (e) { logError(`start-up step "${name}" failed: ${e && e.stack || e}`); }
  };
  let scheduleTimer = null;
  const startSchedule = () => {
    clearInterval(scheduleTimer);   // a restart replaces the schedule, never adds a second one
    scheduleTimer = setInterval(() => { tick(); maybeCheckHole(); }, 30 * 1000);
    tick();
    startWatcher();
  };
  app.whenReady().then(() => {
    step('load settings', () => { loadState(); priorities.init(app.getPath('userData')); });
    step('window', createWindow);
    step('schedule', startSchedule);   // before the extras, so reminders run even if one of them fails
    step('tray', createTray);
    step('claude check', () => { setTimeout(checkClaude, 15 * 1000); setInterval(checkClaude, 30 * 60 * 1000); });
    // When something else changes the list file, refresh the one on screen.
    step('list watch', () => fs.watchFile(todos.file, { interval: 1500 }, (cur) => {
      if (cur.mtimeMs && Date.now() - todos.ownWriteAt() > 2500) send('todos-changed');
    }));
    step('screen', () => {
      screen.on('display-metrics-changed', reanchor);
      screen.on('display-added', reanchor);
      screen.on('display-removed', reanchor);
    });
    step('hotkey', () => globalShortcut.register(SUMMON_KEY, summonByUser));
    // Watchdog: if the schedule hasn't ticked for 2 minutes, log it and start it again.
    // (Waking the computer from sleep also looks like this, and is harmless.)
    setInterval(() => {
      if (Date.now() - lastTickAt < 2 * 60 * 1000) return;
      logError('watchdog: schedule had stopped; restarting it');
      step('schedule (watchdog)', startSchedule);
    }, 60 * 1000);
    appendLog(`started: schedule ${lastTickAt ? 'running' : 'NOT running'}, watcher ${watcher ? 'on' : 'off'}`);
  }).catch(logError);
  app.on('before-quit', () => { quitting = true; stopWatcher(); globalShortcut.unregisterAll(); });
  app.on('window-all-closed', () => app.quit());
}
