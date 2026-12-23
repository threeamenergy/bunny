// The to-do list, stored in the data folder (shared.js) as todos.json:
// [{ id, text, due, done, doneAt, notified, at, by, dropped }]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sharedPath, withLock, writeAtomic } = require('./shared');

const file = sharedPath('todos.json');

function read() {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (fs.existsSync(file)) return [];   // mid-write or damaged: never replace it
  write([]);
  return [];
}
// For changes: the file must read cleanly. A failed read (e.g. Windows briefly locking the file)
// is retried and then refused, never treated as an empty list that would be saved over everything.
function readForChange() {
  if (!fs.existsSync(file)) return read();
  for (let i = 0; i < 8; i++) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const t = Date.now() + 40; while (Date.now() < t) {}
  }
  throw new Error('to-do list could not be read; not saving, so nothing is lost');
}

// An hourly copy of the list in backups/, the last 72 kept, so anything lost can be restored.
const backupDir = path.join(path.dirname(file), 'backups');
function backup() {
  try {
    const stamp = new Date().toISOString().slice(0, 13).replace('T', '-');   // one per hour
    const dest = path.join(backupDir, `todos-${stamp}.json`);
    if (fs.existsSync(dest) || !fs.existsSync(file)) return;
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(file, dest);
    const old = fs.readdirSync(backupDir).filter((f) => f.startsWith('todos-')).sort();
    for (const f of old.slice(0, -72)) fs.unlinkSync(path.join(backupDir, f));
  } catch {}
}

let ownWriteAt = 0;   // so Bunny can tell its own saves from changes made elsewhere
function write(list) {
  backup();
  writeAtomic(file, JSON.stringify(list, null, 2));
  ownWriteAt = Date.now();
}
// Every change re-reads the file inside the lock, so the latest edits are always kept.
// fn may return { unchanged: true } (or nothing changed at all) to skip the save.
function change(fn, { saveIf = () => true } = {}) {
  return withLock(file, () => {
    const list = readForChange();
    const out = fn(list);
    if (saveIf(out)) write(list);
    return out;
  });
}
function update(id, fn) {
  return change((list) => { const t = list.find((x) => x.id === id); if (t) fn(t); return t; });
}

const pending = () => read().filter((t) => !t.done && !t.dropped);

function add(text, { due = null } = {}) {
  const item = { id: crypto.randomUUID(), text: String(text).slice(0, 200), due, done: false, notified: false, at: Date.now(), by: 'bunny' };
  change((list) => list.push(item));
  return item;
}
const done = (id) => update(id, (t) => { t.done = true; t.doneAt = Date.now(); });
const toggle = (id) => update(id, (t) => { t.done = !t.done; t.doneAt = t.done ? Date.now() : null; });
const remove = (id) => change((list) => { const i = list.findIndex((t) => t.id === id); if (i >= 0) list.splice(i, 1); });
const snooze = (id, minutes = 60) => update(id, (t) => { t.due = Date.now() + minutes * 60000; t.notified = false; });

// Items whose time has come and that haven't been pinged yet; marks them so each is pinged once.
function takeDue() {
  return change((list) => {
    const due = list.filter((t) => !t.done && !t.dropped && !t.notified && t.due && t.due <= Date.now());
    for (const t of due) t.notified = true;
    return due;
  }, { saveIf: (due) => due.length > 0 });   // runs every 30 s: only save when something came due
}

module.exports = { file, ownWriteAt: () => ownWriteAt, update, read, pending, add, done, toggle, remove, snooze, takeDue };
