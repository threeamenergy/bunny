// The user's to-dos, ideas and login live in %APPDATA%\3am-agents, outside the app,
// so updating or uninstalling Bunny never touches them.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const dir = path.join(app.getPath('appData'), '3am-agents');
fs.mkdirSync(dir, { recursive: true });

// First run after the move: bring over the copy that used to sit next to the app.
function sharedPath(name) {
  const p = path.join(dir, name);
  const old = path.join(__dirname, name);
  if (!fs.existsSync(p) && fs.existsSync(old)) { try { fs.copyFileSync(old, p); } catch {} }
  return p;
}

// Writes take a short lock and land atomically (temp file + rename), so a crash or
// a second copy of Bunny can never leave a file half-written.
function withLock(file, fn) {
  const lock = file + '.lock';
  const until = Date.now() + 2000;
  let fd = null;
  while (fd === null) {
    try { fd = fs.openSync(lock, 'wx'); } catch {
      // A lock older than 5s was left by a crash; clear it.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock); } catch {}
      if (Date.now() > until) break;
      const t = Date.now() + 15; while (Date.now() < t) {}
    }
  }
  try { return fn(); } finally { if (fd !== null) { fs.closeSync(fd); try { fs.unlinkSync(lock); } catch {} } }
}
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

module.exports = { dir, sharedPath, withLock, writeAtomic };
