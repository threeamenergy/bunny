// Each user's top 3 priorities: the things Bunny reminds them about on a schedule.
// Stored per user in <userData>/priorities.json: { profile: { role, about }, priorities: [...] }
// A priority: { id, emoji, name, task, schedule, skill?, sites? }
// skill: a Claude Code skill it may use; sites: domains it may read (both set by hand in priorities.json).
// schedule: { type: 'manual'|'daily'|'weekdays'|'weekly'|'monthly', days, weekday, nth, dates, time 'HH:MM', before: [days] }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeAtomic } = require('./shared');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
const MAX = 3;
let file = null;

function init(userDataDir) {
  file = path.join(userDataDir, 'priorities.json');
}

function load() {
  // A failed read only means "none right now": it's never saved over the user's top 3.
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  return { profile: null, priorities: [] };
}
function save(data) {
  writeAtomic(file, JSON.stringify(data, null, 2));
  return data;
}

// ---------- schedules ----------
const daysInMonth = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();

function matchesDay(s, d) {
  const wd = DAYS[d.getDay()];
  switch (s.type) {
    case 'daily': return true;
    case 'weekdays': return d.getDay() >= 1 && d.getDay() <= 5;
    case 'weekly': return (s.days || []).includes(wd);
    case 'monthly': {
      if (s.weekday) {
        if (wd !== s.weekday) return false;
        const nth = Math.ceil(d.getDate() / 7);
        const isLast = d.getDate() + 7 > daysInMonth(d);
        const want = s.nth && s.nth.length ? s.nth : [1];
        return want.includes(nth) || (want.includes(-1) && isLast);
      }
      return (s.dates || []).includes(d.getDate());
    }
    default: return false;
  }
}

// Is a reminder for this priority due today, and has its time passed? Returns { mode, days, dateText } or null.
function dueNow(p, now = new Date()) {
  const s = p.schedule;
  if (!s || s.type === 'manual') return null;
  const [hh, mm] = (s.time || '09:00').split(':').map(Number);
  if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return null;
  if (matchesDay(s, now)) return { mode: 'due', days: 0 };
  for (const b of s.before || []) {
    const then = new Date(now);
    then.setDate(then.getDate() + b);
    if (matchesDay(s, then)) {
      return { mode: 'before', days: b, dateText: then.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) };
    }
  }
  return null;
}

const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', '-1': 'last' };
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} & ${xs[xs.length - 1]}`);

// Human wording for a schedule, e.g. "1st & 3rd Monday at 09:00 (+ heads-up 4 & 3 days before)".
function describe(s) {
  if (!s || s.type === 'manual') return 'when you tap it';
  const at = ` at ${s.time || '09:00'}`;
  let when;
  if (s.type === 'daily') when = 'every day';
  else if (s.type === 'weekdays') when = 'weekdays';
  else if (s.type === 'weekly') when = `every ${andList((s.days || []).map((d) => DAY_NAMES[d] || d))}`;
  else if (s.weekday) when = `${andList((s.nth && s.nth.length ? s.nth : [1]).map((n) => ORD[n] || `${n}th`))} ${DAY_NAMES[s.weekday]} of the month`;
  else when = `on the ${andList((s.dates || []).map((n) => ORD[n] || `${n}th`))} of the month`;
  const before = s.before && s.before.length ? ` (+ heads-up ${andList(s.before.map(String))} day${s.before.length === 1 && s.before[0] === 1 ? '' : 's'} before)` : '';
  return when + at + before;
}

// Clean up what Claude proposed in setup; keep ids and skills of priorities that already existed.
function normalize(proposed, current = []) {
  const byId = new Map(current.map((p) => [p.id, p]));
  const okType = ['manual', 'daily', 'weekdays', 'weekly', 'monthly'];
  return (proposed || []).slice(0, MAX).map((p) => {
    const prev = p.id && byId.get(p.id);
    const s = p.schedule || {};
    const type = okType.includes(s.type) ? s.type : 'manual';
    const time = /^\d{1,2}:\d{2}$/.test(s.time || '') ? s.time.padStart(5, '0') : '09:00';
    const schedule = { type, time };
    if (type === 'weekly') schedule.days = (s.days || []).filter((d) => DAYS.includes(d));
    if (type === 'monthly') {
      if (DAYS.includes(s.weekday)) { schedule.weekday = s.weekday; schedule.nth = (s.nth || [1]).filter((n) => [1, 2, 3, 4, -1].includes(n)); }
      else schedule.dates = (s.dates || [1]).filter((n) => n >= 1 && n <= 31);
    }
    if (Array.isArray(s.before) && s.before.length) schedule.before = s.before.filter((n) => n >= 1 && n <= 14).slice(0, 3);
    const item = {
      id: prev ? prev.id : crypto.randomUUID().slice(0, 8),
      emoji: [...String(p.emoji || '⭐')][0],
      name: String(p.name || 'Priority').slice(0, 18),
      task: String(p.task || '').slice(0, 400),
      schedule,
    };
    if (prev && prev.skill) item.skill = prev.skill;
    if (prev && prev.sites) item.sites = prev.sites;
    return item;
  });
}

module.exports = { init, load, save, dueNow, describe, normalize, MAX };
