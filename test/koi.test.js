const test = require('node:test');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { createPond, parseInput, sampleTime } = require('../koi');
const { displayWidth } = require('../panel');

// Deterministic randomness, so every run sees the same pond.
const seeded = (seed = 1) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pond = (options = {}) => createPond({ cols: 40, rows: 20, random: seeded(), clock: () => 7.5, language: 'en', ...options });
const rowsWritten = frame => (frame.match(/\x1b\[\d+;1H/g) || []).length;
// Split a frame into its screen rows, keyed by row number, as plain text.
const screen = frame => Object.fromEntries(
  [...frame.matchAll(/\x1b\[(\d+);1H(.*?)(?=\x1b\[\d+;1H|\x1b\[0m\x1b\[\?2026l)/gs)].map(([, row, text]) => [Number(row), stripVTControlCharacters(text)]),
);

test('the light follows the hour: keyframes, wrap-around and smooth blends', () => {
  assert.equal(sampleTime(7.25).time, 2);
  assert.equal(sampleTime(12.2).time, 3);
  assert.deepEqual(sampleTime(24 + 7.25), sampleTime(7.25));
  assert.deepEqual(sampleTime(-12), sampleTime(12));
  const dawn = sampleTime(5.2), morning = sampleTime(7.25), between = sampleTime(6.2);
  for (let c = 0; c < 3; c++) {
    assert.ok(between.top[c] >= Math.min(dawn.top[c], morning.top[c]) && between.top[c] <= Math.max(dawn.top[c], morning.top[c]));
  }
  assert.ok(sampleTime(23).fly > 0.9 && sampleTime(12.2).fly < 1e-9, 'fireflies only at night');
});

test('mouse reports become pokes and feeds; releases, wheel and other sequences are ignored', () => {
  assert.deepEqual(parseInput('\x1b[<0;12;5M\x1b[<0;12;5m'), [{ type: 'poke', col: 12, row: 5, drag: false }]);
  assert.deepEqual(parseInput('\x1b[<32;13;6M'), [{ type: 'poke', col: 13, row: 6, drag: true }]);
  assert.deepEqual(parseInput('\x1b[<2;3;4M\x1b[<34;3;4M'), [{ type: 'feed', col: 3, row: 4 }]);
  assert.deepEqual(parseInput('\x1b[<64;3;4M\x1b[<65;3;4M\x1b[A\x1b[I\x1bOP'), []);
  assert.deepEqual(parseInput('f[]q\x03').map(e => e.key), ['f', '[', ']', 'q', 'ctrl-c']);
  assert.deepEqual(parseInput('\x1b'), [{ type: 'key', key: 'escape' }]);
  assert.deepEqual(parseInput('\x1bx'), [], 'Option+key is not Esc');
});

test('koi swim to food and eat it, leaving a ripple', () => {
  const p = pond();
  const [k] = p.koi;
  p.koi.length = 1;
  p.ripples.length = 0;
  p.food.length = 0;
  const mouth = [k.x + Math.cos(k.heading) * k.len * 0.5, k.y + Math.sin(k.heading) * k.len * 0.5];
  p.food.push({ x: mouth[0], y: mouth[1], life: 1, phase: 0 });
  p.update(0.05);
  assert.equal(p.food.length, 0);
  assert.ok(p.ripples.some(r => Math.hypot(r.x - mouth[0], r.y - mouth[1]) < 1), 'a ripple where the pellet was');

  const q = pond();
  q.koi.length = 1;
  const fish = q.koi[0];
  const far = [fish.x + Math.cos(fish.heading) * fish.len * 2, fish.y + Math.sin(fish.heading) * fish.len * 2];
  q.food.length = 0;
  q.food.push({ x: far[0], y: far[1], life: 1, phase: 0 });
  const before = Math.hypot(far[0] - fish.x, far[1] - fish.y);
  for (let i = 0; i < 10; i++) q.update(0.05);
  assert.ok(Math.hypot(q.food[0].x - fish.x, q.food[0].y - fish.y) < before, 'the koi closes in on food it can reach');
});

test('feeding scatters pellets where asked and stops at 40', () => {
  const p = pond();
  p.food.length = 0;
  p.feedCell(10, 5);
  assert.ok(p.food.length >= 5 && p.food.every(f => Math.hypot(f.x - 9.5, f.y - 9) <= 4));
  for (let i = 0; i < 20; i++) p.feed();
  assert.equal(p.food.length, 40);
});

test('touching the water ripples it and nearby koi dart away', () => {
  const p = pond();
  const [k] = p.koi;
  const away = [k.x - 3, k.y];
  const vx = k.vx;
  p.poke(away[0], away[1]);
  assert.ok(k.vx > vx, 'pushed away from the touch, along +x');
  assert.ok(p.ripples.some(r => r.x === away[0] && r.y === away[1] && r.maxR === 14));
});

test('the number of koi follows the pane size, from 3 to 14', () => {
  assert.equal(createPond({ cols: 12, rows: 8, random: seeded(), clock: () => 9 }).koi.length, 3);
  assert.equal(createPond({ cols: 300, rows: 90, random: seeded(), clock: () => 9 }).koi.length, 14);
  const p = pond();
  p.resize(120, 40);
  assert.equal(p.koi.length, 14);
  assert.ok(p.koi.every(k => k.x >= 2 && k.x <= 118 && k.y >= 2 && k.y <= 78));
});

test('a frame fills every cell, and only changed rows are sent again', () => {
  for (const language of ['en', 'zh-TW']) {
    const p = pond({ language });
    const first = p.render();
    const rows = screen(first);
    assert.equal(Object.keys(rows).length, 20);
    for (const text of Object.values(rows)) assert.equal(displayWidth(text), 40, `${language}: every row is exactly the pane width`);
    assert.equal(p.render(), '', 'nothing moved, nothing sent');
    p.update(0.1);
    const next = rowsWritten(p.render());
    assert.ok(next > 0 && next <= 20);
  }
});

test('the status line shows the time of day in the pane language, and h hides it', () => {
  assert.match(screen(pond().render())[20], /^ 07:30 Morning +click ripple/);
  assert.match(screen(pond({ language: 'zh-TW' }).render())[20], /^ 07:30 清晨 +點擊 漣漪/);
  const p = pond({ clock: () => 23.25 });
  assert.match(screen(p.render())[20], /23:15 Night/);
  p.key(']');
  p.key(']');
  assert.match(screen(p.render())[20], /01:15 Night/, '] moves an hour later, wrapping past midnight');
  p.key('h');
  assert.doesNotMatch(screen(p.render())[20] || '', /Night/);
});

test('space switches to a fast day cycle starting from the current time', () => {
  const p = pond({ clock: () => 7.5 });
  p.key(' ');
  assert.equal(p.hour(), 7.5);
  p.update(1);
  assert.ok(p.hour() > 7.5 && p.hour() < 7.6);
  p.key(' ');
  assert.equal(p.hour(), 7.5, 'back to the real clock');
});
