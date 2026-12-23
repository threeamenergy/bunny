// The optional year-long Claude login made with `claude setup-token`.
// Kept encrypted by Windows for this user (Electron safeStorage) in the data folder.
// When it is missing or stops working, the normal
// Claude Code login is used instead.
const fs = require('fs');
const { safeStorage } = require('electron');
const { sharedPath, writeAtomic } = require('./shared');

const file = sharedPath('claude-login.json');
const LIFETIME_DAYS = 365;   // setup-token tokens last about a year

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const token = safeStorage.decryptString(Buffer.from(d.enc, 'base64'));
    return token ? { token, createdAt: d.createdAt } : null;
  } catch { return null; }
}
function save(token) {
  const enc = safeStorage.encryptString(token).toString('base64');
  writeAtomic(file, JSON.stringify({ enc, createdAt: Date.now() }));
}
function clear() {
  try { fs.unlinkSync(file); } catch {}
}
function daysLeft() {
  const t = load();
  return t ? Math.ceil(LIFETIME_DAYS - (Date.now() - t.createdAt) / 86400000) : null;
}
// Environment for a Claude Code call: with the token when there is one and it's wanted.
function env(useToken = true) {
  const t = useToken && load();
  const e = { ...process.env };
  if (t) e.CLAUDE_CODE_OAUTH_TOKEN = t.token;
  else delete e.CLAUDE_CODE_OAUTH_TOKEN;
  return e;
}
const has = () => !!load();

module.exports = { load, save, clear, daysLeft, env, has };
