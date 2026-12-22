// An ambient koi pond for a Rex pane. rex-dev-panels.lua opens it with the koi_pond action.
// Click the water to make ripples (nearby koi dart away); right-click or press f to scatter food.
//
// World coordinates: one unit is one cell wide, and a cell is two units tall (terminal cells are
// roughly 1:2), so circles stay round. Rendering only rewrites rows that changed since the last frame.
const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { defaultLanguage } = require('./settings');
const { displayWidth } = require('./panel');

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
const times = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}
function noise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  return lerp(lerp(hash2(ix, iy), hash2(ix + 1, iy), ux), lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), ux), uy);
}

const TEXT = {
  'zh-TW': { times: ['深夜', '破曉', '清晨', '正午', '黃昏', '初夜'], hint: '點擊 漣漪 · 右鍵/f 餵食 · q 關閉' },
  en: { times: ['Night', 'Dawn', 'Morning', 'Noon', 'Dusk', 'Evening'], hint: 'click ripple · right-click/f feed · q close' },
};

const GLYPHS = {
  water: 'oauenvrcsmiwxy', leaf: 'mMwWqQdDbBpPgGoO', vein: '-/|\\', flower: 'eEcCoOaAsSyY',
  scale: 'bBdDpPqQgGoOMW', fin: 'iIlLrRtTvVyY', edge: 'sScCeEaAoOuUrRnN',
};

// Koi are only red, orange, black and white.
const PALETTES = [
  { base: [244, 240, 232], patches: [[212, 58, 40], [228, 78, 44]] },
  { base: [242, 236, 224], patches: [[214, 62, 38], [32, 28, 28]] },
  { base: [222, 86, 36], patches: [[246, 238, 222], [28, 24, 24]] },
  { base: [28, 26, 26], patches: [[216, 68, 36], [244, 238, 226]] },
  { base: [232, 118, 38], patches: [[248, 238, 214], [198, 62, 32]] },
  { base: [245, 242, 236], patches: [[204, 48, 36]] },
  { base: [238, 102, 34], patches: [[248, 226, 196]] },
  { base: [34, 30, 30], patches: [[236, 224, 206], [208, 72, 36]] },
];

// Light through the day. Values between keyframes are smoothstep-interpolated; `time` indexes TEXT.times.
const KEYFRAMES = [
  { h: 0, time: 0, top: [12, 26, 36], mid: [9, 20, 30], bot: [7, 15, 22], sun: [90, 120, 145], sunA: 0.03, amb: 0.62, fly: 1, leaf: [34, 62, 54] },
  { h: 5.2, time: 1, top: [28, 52, 62], mid: [16, 38, 48], bot: [10, 26, 34], sun: [224, 194, 140], sunA: 0.14, amb: 0.75, fly: 0.55, leaf: [56, 86, 62] },
  { h: 7.25, time: 2, top: [96, 134, 122], mid: [28, 86, 94], bot: [18, 58, 70], sun: [255, 234, 182], sunA: 0.34, amb: 0.96, fly: 0.04, leaf: [84, 128, 72] },
  { h: 12.2, time: 3, top: [36, 108, 118], mid: [24, 84, 98], bot: [18, 62, 78], sun: [235, 250, 250], sunA: 0.22, amb: 1.05, fly: 0, leaf: [82, 134, 70] },
  { h: 17.6, time: 4, top: [118, 84, 74], mid: [42, 62, 76], bot: [22, 38, 52], sun: [255, 178, 112], sunA: 0.28, amb: 0.85, fly: 0.32, leaf: [82, 92, 56] },
  { h: 20.5, time: 5, top: [18, 34, 48], mid: [12, 24, 36], bot: [8, 18, 28], sun: [120, 145, 175], sunA: 0.05, amb: 0.66, fly: 0.92, leaf: [40, 68, 58] },
  { h: 24, time: 0, top: [12, 26, 36], mid: [9, 20, 30], bot: [7, 15, 22], sun: [90, 120, 145], sunA: 0.03, amb: 0.62, fly: 1, leaf: [34, 62, 54] },
];

function sampleTime(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < KEYFRAMES.length - 2 && h > KEYFRAMES[i + 1].h) i++;
  const a = KEYFRAMES[i], b = KEYFRAMES[i + 1];
  const r = (h - a.h) / Math.max(0.001, b.h - a.h), t = r * r * (3 - 2 * r);
  return {
    time: t < 0.5 ? a.time : b.time,
    top: mix(a.top, b.top, t), mid: mix(a.mid, b.mid, t), bot: mix(a.bot, b.bot, t),
    sun: mix(a.sun, b.sun, t), sunA: lerp(a.sunA, b.sunA, t), amb: lerp(a.amb, b.amb, t),
    fly: lerp(a.fly, b.fly, t), leaf: mix(a.leaf, b.leaf, t),
  };
}

// Turn raw terminal input into events. Mouse reports use SGR encoding (mode 1006); columns and
// rows are 1-based. Releases and wheel turns are dropped; other escape sequences are skipped.
function parseInput(data) {
  const events = [];
  let i = 0;
  while (i < data.length) {
    const rest = data.slice(i);
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rest);
    if (mouse) {
      const b = Number(mouse[1]), col = Number(mouse[2]), row = Number(mouse[3]);
      if (mouse[4] === 'M' && !(b & 64)) {
        const drag = (b & 32) !== 0, button = b & 3;
        if (button === 0) events.push({ type: 'poke', col, row, drag });
        else if (button === 2 && !drag) events.push({ type: 'feed', col, row });
      }
      i += mouse[0].length;
      continue;
    }
    if (rest[0] === '\x1b') {
      const seq = /^\x1b(?:\[[0-9;?<]*[ -/]*[@-~]|O.)/.exec(rest);
      if (seq) i += seq[0].length;
      else if (rest.length === 1 || rest[1] === '\x1b') { events.push({ type: 'key', key: 'escape' }); i += 1; }
      else i += 2; // Option+key: ignored
      continue;
    }
    events.push({ type: 'key', key: rest[0] === '\x03' ? 'ctrl-c' : rest[0] });
    i += 1;
  }
  return events;
}

const realHour = () => {
  const d = new Date();
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
};

function createPond({ cols = 40, rows = 24, random = Math.random, clock = realHour, language = defaultLanguage() } = {}) {
  const text = TEXT[language] || TEXT.en;
  const koi = [], ripples = [], food = [], petals = [], flies = [];
  let W = 0, H = 0, N = 0, T = 0, cycle = false, cycleHour = 0, hourOffset = 0, showHud = true;
  let bgR, bgG, bgB, fgR, fgG, fgB, chs, bed, pads = [], lotus = [], prevRows = [];
  const pond = { cols: 0, rows: 0, koi, ripples, food };

  const hour = () => (cycle ? cycleHour : clock() + hourOffset);

  function spawnKoi(i) {
    const len = clamp(Math.min(W, H) * 0.3, 7, 16) * (0.85 + random() * 0.3);
    const palette = PALETTES[i % PALETTES.length];
    const patches = [];
    for (let p = 0, n = 3 + Math.floor(random() * 4); p < n; p++) {
      patches.push({
        s: 0.08 + random() * 0.74, u: (random() - 0.5) * 0.85,
        rs: 0.08 + random() * 0.13, ru: 0.38 + random() * 0.45,
        color: palette.patches[p % palette.patches.length],
      });
    }
    const angle = random() * Math.PI * 2, speed = len * (0.22 + random() * 0.12);
    return {
      x: W * (0.2 + random() * 0.6), y: H * (0.2 + random() * 0.6),
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, heading: angle, turnRate: 0, spine: 0,
      len, halfW: len / 9.6, baseSpeed: speed, depth: 0.5,
      depthPhase: random() * 6.28, swimPhase: random() * 6.28, tailTimer: random() * 1.5,
      base: palette.base, patches, seed: i * 17.3 + 5.1,
    };
  }

  function resize(c, r) {
    pond.cols = Math.max(12, c || 40);
    pond.rows = Math.max(8, r || 24);
    W = pond.cols; H = pond.rows * 2; N = pond.cols * pond.rows;
    bgR = new Float32Array(N); bgG = new Float32Array(N); bgB = new Float32Array(N);
    fgR = new Float32Array(N); fgG = new Float32Array(N); fgB = new Float32Array(N);
    chs = new Array(N).fill(' ');
    prevRows = [];
    const m = Math.min(W, H);
    // Lily pads hug the side edges and leave the middle to the koi.
    pads = [
      [0.12, 0.18, 0.14, 0.8], [0.86, 0.10, 0.11, 2.5], [0.10, 0.62, 0.10, -1.6],
      [0.88, 0.48, 0.13, -2.2], [0.84, 0.88, 0.12, 1.4], [0.16, 0.92, 0.09, 0.2],
    ].map(([rx, ry, rr, notch]) => ({ x: rx * W, y: ry * H, r: Math.max(2.2, rr * m), notch }));
    lotus = [
      { pad: 0, color: [244, 178, 192], tip: [255, 228, 232], angle: 0.3 },
      { pad: 3, color: [236, 152, 174], tip: [252, 214, 222], angle: -0.7 },
    ];
    // Pebbles on the bed never move, so they are only worked out when the size changes.
    bed = new Float32Array(N);
    for (let s = 0; s < N / 9; s++) {
      const px = hash2(s, 1.3) * W, py = hash2(s, 7.9) * H, rad = 1.5 + hash2(s, 3.7) * 4;
      const sign = hash2(s, 11.1) > 0.48 ? 1 : -1;
      for (let cy = Math.max(0, Math.floor((py - rad) / 2)); cy <= Math.min(pond.rows - 1, (py + rad) / 2); cy++) {
        for (let cx = Math.max(0, Math.floor(px - rad)); cx <= Math.min(pond.cols - 1, px + rad); cx++) {
          const d = Math.hypot(cx + 0.5 - px, (cy + 0.5) * 2 - py) / rad;
          if (d < 1) bed[cy * pond.cols + cx] = clamp(bed[cy * pond.cols + cx] + sign * (1 - d), -1, 1);
        }
      }
    }
    const want = clamp(Math.round((W * H) / 450), 3, 14);
    while (koi.length < want) koi.push(spawnKoi(koi.length));
    koi.length = want;
    for (const k of koi) { k.x = clamp(k.x, 2, W - 2); k.y = clamp(k.y, 2, H - 2); }
    if (!petals.length) {
      for (let i = 0; i < 6; i++) petals.push({ x: random() * W, y: random() * H, phase: random() * 6.28 });
      for (let i = 0; i < 8; i++) flies.push({ x: random() * W, y: random() * H, vx: 0, vy: 0, phase: random() * 6.28, speed: 1.4 + random() * 1.6 });
    }
  }

  function spawnRipple(x, y, maxR, speed, strength) {
    if (ripples.length > 40) ripples.shift();
    ripples.push({ x, y, r: 0.5, maxR, speed, strength, life: 1 });
  }

  // A ripple where the water was touched; koi close by dart away from it.
  function poke(x, y, drag = false) {
    spawnRipple(x, y, drag ? 9 : 14, 7, drag ? 0.55 : 0.9);
    for (const k of koi) {
      const dx = k.x - x, dy = k.y - y, d = Math.hypot(dx, dy);
      if (d < 12 && d > 0.01) {
        const push = (1 - d / 12) * k.baseSpeed * 2.2;
        k.vx += (dx / d) * push; k.vy += (dy / d) * push;
      }
    }
  }

  // A handful of pellets around (x, y), or around a random spot in the middle of the pond.
  function feed(x, y) {
    if (x === undefined) { x = W * (0.25 + random() * 0.5); y = H * (0.25 + random() * 0.5); }
    spawnRipple(x, y, 5, 5, 0.5);
    for (let i = 0, n = 5 + Math.floor(random() * 3); i < n && food.length < 40; i++) {
      const a = random() * 6.28, r = random() * 2.5;
      food.push({ x: clamp(x + Math.cos(a) * r, 1, W - 1), y: clamp(y + Math.sin(a) * r * 1.4, 1, H - 1), life: 1, phase: random() * 6.28 });
    }
  }

  function update(dt) {
    T += dt;
    if (cycle) cycleHour = (cycleHour + dt * 0.085) % 24; // about 4.7 minutes for a whole day

    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.r += rp.speed * dt;
      rp.life = 1 - rp.r / rp.maxR;
      if (rp.r >= rp.maxR) ripples.splice(i, 1);
    }
    for (let i = food.length - 1; i >= 0; i--) { // pellets drift, then sink after about 45 seconds
      const f = food[i];
      f.phase += dt; f.life -= dt / 45;
      f.x += Math.sin(f.phase * 0.7 + i) * 0.15 * dt;
      f.y += Math.cos(f.phase * 0.5 + i) * 0.2 * dt;
      if (f.life <= 0) food.splice(i, 1);
    }

    const margin = Math.max(2.5, Math.min(W, H) * 0.1);
    for (let i = 0; i < koi.length; i++) {
      const k = koi[i];
      k.swimPhase += dt * (2.5 + 0.35 * Math.sin(k.seed + T * 0.4));
      k.depthPhase += dt * 0.32;
      k.depth = 0.56 + 0.24 * Math.sin(k.depthPhase + k.seed * 0.1);
      const thrust = Math.max(0, Math.sin(k.swimPhase));
      let targetSpeed = k.baseSpeed * (0.58 + 0.52 * thrust);

      // Loose schooling: keep apart, line up, and drift together.
      let ax = 0, ay = 0, cx = 0, cy = 0, fx = 0, fy = 0, n = 0;
      const reach = k.len * 2, apart = k.len * 0.75;
      for (let j = 0; j < koi.length; j++) {
        if (i === j) continue;
        const o = koi[j], dx = o.x - k.x, dy = o.y - k.y, d2 = dx * dx + dy * dy;
        if (d2 < reach * reach && d2 > 0.01) {
          const d = Math.sqrt(d2);
          ax += o.vx; ay += o.vy; cx += o.x; cy += o.y; n++;
          if (d < apart) { fx -= (dx / d) * (apart - d) * 0.65; fy -= (dy / d) * (apart - d) * 0.65; }
        }
      }
      if (n) {
        fx += (ax / n - k.vx) * 0.18 + (cx / n - k.x) * 0.04;
        fy += (ay / n - k.vy) * 0.18 + (cy / n - k.y) * 0.04;
      }
      if (k.x < margin) fx += (margin - k.x) * 1.1;
      if (k.x > W - margin) fx -= (k.x - (W - margin)) * 1.1;
      if (k.y < margin) fy += (margin - k.y) * 1.1;
      if (k.y > H - margin) fy -= (k.y - (H - margin)) * 1.1;
      fx += Math.cos(T * 0.45 + k.seed) * k.len * 0.1;
      fy += Math.sin(T * 0.38 + k.seed * 1.3) * k.len * 0.1;

      // Swim for the nearest pellet in reach; eat it once the mouth touches it.
      const hx = k.x + Math.cos(k.heading) * k.len * 0.5, hy = k.y + Math.sin(k.heading) * k.len * 0.5;
      let best = -1, bestD = k.len * 3;
      for (let f = 0; f < food.length; f++) {
        const d = Math.hypot(food[f].x - hx, food[f].y - hy);
        if (d < bestD) { bestD = d; best = f; }
      }
      if (best >= 0) {
        const p = food[best];
        if (bestD < Math.max(1.2, k.len * 0.15)) {
          spawnRipple(p.x, p.y, 3.5, 5, 0.6);
          food.splice(best, 1);
        } else {
          fx += ((p.x - hx) / bestD) * k.baseSpeed * 2.4;
          fy += ((p.y - hy) / bestD) * k.baseSpeed * 2.4;
          targetSpeed *= 1.5;
        }
      }

      k.vx += fx * dt; k.vy += fy * dt;
      const speed = Math.hypot(k.vx, k.vy) || 1, next = lerp(speed, targetSpeed, Math.min(1, dt * 3));
      k.vx = (k.vx / speed) * next; k.vy = (k.vy / speed) * next;
      k.x += k.vx * dt; k.y += k.vy * dt;

      const heading = Math.atan2(k.vy, k.vx);
      let turn = heading - k.heading;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      k.heading = heading;
      k.turnRate = lerp(k.turnRate, clamp(turn / Math.max(dt, 0.008), -2.5, 2.5), Math.min(1, dt * 6));
      k.spine = lerp(k.spine, k.turnRate * 0.42, Math.min(1, dt * 5));

      k.tailTimer += dt * (thrust > 0.7 ? 2.2 : 0.75); // a faint ripple behind the tail now and then
      if (k.tailTimer >= 1.15) {
        k.tailTimer = 0;
        spawnRipple(k.x - Math.cos(k.heading) * k.len * 0.56, k.y - Math.sin(k.heading) * k.len * 0.56, k.len * 0.38, k.len * 0.18, 0.28);
      }
    }

    for (const p of petals) {
      p.phase += dt * 1.4;
      p.x += (0.5 + Math.sin(p.phase) * 0.4) * dt;
      p.y += (0.4 + Math.cos(p.phase * 0.8) * 0.3) * dt;
      if (p.x > W + 1) p.x = -1;
      if (p.y > H + 1) p.y = -1;
    }
    for (const f of flies) {
      f.phase += dt * f.speed;
      f.vx = clamp(f.vx + Math.sin(f.phase * 0.7) * 1.2 * dt, -2, 2);
      f.vy = clamp(f.vy + Math.cos(f.phase * 0.5) * 1.2 * dt, -1.6, 1.6);
      f.x = (f.x + f.vx * dt + W) % W;
      f.y = (f.y + f.vy * dt + H) % H;
    }
  }

  // ── drawing into the cell buffers ──
  const cellAt = (x, y) => {
    const cx = Math.floor(x), cy = Math.floor(y / 2);
    return cx < 0 || cy < 0 || cx >= pond.cols || cy >= pond.rows ? -1 : cy * pond.cols + cx;
  };
  const setBg = (i, c) => { bgR[i] = c[0]; bgG[i] = c[1]; bgB[i] = c[2]; };
  const setFg = (i, c) => { fgR[i] = c[0]; fgG[i] = c[1]; fgB[i] = c[2]; };
  const getBg = i => [bgR[i], bgG[i], bgB[i]];
  const shade = (i, k) => { bgR[i] *= k; bgG[i] *= k; bgB[i] *= k; };

  function drawWater(tod) {
    const glint = [195, 232, 230];
    for (let cy = 0; cy < pond.rows; cy++) {
      const t = cy / Math.max(1, pond.rows - 1);
      const base = t < 0.36 ? mix(tod.top, tod.mid, t / 0.36) : mix(tod.mid, tod.bot, (t - 0.36) / 0.64);
      const sun = t < 0.44 ? tod.sunA * (1 - t / 0.44) ** 2 : 0;
      for (let cx = 0; cx < pond.cols; cx++) {
        const i = cy * pond.cols + cx, wx = cx + 0.5, wy = (cy + 0.5) * 2;
        const n = noise(wx * 0.16 + T * 0.16, wy * 0.08 - T * 0.11);
        let c = times(base, tod.amb * (0.9 + (n - 0.5) * 0.3));
        if (bed[i] > 0) c = mix(c, [138, 116, 86], bed[i] * 0.16 * tod.amb);
        else if (bed[i] < 0) c = mix(c, [28, 72, 82], -bed[i] * 0.2);
        c = mix(c, tod.sun, sun);
        setBg(i, c);
        const n2 = noise(wx * 0.21 + T * 0.12 + 31, wy * 0.1 - T * 0.09);
        if (n2 > 0.68) {
          chs[i] = GLYPHS.water[Math.floor(n2 * 97 + cx * 7 + cy * 3) % GLYPHS.water.length];
          setFg(i, mix(c, sun > 0.06 ? tod.sun : glint, 0.12 + (n2 - 0.68) * 0.8 + sun * 0.8));
        } else chs[i] = ' ';
      }
    }
  }

  function drawRipples(tod) {
    const color = mix([195, 232, 230], tod.sun, tod.sunA * 0.6);
    for (const rp of ripples) {
      const a = rp.life * rp.life * rp.strength;
      if (a < 0.03) continue;
      const y0 = Math.max(0, Math.floor((rp.y - rp.r - 2) / 2)), y1 = Math.min(pond.rows - 1, Math.ceil((rp.y + rp.r + 2) / 2));
      const x0 = Math.max(0, Math.floor(rp.x - rp.r - 2)), x1 = Math.min(pond.cols - 1, Math.ceil(rp.x + rp.r + 2));
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const i = cy * pond.cols + cx, off = Math.hypot(cx + 0.5 - rp.x, (cy + 0.5) * 2 - rp.y) - rp.r;
          if (off > -1 && off < 1) { // crest: brighter, with a glyph
            const w = a * (1 - Math.abs(off));
            setBg(i, mix(getBg(i), color, w * 0.35));
            chs[i] = GLYPHS.edge[Math.floor(cx * 5 + cy * 3 + rp.r * 2) % GLYPHS.edge.length];
            setFg(i, mix(getBg(i), color, 0.35 + w * 0.65));
          } else if (off <= -1 && off > -2.6) { // trough: a little darker, so the surface rises and falls
            shade(i, 1 - a * 0.12 * (1 - Math.abs(off + 1.8) / 0.8));
          }
        }
      }
    }
  }

  function drawKoi(tod) {
    for (const k of [...koi].sort((a, b) => a.depth - b.depth)) {
      const px = k.x + (noise(k.x * 0.1 + T * 0.14, k.y * 0.1) - 0.5) * 0.6;
      const py = k.y + (noise(k.x * 0.1 + 13.7, k.y * 0.1 - T * 0.11) - 0.5) * 0.6;
      const size = 0.78 + k.depth * 0.34, len = k.len * size, hw = k.halfW * size, alpha = 0.72 + k.depth * 0.28;
      const ch = Math.cos(k.heading), sh = Math.sin(k.heading), nx = -sh, ny = ch;
      const lit = k.y < H * 0.38 ? (1 - k.y / (H * 0.38)) * tod.sunA * 0.45 : 0;
      const spine = s => {
        const lx = (0.5 - s) * len;
        const ly = Math.sin(k.swimPhase - s * 4.2) * s * s * len * 0.095 + k.spine * (s - 0.35) ** 2 * len * 0.48;
        return [px + lx * ch - ly * sh, py + lx * sh + ly * ch];
      };

      for (let s = 0.1; s <= 0.9; s += 0.08) { // shadow on the bed
        const [x, y] = spine(s), i = cellAt(x + 1, y + 2.2);
        if (i >= 0) shade(i, 1 - 0.22 * alpha);
      }
      const silver = mix([228, 226, 220], [255, 246, 226], lit);
      const fin = (x, y, g) => {
        const i = cellAt(x, y);
        if (i >= 0) { chs[i] = g; setFg(i, mix(getBg(i), silver, 0.55 * alpha)); }
      };
      const [fbx, fby] = spine(0.28); // pectoral fins
      for (const side of [-1, 1]) {
        for (let r = 0; r < 2; r++) {
          const back = (0.25 + r * 0.14) * len * 0.18, out = side * hw * (1.1 + r * 0.5);
          fin(fbx + nx * out - ch * back, fby + ny * out - sh * back, GLYPHS.fin[(r + (side > 0 ? 2 : 0)) % GLYPHS.fin.length]);
        }
      }
      const [tx, ty] = spine(0.96); // forked tail
      for (const lobe of [-1, 1]) {
        for (let t = 0.15; t <= 1; t += 0.2) {
          const spread = lobe * (t * 0.56 + 0.1) * hw * 2.15 + Math.sin(k.swimPhase - (1 + t * 0.7) * 4.2) * len * 0.04;
          fin(tx - ch * t * len * 0.34 + nx * spread, ty - sh * t * len * 0.34 + ny * spread, GLYPHS.fin[Math.floor(t * 9) % GLYPHS.fin.length]);
        }
      }
      const steps = Math.max(10, Math.ceil(len * 1.6)); // body: sweep along the spine, patches pick the colour
      for (let a = 0; a <= steps; a++) {
        const s = a / steps, half = hw * Math.sin(s ** 0.72 * Math.PI);
        const [x, y] = spine(s), across = Math.max(1, Math.round((half * 2) / 0.8));
        for (let b = 0; b <= across; b++) {
          const u = (b / across) * 2 - 1, i = cellAt(x + nx * u * half, y + ny * u * half);
          if (i < 0) continue;
          let c = k.base;
          for (const p of k.patches) {
            const ds = (s - p.s) / p.rs, du = (u - p.u) / p.ru;
            if (ds * ds + du * du < 1) { c = p.color; break; }
          }
          const body = times(c, clamp(tod.amb * (0.85 + (1 - Math.abs(u)) * 0.22) + lit, 0.42, 1.18));
          setBg(i, mix(getBg(i), times(body, 0.8), alpha));
          setFg(i, body.map(v => Math.min(255, v * 1.12)));
          chs[i] = GLYPHS.scale[(a * 3 + b + Math.floor(k.seed)) % GLYPHS.scale.length];
        }
      }
    }
  }

  function drawPads(tod) {
    for (const p of pads) {
      const y0 = Math.max(0, Math.floor((p.y - p.r - 2) / 2)), y1 = Math.min(pond.rows - 1, Math.ceil((p.y + p.r + 2) / 2));
      const x0 = Math.max(0, Math.floor(p.x - p.r - 1)), x1 = Math.min(pond.cols - 1, Math.ceil(p.x + p.r + 2));
      const leaf = mix(tod.leaf, [154, 184, 118], p.y < H * 0.36 ? (1 - p.y / (H * 0.36)) * tod.sunA * 0.42 : 0);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const i = cy * pond.cols + cx, dx = cx + 0.5 - p.x, dy = (cy + 0.5) * 2 - p.y, d = Math.hypot(dx, dy);
          if (d > p.r) { // the pad's shadow
            if (Math.hypot(dx - 0.6, dy - 1.2) < p.r) shade(i, 0.8);
            continue;
          }
          const ang = Math.atan2(dy, dx);
          let notch = ang - p.notch;
          while (notch > Math.PI) notch -= Math.PI * 2;
          while (notch < -Math.PI) notch += Math.PI * 2;
          if (Math.abs(notch) < 0.3) continue;
          const vein = d > 1 && d < p.r * 0.85 && Math.abs(Math.sin(ang * 4)) < 0.14;
          const c = times(leaf, 0.78 + (1 - d / p.r) * 0.28 + (hash2(cx + p.x, cy + p.y) - 0.5) * 0.12);
          setBg(i, times(c, 0.72));
          setFg(i, vein ? mix(c, [196, 224, 152], 0.5) : times(c, 1.25));
          chs[i] = vein
            ? GLYPHS.vein[Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 8) % GLYPHS.vein.length]
            : GLYPHS.leaf[(cx * 3 + cy * 5 + 99) % GLYPHS.leaf.length];
        }
      }
    }
    for (const fl of lotus) {
      const p = pads[fl.pad], sway = Math.sin(T * 0.9 + fl.angle) * 0.3;
      for (let n = 0; n < 8; n++) {
        const a = fl.angle + (Math.PI * 2 * n) / 8;
        for (const t of [0.5, 1]) {
          const i = cellAt(p.x + sway + Math.cos(a) * t * 2.2, p.y + Math.sin(a) * t * 2.6);
          if (i < 0) continue;
          chs[i] = GLYPHS.flower[n % GLYPHS.flower.length];
          setFg(i, mix(mix(fl.color, fl.tip, t), [255, 240, 200], tod.sunA * 0.25));
        }
      }
      const i = cellAt(p.x + sway, p.y);
      if (i >= 0) { chs[i] = 'o'; setFg(i, [236, 198, 92]); }
    }
  }

  function drawSurface(tod) {
    for (const f of food) { // pellets float on top of everything
      const i = cellAt(f.x, f.y);
      if (i < 0) continue;
      chs[i] = f.life > 0.25 ? 'o' : '.';
      setFg(i, mix(getBg(i), [214, 150, 80], 0.4 + f.life * 0.6));
    }
    for (const p of petals) {
      const i = cellAt(p.x, p.y);
      if (i < 0) continue;
      chs[i] = 'c';
      setFg(i, mix([246, 206, 214], [255, 228, 224], tod.sunA * 0.5));
    }
    if (tod.fly <= 0.02) return;
    for (const f of flies) { // fireflies come out at dusk and night
      const a = (0.35 + 0.65 * Math.max(0, Math.sin(f.phase)) ** 2) * tod.fly;
      const i = cellAt(f.x, f.y);
      if (a < 0.05 || i < 0) continue;
      setBg(i, mix(getBg(i), [120, 120, 60], a * 0.3));
      chs[i] = a > 0.5 ? '*' : '.';
      setFg(i, mix(getBg(i), [248, 240, 146], a));
    }
  }

  function drawStatus(tod) {
    if (!showHud) return;
    const h = ((hour() % 24) + 24) % 24;
    const clockText = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
    const line = ` ${clockText} ${text.times[tod.time]}${cycle ? ' 24h' : ''}  ${text.hint}`;
    const row = pond.rows - 1;
    for (let c = 0; c < pond.cols; c++) shade(row * pond.cols + c, 0.55);
    let col = 0;
    for (const char of line) {
      const w = displayWidth(char);
      if (col + w > pond.cols) break;
      const i = row * pond.cols + col;
      chs[i] = char;
      setFg(i, [200, 210, 215]);
      if (w === 2) chs[i + 1] = ''; // a wide character fills two cells; print nothing for the second
      col += w;
    }
  }

  // Draw a frame and return the escape sequences for the rows that changed since the last one.
  // Colours are rounded to steps of 4 so tiny changes don't resend a row.
  function render() {
    const tod = sampleTime(hour());
    drawWater(tod); drawRipples(tod); drawKoi(tod); drawPads(tod); drawSurface(tod); drawStatus(tod);
    const rgb = (r, g, b) => `${clamp(r, 0, 255) & 252};${clamp(g, 0, 255) & 252};${clamp(b, 0, 255) & 252}`;
    let output = '';
    for (let cy = 0; cy < pond.rows; cy++) {
      let line = '', lastBg = '', lastFg = '';
      for (let cx = 0; cx < pond.cols; cx++) {
        const i = cy * pond.cols + cx, char = chs[i];
        const bg = rgb(bgR[i], bgG[i], bgB[i]);
        if (bg !== lastBg) { line += `\x1b[48;2;${bg}m`; lastBg = bg; }
        if (char !== ' ' && char !== '') {
          const fg = rgb(fgR[i], fgG[i], fgB[i]);
          if (fg !== lastFg) { line += `\x1b[38;2;${fg}m`; lastFg = fg; }
        }
        line += char;
      }
      if (line !== prevRows[cy]) { output += `\x1b[${cy + 1};1H${line}`; prevRows[cy] = line; }
    }
    return output && `\x1b[?2026h${output}\x1b[0m\x1b[?2026l`;
  }

  function key(k) {
    if (k === 'f') feed();
    else if (k === ' ') {
      if (!cycle) cycleHour = ((hour() % 24) + 24) % 24;
      cycle = !cycle;
    } else if (k === '[' || k === ']') {
      const step = k === ']' ? 1 : -1;
      if (cycle) cycleHour = (cycleHour + step + 24) % 24;
      else hourOffset += step;
    } else if (k === 'h') {
      showHud = !showHud;
      prevRows = [];
    }
  }

  resize(cols, rows);
  return Object.assign(pond, {
    resize, update, render, key, hour, poke, feed,
    pokeCell: (col, row, drag) => poke(col - 0.5, (row - 0.5) * 2, drag),
    feedCell: (col, row) => feed(col - 0.5, (row - 0.5) * 2),
  });
}

function main() {
  const out = process.stdout, input = process.stdin;
  const fps = clamp(Number(process.env.KOI_FPS) || 12, 2, 30);
  const pond = createPond({ cols: out.columns, rows: out.rows });
  const restore = '\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[0m\x1b[?25h\x1b[?1049l';
  let ended = false;
  const quit = (code = 0) => {
    if (ended) return;
    ended = true;
    out.write(restore);
    if (input.isTTY) input.setRawMode(false);
    process.exit(code);
  };
  // Esc hands focus back to the last work terminal in this tab, like the other panels.
  const unfocus = () => {
    if (!process.env.REX_BLOCK) return;
    execFile('rex', ['do', '-b', process.env.REX_BLOCK, join(__dirname, 'rex-dev-panels.lua'), 'unfocus=true'], () => {});
  };

  let lastDrag = 0;
  input.setEncoding('utf8');
  input.on('data', data => {
    for (const e of parseInput(data)) {
      if (e.type === 'poke') {
        if (e.drag) {
          const now = Date.now();
          if (now - lastDrag < 90) continue;
          lastDrag = now;
        }
        pond.pokeCell(e.col, e.row, e.drag);
      } else if (e.type === 'feed') pond.feedCell(e.col, e.row);
      else if (e.key === 'q' || e.key === 'ctrl-c') quit();
      else if (e.key === 'escape') unfocus();
      else pond.key(e.key);
    }
  });
  out.on('resize', () => {
    pond.resize(out.columns, out.rows);
    out.write('\x1b[2J');
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => quit());
  process.on('uncaughtException', error => {
    out.write(restore);
    console.error(error);
    process.exit(1);
  });

  out.write('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[?1000h\x1b[?1002h\x1b[?1006h');
  if (input.isTTY) input.setRawMode(true);
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    pond.update(Math.min(0.15, (now - last) / 1000));
    last = now;
    out.write(pond.render());
  }, 1000 / fps);
}

if (require.main === module) main();
module.exports = { createPond, parseInput, sampleTime };
