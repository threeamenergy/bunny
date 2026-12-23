// Content Bunny: a generative blob that hops like a rabbit.

// Inside the app, window.bunny connects this screen to the part that saves. If it's ever missing
// there, nothing typed would be kept, so Bunny says so (headache) instead of pretending.
const BRIDGE_MISSING = navigator.userAgent.includes('Electron') && !window.bunny;
if (BRIDGE_MISSING) console.error('bridge missing: nothing typed will be saved');
// Fallback so the page can be previewed in a normal browser without Electron.
const api = window.bunny || {
  moveBy() {}, moveTo() {}, land() {}, setIgnore() {}, contextMenu() {},
  bounds: async () => ({ x: 500, y: 0, w: 380, h: 540, areaX: 0, areaW: 1920 }),
  ask: async (t) => ({ ok: true, text: `(preview) You said: ${t}` }),
  runNow() { setTimeout(() => onMessage({ text: '(preview) Ideas would appear here.' }), 1200); },
  lastMessage: async () => null,
  hatList: async () => previewHat,
  hatAdd: async (text) => previewHat.unshift({ id: String(Math.random()), text }),
  hatRemove: async (id) => { previewHat = previewHat.filter((i) => i.id !== id); },
  getFocus: async () => null,
  setFocus: async () => true,
  holeResponse() {},
  planGet: async () => previewPlan,
  planAdd: async (text) => { previewPlan.tasks.push({ id: String(Math.random()), text, done: false }); return previewPlan; },
  planToggle: async (id) => { const x = previewPlan.tasks.find((k) => k.id === id); if (x) x.done = !x.done; return previewPlan; },
  planRemove: async (id) => { previewPlan.tasks = previewPlan.tasks.filter((k) => k.id !== id); return previewPlan; },
  logGet: async () => [],
  healthGet: async () => (new URLSearchParams(location.search).get('health') ? { problem: 'login', text: '🤕 (preview) Claude sign-in needed.' } : null),
  healthCheck: async () => null,
  healthAction() {},
  tourGet: async () => new URLSearchParams(location.search).has('tour'),
  tourDone() {},
  setWatch() {},
  todosGet: async () => [],
  todoDone: async () => true,
  todoSnooze: async () => true,
  todoRemove: async () => true,
  prioritiesGet: async () => ({ profile: null, priorities: [] }),
  prioritiesSetup: async () => ({ ok: false }),
  prioritiesSave: async (d) => d,
  runPriority() {},
  on() {},
};
let previewPlan = { tasks: [] };
// Reduce motion (right-click menu, or Windows' "Animation effects" off): no hops, flips or
// floating hearts, and the ambient wobble and twinkles move at a quarter of the speed.
let calm = false;
let previewHat = [];

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const bubble = document.getElementById('bubble');
const log = document.getElementById('log');
const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');

let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = window.devicePixelRatio || 1;
  W = window.innerWidth; H = window.innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
resize();
window.addEventListener('resize', resize);

const R = 44;
const groundY = () => H - 58;
const rand = (a, b) => a + Math.random() * (b - a);
const now = () => performance.now() / 1000;

const st = {
  hop: null,          // { t0, dur, dist, height, moved }
  hopsLeft: 0,
  nextHopAt: now() + rand(4, 9),
  facing: 1,
  blinkAt: now() + rand(2, 5),
  dragging: false,
  open: false,
  alert: false,
  thinking: false,
  happyUntil: 0,
  pose: { y: 0, sx: 1, sy: 1, vy: 0 },
  mode: 'creature',   // or 'hat' (Mad Hatter)
  morph: 0,           // 0 = creature, 1 = hat
  drop: 0,            // time an idea slip was dropped into the hat
  hole: null,         // null, 'maybe' or 'rabbit_hole'
  sink: 0,            // how far the creature has sunk into the rabbit hole
  holeK: 0,           // 0..1, how open the rabbit hole is
  dive: null,         // { t0, status } while hopping into the hole
  awaitFocus: false,
  pet: 0,             // 0..1, rises while the mouse rests on the creature
  tickle: 0,          // 0..1, rises with quick mouse wiggles over it
};

const sleepy = () => {
  if (st.pet > 0.3 || st.tickle > 0.2) return false;   // petting or tickling wakes it up
  const h = new Date().getHours();
  return h >= 0 && h < 8 && !st.open && !st.alert && !st.thinking;
};

// ---------- hopping ----------
// Wandering stays within a small patch around "home": where it started, or where the user last dropped it.
const HOME_RANGE = 60;   // px either side of home
let homeX = null;

async function startHops(count, distance) {
  if (calm) return;
  if (distance) {
    const b = await api.bounds();
    const centerX = b.x + b.w / 2;
    if (homeX === null) homeX = centerX;
    const left = Math.max(b.areaX + 120, homeX - HOME_RANGE);
    const right = Math.min(b.areaX + b.areaW - 120, homeX + HOME_RANGE);
    // Hop back toward home when near the edge of the patch; otherwise pick a side at random.
    const roomRight = right - centerX, roomLeft = centerX - left;
    if (roomRight < distance && roomLeft < distance) distance = 0;   // no room: hop in place
    else if (roomRight < distance) st.facing = -1;
    else if (roomLeft < distance) st.facing = 1;
    else st.facing = Math.random() < 0.5 ? -1 : 1;
    const room = st.facing > 0 ? roomRight : roomLeft;
    if (distance) count = Math.max(1, Math.min(count, Math.floor(room / distance)));
  }
  st.hopsLeft = count;
  beginHop(distance);
}

function beginHop(distance) {
  st.hop = { t0: now(), dur: 0.62, dist: distance * st.facing, height: distance ? rand(46, 70) : rand(22, 34), moved: 0 };
}

function updateHop(t) {
  const h = st.hop;
  const p = Math.min(1, (t - h.t0) / h.dur);
  const pose = st.pose;
  if (p < 0.18) {
    const q = Math.sin((p / 0.18) * Math.PI / 2) * 0.2;
    Object.assign(pose, { y: 0, sx: 1 + q, sy: 1 - q, vy: 0 });
  } else if (p < 0.85) {
    const a = (p - 0.18) / 0.67;
    const stretch = 0.14 * Math.abs(Math.cos(a * Math.PI));
    Object.assign(pose, {
      y: Math.sin(a * Math.PI) * h.height,
      sy: 1 + stretch, sx: 1 - stretch * 0.6,
      vy: Math.cos(a * Math.PI),
    });
    const target = Math.round(h.dist * a);
    if (target !== h.moved) { api.moveBy(target - h.moved, 0); h.moved = target; }
  } else {
    const q = Math.sin(((p - 0.85) / 0.15) * Math.PI) * 0.22;
    Object.assign(pose, { y: 0, sx: 1 + q, sy: 1 - q, vy: 0 });
    if (h.moved !== h.dist) { api.moveBy(h.dist - h.moved, 0); h.moved = h.dist; }
  }
  if (p >= 1) {
    st.hop = null;
    st.hopsLeft--;
    if (st.hopsLeft > 0) setTimeout(() => beginHop(Math.abs(h.dist)), 90);
  }
}

// ---------- drawing ----------
function hue(t) {
  if (st.alert) return 8 + 6 * Math.sin(t * 3);     // hotter, faster shimmer when something is waiting
  return 9 + 5 * Math.sin(t * 0.07);               // coral, with a slow shimmer
}

// The middle of the body: the blob is an egg of half-height R sitting on the ground.
function bodyCenter() {
  const p = st.pose;
  return { x: W / 2, y: groundY() - R * p.sy - p.y + st.sink };
}

// Scale everything drawn by fn about the point where the creature touches the ground.
function scaled(k, fn) {
  ctx.save();
  ctx.translate(W / 2, groundY()); ctx.scale(k, k); ctx.translate(-W / 2, -groundY());
  fn();
  ctx.restore();
}
const easeBack = (x) => 1 + 2.7 * Math.pow(x - 1, 3) + 1.7 * Math.pow(x - 1, 2);

// How big the creature is on screen. Everything it draws (hat, hole, hearts) scales with it,
// and overBunny() maps the mouse back into the same unscaled space for hit-testing.
const CREATURE_SCALE = 0.825;

function draw(t) {
  ctx.clearRect(0, 0, W, H);
  st.morph += ((st.mode === 'hat' ? 1 : 0) - st.morph) * 0.2;
  st.sink += ((st.hole ? R * 1.25 : 0) - st.sink) * 0.14;
  // the hole opens before the dive and closes after climbing out
  st.holeK += ((st.dive || st.hole || st.sink > 0.5 ? 1 : 0) - st.holeK) * 0.15;
  scaled(CREATURE_SCALE, () => drawScene(t));
}

function drawScene(t) {
  if (st.morph > 0.5) {
    scaled(Math.max(0.01, easeBack((st.morph - 0.5) * 2)), () => drawHat(t));
    return;
  }
  const sunk = st.sink > 0.5;
  if (st.holeK > 0.03) drawHole(t, st.holeK);
  ctx.save();
  if (sunk) { ctx.beginPath(); ctx.rect(0, 0, W, groundY() + 1); ctx.clip(); }
  scaled(Math.max(0.01, 1 - st.morph * 2), () => {
    drawBlob(t);
  });
  ctx.restore();
  if (sunk) drawHoleRim(t, Math.min(1, st.sink / (R * 1.25)));
  drawAffection(t);
  if (st.health && st.morph < 0.5 && !sunk) drawHeadache(t);
}

// An ice pack on the head, little throbbing marks, and a "!" bubble (styled like the rabbit hole's "?").
function drawHeadache(t) {
  const c = bodyCenter();
  const sx = (x) => x, sy = (y) => y;   // drawScene already runs at CREATURE_SCALE
  const top = c.y - R * 0.92;
  // ice pack, wobbling gently
  ctx.save();
  ctx.translate(sx(c.x + 6), sy(top));
  ctx.rotate(-0.22 + 0.05 * Math.sin(t * 2.4));
  ctx.fillStyle = 'rgba(0,0,0,.12)';
  ctx.beginPath(); ctx.roundRect(-19, -6, 38, 16, 8); ctx.fill();
  ctx.fillStyle = '#BFE8FF';
  ctx.beginPath(); ctx.roundRect(-20, -9, 40, 16, 8); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,.65)';
  ctx.beginPath(); ctx.roundRect(-14, -6, 18, 4, 2); ctx.fill();
  ctx.fillStyle = '#8FC9EE';
  ctx.beginPath(); ctx.roundRect(16, -6, 8, 10, 3); ctx.fill();   // the cap
  ctx.restore();
  // throbbing marks at the temple
  const throb = calm ? 1 : 0.75 + 0.25 * Math.abs(Math.sin(t * 4));
  ctx.save();
  ctx.translate(sx(c.x - R * 1.05), sy(c.y - R * 0.55));
  ctx.scale(throb, throb);
  ctx.strokeStyle = 'rgba(255,110,120,.9)'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
  for (const a of [-2.5, -2.0, -1.5]) {
    ctx.beginPath(); ctx.moveTo(Math.cos(a) * 6, Math.sin(a) * 6); ctx.lineTo(Math.cos(a) * 13, Math.sin(a) * 13); ctx.stroke();
  }
  ctx.restore();
  // "!" bubble
  if (!st.open) {
    const bob = 3 * Math.sin(t * 3);
    const bx = sx(c.x + R * 1.05), by = sy(c.y - R * 1.9) + bob;
    shape('#FFF8E4', () => ctx.arc(bx, by, 11, 0, Math.PI * 2), 1.5);
    ctx.fillStyle = INK;
    ctx.font = 'italic 700 15px Georgia, serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('!', bx, by + 1);
  }
}

// ---------- Rabbit hole ----------
function drawHole(t, k) {
  const gy = groundY();
  const g = ctx.createRadialGradient(W / 2, gy, 4, W / 2, gy, 64 * k);
  g.addColorStop(0, '#07050A');
  g.addColorStop(0.75, '#1A1220');
  g.addColorStop(1, '#3A2A30');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(W / 2, gy, 62 * k, 13 * k, 0, 0, Math.PI * 2); ctx.fill();
}
function drawHoleRim(t, k) {
  const gy = groundY();
  // front lip of the hole, drawn over the creature so it reads as "inside"
  ctx.strokeStyle = '#6B4A3A'; ctx.lineWidth = 4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.ellipse(W / 2, gy, 62 * k, 13 * k, 0, 0.08, Math.PI - 0.08); ctx.stroke();
  ctx.fillStyle = '#8A6450';
  for (const [dx, dy, r] of [[-48, 9, 2.5], [-20, 13, 2], [14, 13, 2.6], [44, 10, 2]]) {
    ctx.beginPath(); ctx.arc(W / 2 + dx * k, gy + dy * k, r, 0, Math.PI * 2); ctx.fill();
  }
  if (!st.open && k > 0.9) {
    const bob = 3 * Math.sin(t * 3);
    const bx = W / 2 + R * 1.05, by = gy - R * 2.1 + bob;
    shape('#FFF8E4', () => ctx.arc(bx, by, 11, 0, Math.PI * 2), 1.5);
    ctx.fillStyle = INK;
    ctx.font = 'italic 700 15px Georgia, serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', bx, by + 1);
  }
}

// ---------- Mad Hatter's hat, drawn in Bunny's own soft style ----------
// No ink outlines: soft gradients, a sheen, gently wobbling edges, Bunny's coral, and its ears peeking out.

// A closed blob-like path around (cx, cy): an ellipse whose radius breathes with t.
function wobblyEllipse(cx, cy, rx, ry, t, amp = 0.03, phase = 0) {
  ctx.beginPath();
  for (let i = 0; i <= 64; i++) {
    const th = (i / 64) * Math.PI * 2;
    const w = 1 + amp * Math.sin(3 * th + t * 1.3 + phase) + amp * 0.6 * Math.sin(5 * th - t * 1.9 + phase);
    const x = cx + Math.cos(th) * rx * w, y = cy + Math.sin(th) * ry * w;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function softGlow(x, y, r, rgb, a) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}

function drawHat(t) {
  const gy = groundY(), cx = W / 2;
  // Only once an idea is sent, in 0.8 s units: the hat hops and flips upside down so its open brim
  // faces up (0–0.45), the slip flutters down into it (0.4–1.15), the hat flips back with a bounce
  // (1.1–1.5), and sparkles puff off its top (1.5–2.5).
  const d = st.drop ? (now() - st.drop) / 0.8 : 9;
  const bump = (a, b) => (d <= a || d >= b ? 0 : Math.sin(((d - a) / (b - a)) * Math.PI));
  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const flip = Math.PI * (ease(d / 0.45) + ease((d - 1.1) / 0.4));          // 0 → π → 2π
  const upside = d < 1.5 ? Math.max(0, -Math.cos(flip)) ** 6 : 0;          // 1 while upside down
  const lift = 34 * (bump(0, 0.45) + bump(1.1, 1.5));
  const glow = bump(0.85, 1.35);
  const squash = bump(1.45, 1.7) * 0.1 - bump(1.7, 1.95) * 0.04;
  const breathe = 1 + 0.015 * Math.sin(t * 2.2);
  const tilt = 0.06 + 0.03 * Math.sin(t * 1.3);
  const bend = 12 + 5 * Math.sin(t * 1.6);
  const coral = `hsl(${9 + 5 * Math.sin(t * 0.07)}, 88%, 74%)`;

  // soft shadow
  ctx.fillStyle = 'rgba(0,0,0,.2)';
  ctx.beginPath(); ctx.ellipse(cx, gy + 4, 58, 7, 0, 0, Math.PI * 2); ctx.fill();

  // floating motes, like Bunny's aura
  for (let i = 0; i < 6; i++) {
    const a = t * (0.25 + i * 0.05) + i * 1.1;
    const tw = 0.5 + 0.5 * Math.sin(t * 2 + i);
    const rgb = ['255,160,140', '255,214,170', '201,184,255'][i % 3];
    softGlow(cx + Math.cos(a) * 80, gy - 66 + Math.sin(a) * 50, 4 + tw * 3, rgb, 0.35 + tw * 0.4);
  }

  const PIVOT = -57;   // the hat turns about its middle
  ctx.save();
  ctx.translate(cx, gy - 8 - lift);
  ctx.translate(0, PIVOT); ctx.rotate(tilt * (1 - upside) + flip); ctx.translate(0, -PIVOT);
  ctx.scale((1 + squash) * breathe, (1 - squash) / breathe);

  const plum = (y0, y1) => {
    const g = ctx.createLinearGradient(-50, 0, 60, 0);
    g.addColorStop(0, '#2F1D3D'); g.addColorStop(0.32, '#6E4E88'); g.addColorStop(0.6, '#47305A'); g.addColorStop(1, '#2A1A36');
    return g;
  };

  // brim, back half
  wobblyEllipse(0, 0, 58, 12, t, 0.025);
  ctx.fillStyle = plum(); ctx.fill();

  const topX = bend, topY = -114;
  const RIM_RX = 37, RIM_RY = 7.5;   // the closed top, only a touch wider than the base

  // crown: the Hatter's silhouette, a slight pinch at the waist and a crooked lean, with near-straight
  // sides up to a squarish top
  const crown = () => {
    ctx.beginPath();
    ctx.moveTo(-34, -2);
    ctx.bezierCurveTo(-32, -30, -31 + bend * 0.3, -55, -31 + bend * 0.5, -70);
    ctx.bezierCurveTo(-31 + bend * 0.7, -88, topX - RIM_RX, topY + 12, topX - RIM_RX, topY + 1);
    ctx.quadraticCurveTo(topX, topY - 5, topX + RIM_RX, topY - 1);
    ctx.bezierCurveTo(topX + RIM_RX, topY + 12, 31 + bend * 0.7, -88, 31 + bend * 0.5, -70);
    ctx.bezierCurveTo(31 + bend * 0.3, -55, 32, -30, 34, -2);
    ctx.quadraticCurveTo(0, 6, -34, -2);
    ctx.closePath();
  };
  crown(); ctx.fillStyle = plum(); ctx.fill();
  ctx.save();
  crown(); ctx.clip();
  // sheen, like the light on Bunny's body
  const sheen = ctx.createRadialGradient(-12 + bend * 0.3, -86, 2, -12 + bend * 0.3, -86, 50);
  sheen.addColorStop(0, 'rgba(255,255,255,.22)'); sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen; ctx.fillRect(-70, -140, 160, 150);
  // a stitched mint patch, mended many tea parties ago
  ctx.save();
  ctx.translate(-12 + bend * 0.4, -84); ctx.rotate(-0.22);
  ctx.fillStyle = 'rgba(124,245,207,.85)';
  ctx.beginPath(); ctx.roundRect(-8, -7, 16, 14, 3); ctx.fill();
  ctx.strokeStyle = 'rgba(255,244,232,.8)'; ctx.lineWidth = 1; ctx.setLineDash([2, 2]);
  ctx.beginPath(); ctx.roundRect(-5.5, -4.5, 11, 9, 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  // a wide harlequin band: coral, with cream and mint diamonds
  const band = ctx.createLinearGradient(0, -40, 0, -16);
  band.addColorStop(0, coral); band.addColorStop(1, `hsl(${9 + 5 * Math.sin(t * 0.07)}, 70%, 62%)`);
  ctx.fillStyle = band; ctx.fillRect(-70, -40, 160, 24);
  for (let i = 0, x = -44; x <= 50; x += 11, i++) {
    ctx.fillStyle = i % 2 ? 'rgba(124,245,207,.8)' : 'rgba(255,244,232,.8)';
    ctx.beginPath(); ctx.moveTo(x, -38); ctx.lineTo(x + 5.5, -28); ctx.lineTo(x, -18); ctx.lineTo(x - 5.5, -28); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,244,232,.7)';
  ctx.fillRect(-70, -40, 160, 1.6); ctx.fillRect(-70, -17.6, 160, 1.6);
  ctx.restore();

  // the flat top of the crown: a top hat is closed on top, open at the brim
  wobblyEllipse(topX, topY, RIM_RX, RIM_RY, t, 0.02, 1);
  ctx.fillStyle = '#7A5A94'; ctx.fill();
  const lid = ctx.createRadialGradient(topX - 12, topY - 2, 2, topX, topY, RIM_RX);
  lid.addColorStop(0, 'rgba(255,255,255,.2)'); lid.addColorStop(1, 'rgba(255,255,255,0)');
  wobblyEllipse(topX, topY, RIM_RX - 5, RIM_RY - 3, t, 0.02, 2);
  ctx.fillStyle = lid; ctx.fill();

  // sparkles puff off the top once the idea is in and the hat is back on its brim
  if (d > 1.5 && d < 2.5) {
    const k = d - 1.5;
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i - 2.5) * 0.42 + k * 1.2 * (i % 2 ? 1 : -1);
      const r = 16 + 62 * Math.sqrt(k);
      const x = topX + Math.cos(a) * r * 0.9, y = topY - 10 + Math.sin(a) * r;
      const sz = (3.2 + (i % 3)) * (1 - k * 0.6);
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.translate(x, y); ctx.rotate(k * 3 + i);
      softGlow(0, 0, sz * 3, ['255,214,170', '255,160,140', '124,245,207'][i % 3], 0.5);
      ctx.fillStyle = ['#FFE3B8', '#FFB3A2', '#C9FFF0'][i % 3];
      ctx.beginPath();
      for (let j = 0; j < 8; j++) {
        const rr = j % 2 ? sz * 0.35 : sz;
        ctx.lineTo(Math.cos((j * Math.PI) / 4) * rr, Math.sin((j * Math.PI) / 4) * rr);
      }
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }

  // mint plume tucked into the band, swaying
  ctx.save();
  ctx.translate(30, -34);
  ctx.rotate(0.35 + 0.08 * Math.sin(t * 2.1));
  const pg = ctx.createLinearGradient(0, 0, 0, -62);
  pg.addColorStop(0, 'rgba(124,245,207,.95)'); pg.addColorStop(1, 'rgba(225,255,244,.9)');
  ctx.fillStyle = pg;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-14, -18, -10, -46, 4, -62);
  ctx.bezierCurveTo(14, -44, 12, -18, 0, 0);
  ctx.fill();
  ctx.restore();

  // a playing card (a heart, of course) tucked into the band, leaning out
  ctx.save();
  ctx.translate(-30, -34); ctx.rotate(-0.42 + 0.04 * Math.sin(t * 1.9));
  ctx.fillStyle = 'rgba(0,0,0,.15)';
  ctx.beginPath(); ctx.roundRect(-8, -25, 18, 26, 3); ctx.fill();
  ctx.fillStyle = '#FFF4E8';
  ctx.beginPath(); ctx.roundRect(-9, -27, 18, 26, 3); ctx.fill();
  ctx.fillStyle = coral;
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.bezierCurveTo(-7, -14, -5, -21, 0, -18);
  ctx.bezierCurveTo(5, -21, 7, -14, 0, -9);
  ctx.fill();
  ctx.restore();

  // the famous "In this style 10/6" price ticket, tucked in at a jaunty angle
  ctx.save();
  ctx.translate(14, -44); ctx.rotate(0.22 + 0.03 * Math.sin(t * 1.4));
  ctx.fillStyle = 'rgba(0,0,0,.15)';
  ctx.beginPath(); ctx.roundRect(-14, -18, 30, 23, 4); ctx.fill();
  ctx.fillStyle = '#FFF4E8';
  ctx.beginPath(); ctx.roundRect(-15, -20, 30, 23, 4); ctx.fill();
  ctx.fillStyle = '#5A3A6E'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '600 5px "Space Grotesk", sans-serif';
  ctx.fillText('In this style', 0, -14);
  ctx.font = '700 10px "Space Grotesk", sans-serif';
  ctx.fillText('10/6', 0, -5);
  ctx.restore();

  // brim, front half over the crown's base
  ctx.save();
  ctx.beginPath(); ctx.rect(-80, 0, 160, 30); ctx.clip();
  wobblyEllipse(0, 0, 58, 12, t, 0.025);
  ctx.fillStyle = plum(); ctx.fill();
  ctx.restore();
  // the brim curls up at both sides
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 55, -4); ctx.rotate(side * -0.75);
    ctx.fillStyle = side < 0 ? '#3A2650' : '#2E1D3E';
    ctx.beginPath(); ctx.ellipse(0, 0, 10, 5.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.1)';
    ctx.beginPath(); ctx.ellipse(-1, -1.5, 6, 2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // a soft highlight along the brim's front edge
  ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(0, 1, 52, 9, 0, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
  ctx.restore();

  if (upside > 0.01) drawHatOpening(cx, gy - 8 - lift + 2 * PIVOT, d, upside, glow, t);
}

// The upside-down hat's open brim, the idea slip fluttering into it, and the brim's near lip over it.
function drawHatOpening(ox, oy, d, upside, glow, t) {
  ctx.save();
  ctx.globalAlpha = upside;
  ctx.fillStyle = '#1C1026';
  ctx.beginPath(); ctx.ellipse(ox, oy, 46, 8.5, 0, 0, Math.PI * 2); ctx.fill();
  if (glow) {
    const g = ctx.createRadialGradient(ox, oy + 2, 2, ox, oy, 46);
    g.addColorStop(0, `rgba(255,214,170,${0.7 * glow})`); g.addColorStop(1, 'rgba(255,214,170,0)');
    ctx.fillStyle = g; ctx.fill();
  }
  ctx.restore();

  if (d > 0.4 && d < 1.15) {
    const f = Math.min(1, (d - 0.4) / 0.7);
    const sway = Math.cos(f * Math.PI * 2.5) * (1 - f);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, oy);                                      // above the opening…
    ctx.ellipse(ox, oy, 46, 8.5, 0, 0, Math.PI * 2);            // …and the opening itself
    ctx.clip();
    ctx.globalAlpha = f > 0.85 ? (1 - f) / 0.15 : 1;
    ctx.translate(ox + 30 * sway, oy - 130 + 138 * f ** 1.5);
    ctx.rotate(0.55 * sway);
    ctx.scale(1 - 0.2 * f, 1 - 0.2 * f);
    softGlow(0, 0, 22, '255,214,170', 0.45);
    ctx.fillStyle = '#FFF4E8';
    ctx.beginPath(); ctx.roundRect(-13, -9, 26, 18, 4); ctx.fill();
    ctx.fillStyle = 'rgba(255,140,120,.55)';
    for (const ly of [-3.5, 0.5, 4.5]) ctx.fillRect(-8, ly - 0.6, ly > 4 ? 10 : 16, 1.2);
    ctx.fillStyle = 'rgba(255,214,170,.9)';   // a tiny folded corner
    ctx.beginPath(); ctx.moveTo(13, -9); ctx.lineTo(13, -3); ctx.lineTo(7, -9); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // the brim's near lip passes in front of the slip as it goes in
  ctx.save();
  ctx.globalAlpha = upside;
  ctx.beginPath(); ctx.rect(ox - 70, oy, 140, 20); ctx.clip();
  ctx.beginPath();
  ctx.ellipse(ox, oy, 58, 12, 0, 0, Math.PI * 2);
  ctx.ellipse(ox, oy, 46, 8.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#47305A'; ctx.fill('evenodd');
  ctx.restore();
}

// ---------- drawing helpers ----------
const INK = '#1E1A16';

function shape(fill, path, lw = 2) {
  ctx.beginPath(); path(); ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  ctx.strokeStyle = INK; ctx.lineWidth = lw; ctx.stroke();
}

function drawBlob(t) {
  const p = st.pose;
  const asleep = sleepy();
  const breathe = 1 + (asleep ? 0.035 : 0.02) * Math.sin(t * (asleep ? 1.1 : 2.2));
  const sx = p.sx * breathe, sy = p.sy / Math.sqrt(breathe);
  const c = bodyCenter();
  const h = hue(t);
  const fill = st.health ? `hsl(${h}, 45%, 80%)` : st.alert ? `hsl(${h}, 95%, ${76 + 4 * Math.sin(t * 6)}%)` : `hsl(${h}, 88%, 78%)`;
  const shade = `hsl(${h}, 55%, 62%)`;
  const deep = `hsl(${h}, 40%, 30%)`;

  // ground shadow
  const sh = Math.max(0.35, 1 - p.y / 140);
  ctx.fillStyle = `rgba(0,0,0,${0.22 * sh})`;
  ctx.beginPath();
  ctx.ellipse(W / 2, groundY() + 4, R * 1.05 * sh * p.sx, 7 * sh, 0, 0, Math.PI * 2);
  ctx.fill();

  // alert glow rings (one still ring when motion is reduced)
  if (st.health) {
    // no happy glow while Bunny has a headache
  } else if (st.alert && calm) {
    ctx.strokeStyle = `hsla(${h}, 90%, 70%, .45)`;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(c.x, c.y, R * 1.45 * sx, R * 1.35 * sy, 0, 0, Math.PI * 2); ctx.stroke();
  } else if (st.alert) {
    for (let i = 0; i < 3; i++) {
      const k = ((t * 0.6 + i / 3) % 1);
      ctx.strokeStyle = `hsla(${h}, 90%, 70%, ${0.45 * (1 - k)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, R * (1.2 + k * 0.9) * sx, R * (1.1 + k * 0.8) * sy, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // orbiting motes: the "generative" aura
  for (let i = 0; i < 5; i++) {
    const a = t * (0.25 + i * 0.06) + i * 1.3;
    const rr = R * (1.45 + 0.15 * Math.sin(t * 0.8 + i));
    ctx.fillStyle = `hsla(${h + i * 12}, 90%, 78%, ${asleep ? 0.15 : 0.45})`;
    ctx.beginPath();
    ctx.arc(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr * 0.7, 1.6 + (i % 2), 0, Math.PI * 2);
    ctx.fill();
  }

  // ears (behind body)
  const earBase = R * 0.62 * sy;
  for (const side of [-1, 1]) {
    let ang = side * 0.26 + 0.05 * Math.sin(t * 1.6 + side)
      + side * 0.3 * st.pet                            // petted: ears relax back
      + st.tickle * 0.28 * Math.sin(t * 31 + side * 2);   // tickled: ears twitch
    if (st.hop) ang += side * 0.25 * Math.max(0, p.vy) - side * 0.35 * Math.max(0, -p.vy);
    if (st.thinking && side === 1) ang += 0.18 * Math.sin(t * 14);
    if (st.dragging) ang = side * 0.08 + 0.1 * Math.sin(t * 9 + side);
    if (asleep) ang = side * 0.95;   // floppy
    const len = (st.dragging ? 66 : 58) * sy;
    const bx = c.x + side * R * 0.38 * sx, by = c.y - earBase;
    const ex = bx + Math.sin(ang) * len / 2, ey = by - Math.cos(ang) * len / 2;
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.ellipse(ex, ey, 15 * sx, len / 2, ang, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = `hsla(340, 80%, 80%, .75)`;
    ctx.beginPath(); ctx.ellipse(ex, ey + 3, 7 * sx, len / 2 - 9, ang, 0, Math.PI * 2); ctx.fill();
  }

  // body: a wobbling egg
  const N = 72;
  ctx.beginPath();
  for (let i = 0; i <= N; i++) {
    const th = (i / N) * Math.PI * 2;
    const wob = 0.035 * Math.sin(3 * th + t * 1.3) + 0.022 * Math.sin(5 * th - t * 2.1) + 0.018 * Math.sin(2 * th + t * 0.7);
    const r = R * (1 + wob);
    const x = c.x + Math.cos(th) * r * 1.1 * sx;
    const y = c.y + Math.sin(th) * r * sy * (Math.sin(th) > 0 ? 0.95 : 1);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.closePath();
  const g = ctx.createRadialGradient(c.x - R * 0.35, c.y - R * 0.45, R * 0.1, c.x, c.y, R * 1.25);
  g.addColorStop(0, `hsl(${h}, 90%, 92%)`);
  g.addColorStop(0.55, fill);
  g.addColorStop(1, shade);
  ctx.fillStyle = g;
  ctx.fill();

  // face
  const look = st.facing * (st.hop ? 5 : 2);
  const fx = c.x + look, fy = c.y - R * 0.08 * sy;
  const blink = Math.max(0, 1 - Math.abs(t - st.blinkAt) / 0.07);
  if (t > st.blinkAt + 0.1) st.blinkAt = t + rand(2.5, 6);
  ctx.fillStyle = deep;
  ctx.strokeStyle = deep;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  const ouch = st.health && !st.dragging;   // headache: no smile anywhere on the face
  const happy = !ouch && (st.open || t < st.happyUntil);
  for (const side of [-1, 1]) {
    const exx = fx + side * R * 0.36 * sx;
    if (st.health && !st.dragging) {
      // headache: eyes squeezed shut, "> <"
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(exx - side * 4.5, fy - 4); ctx.lineTo(exx + side * 3, fy); ctx.lineTo(exx - side * 4.5, fy + 4);
      ctx.stroke();
      ctx.lineWidth = 2;
    } else if (happy && !asleep && !st.dragging) {
      // smiling "^ ^" eyes with a tiny sparkle
      ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(exx, fy + 2.5, 5.2, 1.12 * Math.PI, 1.88 * Math.PI); ctx.stroke();
      ctx.lineWidth = 2;
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath(); ctx.arc(exx + side * 6.5, fy - 5.5, 1.3 + 0.5 * Math.sin(t * 5 + side), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = deep;
    } else if (asleep || st.dragging) {
      ctx.beginPath();
      if (asleep) ctx.arc(exx, fy, 5, 0.15 * Math.PI, 0.85 * Math.PI);
      else { ctx.moveTo(exx - 5, fy - 3); ctx.lineTo(exx + 5, fy + 0); ctx.lineTo(exx - 5, fy + 3); }
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.ellipse(exx, fy, 4.6, 6.4 * (1 - blink * 0.9), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath(); ctx.arc(exx + 1.5, fy - 2.4, 1.5 * (1 - blink), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = deep;
    }
  }
  // cheeks (barely there with a headache)
  ctx.fillStyle = `hsla(345, 90%, 72%, ${ouch ? 0.18 : happy ? 0.7 : 0.45})`;
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.ellipse(fx + side * R * 0.6 * sx, fy + 10, happy ? 8 : 7, happy ? 4.6 : 4, 0, 0, Math.PI * 2); ctx.fill();
  }
  // nose + mouth
  ctx.fillStyle = 'hsl(345, 70%, 62%)';
  ctx.beginPath(); ctx.ellipse(fx, fy + 7, 2.6, 1.9, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath();
  if (ouch) {
    // a wobbly, pained frown
    const w = calm ? 0 : 0.8 * Math.sin(t * 6);
    ctx.moveTo(fx - 6, fy + 15);
    ctx.quadraticCurveTo(fx - 4, fy + 11 + w, fx - 1.5, fy + 13);
    ctx.quadraticCurveTo(fx + 1, fy + 15 - w, fx + 3.5, fy + 12.5);
    ctx.quadraticCurveTo(fx + 5, fy + 11.5, fx + 6, fy + 14.5);
  } else {
    ctx.moveTo(fx - 4, fy + 11); ctx.quadraticCurveTo(fx - 2, fy + 13, fx, fy + 10.5);
    ctx.quadraticCurveTo(fx + 2, fy + 13, fx + 4, fy + 11);
  }
  ctx.stroke();
  if (ouch) {
    // worried brows, raised in the middle
    ctx.lineWidth = 2.2;
    for (const side of [-1, 1]) {
      const bx = fx + side * R * 0.36 * sx;
      ctx.beginPath(); ctx.moveTo(bx - side * 1, fy - 14); ctx.lineTo(bx + side * 6, fy - 11); ctx.stroke();
    }
    ctx.lineWidth = 2;
    // a sweat drop that slides down the side of the head
    const k = calm ? 0.3 : (t * 0.5) % 1;
    const dx = fx + R * 0.72 * sx, dy = fy - 16 + k * 14;
    ctx.fillStyle = `rgba(150, 205, 245, ${calm ? 0.9 : 1 - k * 0.6})`;
    ctx.beginPath();
    ctx.moveTo(dx, dy - 8);
    ctx.quadraticCurveTo(dx + 5.5, dy, dx, dy + 5);
    ctx.quadraticCurveTo(dx - 5.5, dy, dx, dy - 8);
    ctx.fill();
  }

  // status above the head
  const top = c.y - R * 2.3 * sy;
  if (st.thinking) {
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = `hsla(${h}, 80%, 80%, ${0.4 + 0.6 * Math.max(0, Math.sin(t * 5 - i * 0.7))})`;
      ctx.beginPath(); ctx.arc(c.x - 12 + i * 12, top - 4 * Math.max(0, Math.sin(t * 5 - i * 0.7)), 3.5, 0, Math.PI * 2); ctx.fill();
    }
  } else if (st.alert && !st.open && !st.health) {
    const bob = 3 * Math.sin(t * 4);
    ctx.fillStyle = '#1E1A16';
    ctx.beginPath(); ctx.arc(c.x + R * 0.95, top + 14 + bob, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '700 15px "Space Grotesk", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('!', c.x + R * 0.95, top + 15 + bob);
  } else if (asleep) {
    ctx.fillStyle = `hsla(${h}, 70%, 85%, .8)`;
    ctx.font = '600 13px "Space Grotesk", sans-serif';
    ctx.textAlign = 'left';
    for (let i = 0; i < 3; i++) {
      const k = (t * 0.35 + i / 3) % 1;
      ctx.globalAlpha = 1 - k;
      ctx.fillText('z', c.x + R * 0.8 + k * 22, c.y - R - k * 45);
    }
    ctx.globalAlpha = 1;
  }
}

// ---------- main loop ----------
window.addEventListener('error', (e) => console.error(`renderer error: ${e.message} at ${e.lineno}`));
let lastFrameT = now();
function frame() {
  const t = now();
  const dt = Math.min(0.2, t - lastFrameT);
  lastFrameT = t;
  updateAffection(t, dt);
  if (st.dive) updateDive(t);
  else if (st.hop) updateHop(t);
  else if (st.dragging) Object.assign(st.pose, { y: 0, sx: 0.9, sy: 1.14, vy: 0 });
  else {
    // Petted: leans into the hand and squishes a little. Tickled: jiggles and wriggles.
    const pet = st.pet, tk = st.tickle;
    const jig = Math.sin(t * 38) * 0.06 * tk;
    Object.assign(st.pose, {
      y: tk * 2.5 * Math.abs(Math.sin(t * 24)),
      sx: 1 + 0.045 * pet + jig,
      sy: 1 - 0.055 * pet - jig,
      vy: 0,
    });
  }

  if (!st.hop && !st.dive && !st.dragging && !st.open && st.mode === 'creature' && !st.hole && st.pet < 0.1 && st.tickle < 0.1 && t > st.nextHopAt) {
    if (st.alert) { startHops(2, 0); st.nextHopAt = t + rand(2.5, 4); }
    else if (!sleepy() && !st.thinking) { startHops(Math.ceil(rand(0, 2)), rand(16, 26)); st.nextHopAt = t + rand(25, 55); }
    else st.nextHopAt = t + 5;
  }
  draw(calm ? t * 0.25 : t);
  setTimeout(frame, 1000 / targetFps());
}

// Frame budget: smooth enough for a desktop creature, gentle on CPU and battery.
// (Matching a 144 Hz screen cost ~12% of the whole CPU.)
function targetFps() {
  if (document.hidden) return 1;                                   // flung away or covered: barely tick
  if (st.hop || st.dragging || now() - st.drop < 2.2 || st.mode !== 'creature' || Math.abs(st.sink - (st.hole ? R * 1.25 : 0)) > 0.5) return 30;
  if (st.pet > 0.05 || st.tickle > 0.05 || affection.length) return 30;
  if (st.dive || (st.holeK > 0.02 && st.holeK < 0.98)) return 30;
  if (sleepy()) return 8;
  return calm ? 10 : 20;                                                       // idle breathing, blinking, twinkles
}

// ---------- petting and tickling ----------
// Only movement counts: a slow stroke pets the creature, a fast wiggle tickles it.
// Resting the cursor on it does nothing.
const affection = [];   // floating ♡ and sparkles: { x, y, t0, text, life }
const TICKLE_SPEED = 0.6;   // px per ms; slower than this (but still moving) is petting
let hovering = false, lastMove = null, lastPuff = 0;

function onCreatureMove(e) {
  const tNow = performance.now();
  if (lastMove && !st.dragging && st.mode === 'creature') {
    const dist = Math.hypot(e.screenX - lastMove.x, e.screenY - lastMove.y);
    const speed = dist / Math.max(1, tNow - lastMove.t);
    if (dist >= 3) {   // ignore tiny hand jitter
      if (speed > TICKLE_SPEED) st.tickle = Math.min(1, st.tickle + Math.min(0.25, speed * 0.06));
      else st.pet = Math.min(1, st.pet + dist * 0.012);   // a long slow stroke builds up to a full pet
    }
  }
  lastMove = { x: e.screenX, y: e.screenY, t: tNow };
}

function updateAffection(t, dt) {
  st.pet = Math.max(0, st.pet - dt * 0.9);       // fades about a second after the stroking stops
  st.tickle = Math.max(0, st.tickle - dt * 1.4);
  if (st.pet > 0.3 || st.tickle > 0.25) st.happyUntil = Math.max(st.happyUntil, t + 0.4);

  // little floating reactions
  const c = bodyCenter();
  if (st.tickle > 0.3 && t - lastPuff > 0.28) {
    lastPuff = t;
    affection.push({ x: c.x + rand(-38, 38), y: c.y - R * 1.1, t0: t, life: 0.9, text: ['✦', '✧'][Math.floor(rand(0, 2))] });
  } else if (st.pet > 0.6 && t - lastPuff > 0.7) {
    lastPuff = t;
    affection.push({ x: c.x + rand(-26, 26), y: c.y - R * 1.2, t0: t, life: 1.6, text: '♡' });
  }
  while (affection.length && t - affection[0].t0 > affection[0].life) affection.shift();
}

function drawAffection(t) {
  if (calm) { affection.length = 0; return; }
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const a of affection) {
    const k = (t - a.t0) / a.life;
    const heart = a.text === '♡';   // sparkles (✦ ✧) when tickled, hearts when petted
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    ctx.font = heart ? '700 15px "Space Grotesk", sans-serif' : '700 11px "Space Grotesk", sans-serif';
    const x = a.x + Math.sin(k * 6 + a.t0) * (heart ? 6 : 3);
    const y = a.y - k * (heart ? 34 : 28);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(20,14,30,.55)';
    ctx.strokeText(a.text, x, y);
    ctx.fillStyle = heart ? '#FF8FA8' : '#FFF4E0';
    ctx.fillText(a.text, x, y);
  }
  ctx.restore();
}
document.addEventListener('mouseleave', () => { hovering = false; lastMove = null; });

frame();

// ---------- mouse: click-through except on the bunny and bubble ----------
function overBunny(x, y) {
  // undo the on-screen CREATURE_SCALE so the shapes below can be tested at full size
  x = W / 2 + (x - W / 2) / CREATURE_SCALE;
  y = groundY() + (y - groundY()) / CREATURE_SCALE;
  if (st.mode === 'hat') return Math.abs(x - W / 2) < 66 && y > groundY() - 135 && y < groundY() + 14;
  const c = bodyCenter();
  if (st.hole && Math.hypot(x - (W / 2 + R * 1.05), y - (groundY() - R * 2.1)) < 18) return true;   // the "?"
  const dx = (x - c.x) / (R * 1.3), dy = (y - c.y) / (R * 1.2);
  if (dx * dx + dy * dy < 1) return true;
  return Math.abs(x - c.x) < R * 0.9 && y > c.y - R * 2.4 && y < c.y;
}
function overBubble(x, y) {
  const inside = (el) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom + 10;
  };
  return (st.open && inside(bubble)) || (st.mode !== 'creature' && inside(hatForm));
}

let interactive = false;
function setInteractive(on) {
  if (on === interactive) return;
  interactive = on;
  api.setIgnore(!on);
}

let press = null;
window.addEventListener('mousemove', (e) => {
  if (press) return;
  const onBunny = overBunny(e.clientX, e.clientY);
  hovering = onBunny;
  if (onBunny) onCreatureMove(e); else lastMove = null;
  cv.style.cursor = onBunny ? 'grab' : 'default';
  setInteractive(onBunny || overBubble(e.clientX, e.clientY));
});

cv.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !overBunny(e.clientX, e.clientY)) return;
  cv.setPointerCapture(e.pointerId);
  press = { sx: e.screenX, sy: e.screenY, offX: e.screenX - window.screenX, offY: e.screenY - window.screenY, moved: false, trail: [] };
});
// A quick flick (not a slow drag) throws Bunny off screen; it hides until summoned.
const FLING_SPEED = 1.4;   // screen px per ms at release
function flingVelocity(trail) {
  const nowMs = performance.now();
  const recent = trail.filter((p) => nowMs - p.t < 90);
  if (recent.length < 2) return null;
  const a = recent[0], b = recent[recent.length - 1];
  const dt = Math.max(1, b.t - a.t);
  return { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt };
}
cv.addEventListener('pointermove', (e) => {
  if (!press) return;
  if (!press.moved && Math.hypot(e.screenX - press.sx, e.screenY - press.sy) > 5) {
    press.moved = true;
    st.dragging = true;
    st.hop = null;
    cv.style.cursor = 'grabbing';
  }
  if (press.moved) {
    api.moveTo(e.screenX - press.offX, e.screenY - press.offY, true);
    press.trail.push({ x: e.screenX, y: e.screenY, t: performance.now() });
    if (press.trail.length > 8) press.trail.shift();
  }
});
cv.addEventListener('pointerup', (e) => {
  if (!press) return;
  const wasClick = !press.moved;
  const v = press.moved && flingVelocity(press.trail);
  press = null;
  st.dragging = false;
  st.nextHopAt = now() + rand(6, 12);
  if (v && Math.hypot(v.vx, v.vy) > FLING_SPEED) {
    if (st.open) closeBubble();
    if (st.mode !== 'creature') exitHat();
    api.dismiss(v.vx, v.vy);
    return;
  }
  if (!wasClick) { st.happyUntil = now() + 1.2; homeX = window.screenX + W / 2; api.land(); return; }   // dropped here: falls to the taskbar, new home
  // Single click: chat (or leave the hat). Double click: become the Mad Hatter's hat.
  if (clickTimer) {
    clearTimeout(clickTimer); clickTimer = null;
    if (st.mode !== 'creature') exitHat();
    else enterHat();
  } else {
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (st.mode !== 'creature') exitHat();
      else toggleBubble();
    }, 240);
  }
});
let clickTimer = null;
cv.addEventListener('contextmenu', (e) => {
  if (overBunny(e.clientX, e.clientY)) { e.preventDefault(); api.contextMenu(mono, calm); }
});

// ---------- speech bubble ----------
function esc(s) {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}
function fmt(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/^#{1,4}\s*(.+)$/gm, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '$1');
}

function addMsg(from, text) {
  if (tab !== 'chat') setTab('chat');   // a new message always shows in the chat
  const el = document.createElement('div');
  el.className = `msg ${from}`;
  el.innerHTML = fmt(text);
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

let greeted = false;
async function openBubble(startTab) {
  st.open = true;
  st.hop = null;
  bubble.classList.add('open');
  if (dayStamp() !== renderedDay) await restoreToday();   // a new day: start with a clean chat
  const last = await api.lastMessage();
  const unread = st.alert && last;
  if (unread) { st.alert = false; }
  else if (!greeted) {
    greeted = true;
    if (!myPriorities.length) startSetup(true);   // first run: ask for their top 3
    else if (!log.children.length) addMsg('bunny', 'Hi! 🐰 Tap one of your priorities below, or ask me anything.');
  }
  st.alert = false;
  // Something wrong comes first; then the rabbit hole; then an unread message; otherwise the to-do list.
  if (st.health && !st.healthShown) { setTab('chat'); showHealth(); }
  else if (st.hole || st.dive) { setTab('chat'); ensureHoleAsk(); }
  else if (startTab) setTab(startTab);
  else if (!unread && !st.awaitSetup && (await api.planGet()).tasks.some((x) => !x.done)) setTab('todo');
  else setTab('chat');
  log.scrollTop = log.scrollHeight;
  setTimeout(() => input.focus(), 50);
}
let lastListAt = -1e9;
function closeBubble() {
  st.open = false;
  bubble.classList.remove('open');
  st.nextHopAt = now() + rand(4, 10);
  if (st.awaitSetup) endSetup();
  if (st.awaitToken) { st.awaitToken = false; input.type = 'text'; input.value = ''; input.placeholder = 'Ask me anything…'; }
}
function toggleBubble() { st.open ? closeBubble() : openBubble(); }
document.getElementById('close').addEventListener('click', closeBubble);

function setBusy(b) { input.disabled = b; sendBtn.disabled = b; }

async function ask(text) {
  addMsg('me', text);
  const pending = addMsg('thinking', 'thinking…');
  setBusy(true);
  const res = await api.ask(text);
  pending.remove();
  if (res.text) addMsg('bunny', res.text);
  // What actually changed on the list, confirmed by the app rather than by Bunny's words.
  const fmtDue = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const CONFIRM = {
    saved: (c) => `📌 Saved: ${c.text}${c.due ? ` · ${fmtDue(c.due)}` : ''}`,
    due: (c) => `⏰ ${c.text} · now ${fmtDue(c.due)}`,
    done: (c) => `✓ Ticked off: ${c.text}`,
    removed: (c) => `🗑 Removed: ${c.text}`,
    missing: (c) => `I couldn't find "${c.text}" on your list.`,
  };
  for (const c of res.changes || []) addMsg('thinking', CONFIRM[c.kind](c));
  if (res.changes && res.changes.length) renderTodos();
  setBusy(false);
  input.focus();
}

// ---------- Bunny's remembered to-dos ----------

// Only today's conversation is shown.
const dayStamp = () => new Date().toLocaleDateString('en-CA');
let renderedDay = null;
async function restoreToday() {
  renderedDay = dayStamp();
  log.innerHTML = '';
  greeted = false;
  lastListAt = -1e9;
  for (const m of (await api.logGet()) || []) addMsg(m.from === 'me' ? 'me' : 'bunny', m.text);
}
restoreToday();


document.getElementById('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || input.disabled) return;
  input.value = '';
  // The To do and Ideas tabs always save there; questions Bunny is waiting on belong to the chat.
  if (tab === 'todo') return addTodo(text);
  if (tab === 'hat') return addToHat(text);
  if (st.awaitFocus) return setFocus(text);
  if (st.awaitSetup) return doSetup(text);
  if (st.awaitToken) return doToken(text);
  ask(text);
});
document.getElementById('chips').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || input.disabled) return;
  if (b.dataset.pid) runPriority(b.dataset.pid);
  else if (b.dataset.setup) st.awaitSetup ? input.focus() : startSetup(false);   // already asking: just type
  else if (b.dataset.hat) setTab('hat');
  else if (b.dataset.focus) focusChip();
  else if (b.dataset.todos) setTab('todo');
  else ask(b.dataset.ask);
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (st.mode !== 'creature') exitHat();
  else if (st.open) closeBubble();
});

// Buttons under a bunny message; each set can be used once.
function addActions(el, actions) {
  const row = document.createElement('div');
  row.className = 'actions';
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { row.querySelectorAll('button').forEach((x) => (x.disabled = true)); fn(); };
    row.appendChild(b);
  }
  el.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

// ---------- Tabs: Chat | To do | Hat ----------
// The to-do list and the hat have their own permanent places, so they never scroll away in the chat.
const panes = { chat: log, todo: document.getElementById('todoPane'), hat: document.getElementById('hatPane') };
const chipsEl = document.getElementById('chips');
const PLACEHOLDER = { chat: 'Ask me anything…', todo: 'Add a to-do…', hat: 'Add an idea…' };
let tab = 'chat';
document.getElementById('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setTab(b.dataset.tab);
});
function setTab(name) {
  if (!st.open) return openBubble(name);
  tab = name;
  for (const [k, el] of Object.entries(panes)) el.style.display = k === name ? '' : 'none';
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  chipsEl.style.display = name === 'chat' ? '' : 'none';
  if (name !== 'chat' || !(st.awaitFocus || st.awaitSetup || st.awaitToken)) input.placeholder = PLACEHOLDER[name];
  if (name === 'todo') renderTodos();
  if (name === 'hat') renderHat();
}
// The whole list: everything open, plus what was ticked off recently.
async function renderTodos() {
  const plan = await api.planGet();
  const open = plan.tasks.filter((x) => !x.done).length;
  document.getElementById('todoCount').textContent = open || '';
  if (tab !== 'todo') return;
  const pane = panes.todo;
  pane.innerHTML = '';
  if (!plan.tasks.length) {
    pane.innerHTML = `<div class="empty">Nothing on your list. Type below to add something, or just tell me in the chat.</div>`;
    return;
  }
  pane.insertAdjacentHTML('beforeend', `<div class="sub">${open} open${plan.tasks.length - open ? ` · ${plan.tasks.length - open} done recently` : ''}</div>`);
  const box = document.createElement('div');
  box.className = 'hatlist';
  for (const task of plan.tasks) {
    const row = document.createElement('label');
    row.className = 'hatrow';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = task.done;
    cb.style.cssText = 'flex:none;width:auto;margin:2px 0 0;accent-color:#7CF5CF';
    const span = document.createElement('span');
    span.textContent = task.text + (task.due && !task.done ? `  · ${new Date(task.due).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : '');
    if (task.done) span.style.textDecoration = 'line-through';
    cb.onchange = async () => {
      await api.planToggle(task.id);
      if (cb.checked) st.happyUntil = now() + 1.5;
      renderTodos();
    };
    const x = document.createElement('button');
    x.textContent = '×'; x.title = 'Remove';
    x.onclick = async (e) => { e.preventDefault(); await api.planRemove(task.id); renderTodos(); };
    row.append(cb, span, x);
    box.appendChild(row);
  }
  pane.appendChild(box);
}
async function addTodo(text) {
  try {
    await api.planAdd(text);
  } catch (e) {
    // never lose it quietly: put it back in the box and say so
    input.value = text;
    console.error(`to-do not saved: ${e && e.message}`);
    panes.todo.insertAdjacentHTML('afterbegin', '<div class="empty">⚠️ That did not save. Please press Send again.</div>');
    return;
  }
  st.happyUntil = now() + 1.2;
  renderTodos();
}
async function renderHat() {
  const pane = panes.hat;
  const list = await api.hatList();
  pane.innerHTML = '';
  if (!list.length) {
    pane.innerHTML = '<div class="empty">The hat is empty. Type an idea below, or double-click me to drop one in 🎩</div>';
    return;
  }
  pane.insertAdjacentHTML('beforeend', `<div class="sub">🎩 ${list.length} idea${list.length === 1 ? '' : 's'} in the hat. I'll bring them back when they fit.</div>`);
  const box = document.createElement('div');
  box.className = 'hatlist';
  for (const it of list) {
    const row = document.createElement('div');
    row.className = 'hatrow';
    row.innerHTML = `<span>${esc(it.text)}</span>`;
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = 'Take it out of the hat';
    x.onclick = async () => { await api.hatRemove(it.id); renderHat(); };
    row.appendChild(x);
    box.appendChild(row);
  }
  pane.appendChild(box);
}
async function addToHat(text) {
  await api.hatAdd(text);
  st.happyUntil = now() + 1.2;
  renderHat();
}
renderTodos();

// ---------- Health: a headache and a "!" when Bunny can't do its job ----------
st.health = null;
const BROKEN = { problem: 'broken', text: "🤕 I'm not connected properly, so nothing you add will be saved. Please close me and open me again." };
api.healthGet().then((h) => { st.health = BRIDGE_MISSING ? BROKEN : h; });
api.on('health', (h) => {
  const was = st.health;
  st.health = h;
  st.healthShown = false;
  if (!h && was && st.open) addMsg('bunny', 'All better! 🐰 Thanks for fixing that.');
});
api.on('show-health', () => (st.health ? setTab('chat') || showHealth() : null));
const HEALTH_ACTIONS = {
  login: [['Sign in again', 'signin'], ['Year-long login', 'token'], ['Check again', 'check']],
  missing: [['Get Claude Code', 'install'], ['Check again', 'check']],
  stuck: [['Restart me', 'restart']],
  broken: [['Close me', 'close']],
};
function showHealth() {
  if (!st.health) return;
  st.healthShown = true;
  const el = addMsg('bunny', st.health.text);
  addActions(el, (HEALTH_ACTIONS[st.health.problem] || []).map(([label, kind]) => [label, async () => {
    if (kind === 'close') return window.close();   // the connection to the app is gone, so close from here
    if (kind !== 'check') return api.healthAction(kind);
    const h = await api.healthCheck();
    st.health = h;
    if (h) { st.healthShown = false; showHealth(); } else addMsg('bunny', 'All better! 🐰');
  }]));
}

// ---------- First-run tour: what Bunny does, where things live, and the honest privacy note ----------
// One short line per step; details only when asked.
const TOUR = [
  "Hi, I'm Bunny 🐰 I remind you of what matters.",
  '🎩 Double-click me to drop an idea in my hat.',
  '🖱️ Right-click for settings. Flick me away to hide; the tray icon brings me back.',
];
async function startTour() {
  greeted = true;
  await openBubble('chat');
  tourStep(0);
}
function tourStep(i) {
  if (i < TOUR.length) {
    const el = addMsg('bunny', TOUR[i]);
    return addActions(el, [['Next', () => tourStep(i + 1)], ['Skip', () => tourClaude()]]);
  }
  tourClaude();
}
async function tourClaude() {
  const pending = addMsg('thinking', 'Checking Claude…');
  const h = await api.healthCheck();
  st.health = h;
  pending.remove();
  if (!h) { addMsg('bunny', 'Claude is connected ✓'); return tourRabbitHole(); }
  showHealth();
  addActions(addMsg('thinking', 'Fix it now or later.'), [['Continue', tourRabbitHole]]);
}
function tourRabbitHole() {
  const answer = (on) => () => { api.setWatch(on); tourEnd(); };
  const el = addMsg('bunny', '🕳️ Want me to spot rabbit holes?');
  addActions(el, [['Yes', answer(true)], ['No', answer(false)], ['How?', () => {
    const how = addMsg('bunny', 'I note window titles on your computer. Once an hour a summary goes to Claude (AI). No screenshots, typing or files.');
    addActions(how, [['Yes', answer(true)], ['No', answer(false)]]);
  }]]);
}
function tourEnd() {
  api.tourDone();
  startSetup(true);   // last step: their own top 3
}
api.tourGet().then((show) => { if (show) setTimeout(startTour, 1500); });

// ---------- Mad Hatter: the idea hat ----------
const hatForm = document.getElementById('hatForm');
const hatInput = document.getElementById('hatInput');

async function enterHat() {
  if (st.open) closeBubble();
  st.mode = 'hat';
  st.hop = null;
  hatForm.classList.add('open');
  setInteractive(true);
  hatInput.placeholder = 'Your idea…';
  setTimeout(() => hatInput.focus(), 80);
}
function exitHat() {
  st.mode = 'creature';
  hatForm.classList.remove('open');
  hatInput.value = '';
  st.happyUntil = now() + 1.5;
  st.nextHopAt = now() + rand(4, 8);
}
hatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = hatInput.value.trim();
  if (!text) return;
  hatInput.value = '';
  await api.hatAdd(text);
  hatInput.blur();
  if (calm) {   // no flip: a quiet confirmation instead
    hatInput.placeholder = 'In the hat ✓';
    setTimeout(() => { if (st.mode === 'hat') exitHat(); }, 900);
    return;
  }
  st.drop = now();
  hatForm.classList.remove('open');
  setTimeout(() => { if (st.mode === 'hat') exitHat(); }, 2100);
});


// ---------- Rabbit hole ----------
async function focusChip() {
  const f = await api.getFocus();
  if (!f) return askFocus();
  const el = addMsg('bunny', `🕳️ Current focus: ${f}`);
  addActions(el, [
    ['Change', askFocus],
    ['Clear', async () => { await api.setFocus(null); addMsg('bunny', 'Focus cleared. I\'ll judge rabbit holes against your usual work.'); }],
  ]);
}
function askFocus() {
  if (!st.open) openBubble();
  st.awaitFocus = true;
  addMsg('bunny', 'What are you working on right now? One line is enough.');
  input.placeholder = 'e.g. pitch deck';
  setTimeout(() => input.focus(), 60);
}
async function setFocus(text) {
  st.awaitFocus = false;
  input.placeholder = 'Ask me anything…';
  addMsg('me', text);
  await api.setFocus(text);
  addMsg('bunny', 'Got it. I\'ll keep an eye out for rabbit holes while you work on that 🐰');
}

function onRabbitHole(h) {
  st.hop = null;
  // The hole opens, then Bunny hops up and dives in (see updateDive); st.hole is set mid-dive.
  if (st.hole || st.dive) st.hole = h.status;
  else st.dive = { t0: now(), status: h.status };
  holeAsk(`🕳️ ${h.message}`);
}
// The question with the way-out buttons. Kept so it can be asked again if it got lost
// (a new day clears the chat, or the buttons were already used) while Bunny is still down there.
let holeMsg = null;
function holeAsk(text) {
  holeMsg = addMsg('bunny', text);
  addActions(holeMsg, [
    ['Back on track', () => climbOut('back')],
    ['I was focusing', () => climbOut('focusing')],
    ['On purpose (1 hour)', () => climbOut('snooze')],
  ]);
}
function ensureHoleAsk() {
  if (!(st.hole || st.dive)) return;
  const live = holeMsg && log.contains(holeMsg) && holeMsg.querySelector('.actions button:not(:disabled)');
  if (live) holeMsg.scrollIntoView({ block: 'nearest' });
  else holeAsk('🕳️ Still down the rabbit hole. How\'s it going?');
}
const CLIMB_OUT = {
  back: 'Hop! Back to it 🐰',
  focusing: 'My mistake, you were in the zone 🐰 I\'ll remember that kind of work counts, and leave you be.',
  snooze: 'Enjoy the detour. I\'ll check again in an hour.',
};
function climbOut(kind) {
  api.holeResponse(kind);
  st.dive = null;
  st.hole = null;
  st.happyUntil = now() + 2;
  setTimeout(() => { if (!st.hole && !st.dive) startHops(1, 0); }, 450);   // pop out with a little hop
  addMsg('bunny', CLIMB_OUT[kind]);
}

// The dive into the rabbit hole (1.1s): crouch, big hop up, then stretch and drop in head first.
const DIVE_S = 1.1;
function updateDive(t) {
  const p = Math.min(1, (t - st.dive.t0) / DIVE_S);
  const pose = st.pose;
  if (p < 0.25) {
    // the hole opens while Bunny notices it and crouches
    const q = Math.sin((Math.max(0, p - 0.1) / 0.15) * Math.PI / 2) * 0.22;
    Object.assign(pose, { y: 0, sx: 1 + q, sy: 1 - q, vy: 0 });
  } else if (p < 0.75) {
    const a = (p - 0.25) / 0.5;
    const stretch = 0.14 * Math.abs(Math.cos(a * Math.PI));
    Object.assign(pose, { y: Math.sin(a * Math.PI) * 66, sx: 1 - stretch * 0.6, sy: 1 + stretch, vy: Math.cos(a * Math.PI) });
  } else {
    if (!st.hole) st.hole = st.dive.status;   // now sinking into the hole
    Object.assign(pose, { y: 0, sx: 0.86, sy: 1.18, vy: -1 });
  }
  if (p >= 1) st.dive = null;
}
api.on('rabbit-hole', onRabbitHole);
api.on('enter-hat', enterHat);
api.on('ask-focus', askFocus);

// ---------- messages from the main process ----------
function onMessage(m) {
  log.querySelectorAll('.msg.thinking').forEach((el) => { if (!/^(📌|· earlier)/.test(el.textContent)) el.remove(); });
  // A replay after restart is already in the restored log; only the unread state matters.
  if (!m.replay) {
    const el = addMsg('bunny', m.text);
    if (m.actions && m.actions.length) {
      addActions(el, m.actions.map((k) => [TODO_ACTIONS[k.split(':')[0]] || k, () => todoAction(k)]));
    }
  }
  if (st.open) api.lastMessage();
  else { st.alert = true; st.nextHopAt = now(); }
}
api.on('message', onMessage);

// ---------- Year-long Claude login: the token is pasted here, never shown or kept in the chat ----------
api.on('token-setup', () => {
  if (!st.open) openBubble();
  addMsg('bunny', '🔑 A PowerShell window opened. Sign in there, then copy the token it shows (it starts with sk-ant-) and paste it here.');
  st.awaitToken = true;
  input.type = 'password';
  input.placeholder = 'paste the token…';
  setTimeout(() => input.focus(), 60);
});
async function doToken(text) {
  st.awaitToken = false;
  input.type = 'text';
  input.placeholder = 'Ask me anything…';
  addMsg('me', '🔑 ••••••••');
  setBusy(true);
  const res = await api.tokenSave(text);
  setBusy(false);
  addMsg('bunny', res.text);
  if (res.ok) st.happyUntil = now() + 2;
}
api.on('thinking', (b) => { st.thinking = b; });
// The list changed on disk: refresh it.
api.on('todos-changed', () => {
  renderTodos();
});
api.on('summoned', () => { homeX = null; st.happyUntil = now() + 2; if (st.mode !== 'hat') startHops(2, 0); });

// Heartbeat for troubleshooting: what the bunny thinks it's doing, every 20 seconds.
let framesDrawn = 0;
const _draw = draw;
draw = (t) => { framesDrawn++; _draw(t); };
if (new URLSearchParams(location.search).has('debug')) setInterval(() => console.log(`heartbeat ${JSON.stringify({ frames: framesDrawn, W, H, dpr: DPR, mode: st.mode, morph: +st.morph.toFixed(2), hole: st.hole, sink: +st.sink.toFixed(1), open: st.open, pose: st.pose, hop: !!st.hop, sleepy: sleepy(), hidden: document.hidden, vis: document.visibilityState })}`), 20000);

// ---------- Buttons under a to-do reminder ----------
const TODO_ACTIONS = { 'todo-done': 'Done ✓', 'todo-snooze': 'Remind me in 1h' };
async function todoAction(kind) {
  if (kind.startsWith('todo-done:')) { await api.todoDone(kind.slice(10)); st.happyUntil = now() + 1.5; addMsg('bunny', 'Done ✓ Nice.'); return renderTodos(); }
  if (kind.startsWith('todo-snooze:')) { await api.todoSnooze(kind.slice(12)); addMsg('bunny', 'I\'ll remind you again in an hour ⏰'); }
}

// ---------- Bunny: the user's own top 3 priorities ----------
// Each user tells Bunny, in their own words, the 3 things to keep them on; these become the buttons.
let myPriorities = [];
function renderChips() {
  const chips = document.getElementById('chips');
  chips.innerHTML = '';
  for (const p of myPriorities) {
    const b = document.createElement('button');
    b.dataset.pid = p.id;
    b.title = `${p.task}\n⏰ ${p.when}`;
    b.textContent = `${p.emoji} ${p.name}`;
    chips.appendChild(b);
  }
  chips.insertAdjacentHTML('beforeend',
    `<button data-setup="1" title="Change your top 3">${myPriorities.length ? '⚙️ Top 3' : '⭐ Set up my top 3'}</button>`);
}

async function loadPriorities() {
  const d = await api.prioritiesGet();
  myPriorities = d.priorities || [];
  renderChips();
  return d;
}

function runPriority(id) {
  const p = myPriorities.find((x) => x.id === id);
  addMsg('thinking', `${p ? `${p.emoji} ${p.name}` : 'On it'}… this can take a minute.`);
  api.runPriority(id);
}

function startSetup(firstRun) {
  if (!st.open) openBubble();
  st.awaitSetup = true;
  input.placeholder = 'Your top 3…';
  const el = firstRun || !myPriorities.length
    ? addMsg('bunny', 'Your top 3 are what I remind you about, on your schedule. 🐰\nType them below in one message, like:\n"post ideas weekdays at 10, newsletter every other Monday"')
    : addMsg('bunny', `Your top 3:\n${myPriorities.map((p) => `${p.emoji} ${p.name} · ${p.when}`).join('\n')}\nType what you'd like to change below.`);
  addActions(el, [['Not now', () => { endSetup(); addMsg('thinking', 'No problem. Tap the Top 3 button when you\'re ready.'); }]]);
  setTimeout(() => input.focus(), 60);
}

async function doSetup(text) {
  addMsg('me', text);
  const pending = addMsg('thinking', 'setting up…');
  setBusy(true);
  const res = await api.prioritiesSetup(text);
  pending.remove();
  setBusy(false);
  if (!res.ok) {
    addMsg('bunny', 'I couldn\'t turn that into priorities. Try something like "weekdays at 9, help me plan my day".');
    return;
  }
  if (res.reply) addMsg('bunny', res.reply);
  const card = addMsg('bunny', res.proposal.priorities.map((p) => `${p.emoji} ${p.name}\n⏰ ${p.when}\n${p.task}`).join('\n\n'));
  addActions(card, [
    ['Save these', async () => {
      endSetup();
      const saved = await api.prioritiesSave(res.proposal);
      myPriorities = saved.priorities;
      renderChips();
      st.happyUntil = now() + 2;
      addMsg('bunny', 'Saved ✓ Your buttons are below. Tap one any time, and I\'ll nudge you on schedule.');
    }],
    ['Change something', () => { st.awaitSetup = true; addMsg('thinking', 'Type what to change below.'); input.focus(); }],
  ]);
  st.awaitSetup = true;   // anything else they type refines the proposal until they save
}

function endSetup() {
  st.awaitSetup = false;
  input.placeholder = 'Ask me anything…';
}

loadPriorities().then((d) => { if (!d.priorities.length) { st.alert = true; st.nextHopAt = now(); } });
api.on('setup-priorities', () => startSetup(false));
api.on('show-hat', () => setTab('hat'));
api.on('show-tab', (name) => setTab(name));

// ---------- Monochrome ----------
// Grayscale with a little extra contrast for everything: the creature, effects and chat.
// States never rely on colour alone (badges, rings, "?" and eye shapes carry the meaning).
const MONO_KEY = 'mono-bunny';
let mono = false;
try { mono = localStorage.getItem(MONO_KEY) === '1'; } catch {}
function applyMono() {
  document.documentElement.style.filter = mono ? 'grayscale(1) contrast(1.15)' : '';
}
applyMono();
const CALM_KEY = 'calm-bunny';
try {
  const saved = localStorage.getItem(CALM_KEY);
  calm = saved === null ? matchMedia('(prefers-reduced-motion: reduce)').matches : saved === '1';
} catch {}
api.on('set-calm', (on) => {
  calm = !!on;
  try { localStorage.setItem(CALM_KEY, calm ? '1' : '0'); } catch {}
});
api.on('set-mono', (on) => {
  mono = !!on;
  try { localStorage.setItem(MONO_KEY, mono ? '1' : '0'); } catch {}
  applyMono();
});
