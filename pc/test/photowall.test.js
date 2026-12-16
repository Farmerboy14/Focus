'use strict';
// The photo wall's layout: every print stays in its space (clear of the schedule), whole even when turned,
// and the same photos land in the same places every time.
const assert = require('assert');
const W = require('../app/ui/photowall');
const { defaults, sanitize } = require('../app/lib/store');

function photos(n) {
  const a = [4 / 3, 0.8, 2 / 3, 0.75, 0.8, 0.87, 0.75, 2 / 3, 2 / 3, 0.75];
  const out = [];
  for (let i = 0; i < n; i++) out.push({ id: String(i + 1).padStart(2, '0') + '.jpg', a: a[i % a.length] });
  return out;
}
function corners(q) {
  const t = q.rot * Math.PI / 180, cx = q.x + q.w / 2, cy = q.y + q.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (s) {
    const dx = s[0] * q.w / 2, dy = s[1] * q.h / 2;
    return [cx + dx * Math.cos(t) - dy * Math.sin(t), cy + dx * Math.sin(t) + dy * Math.cos(t)];
  });
}
function inside(list, free) {
  list.forEach(function (q) {
    corners(q).forEach(function (c) {
      assert(c[0] >= free.x - 0.5 && c[0] <= free.x + free.w + 0.5 && c[1] >= free.y - 0.5 && c[1] <= free.y + free.h + 0.5,
        q.id + ' pokes out of its space: ' + c.map(Math.round));
    });
    assert(q.ph > 0 && q.pad > 0 && q.ph < q.h, q.id + ' has no photo in it');
    assert(Math.abs(q.rot) <= 4.3, q.id + ' is turned too far: ' + q.rot);
  });
}

// his screen: 1920x1080, the schedule column from x 1224
const free = { x: 38, y: 35, w: 1138, h: 981 };
const ten = W.layout(photos(10), free);
assert.strictEqual(ten.length, 10);
inside(ten, free);
// big enough to see: each photo at least a fifth of the screen's height
ten.forEach(function (q) { assert(q.ph > 1080 / 5, q.id + ' is too small: ' + Math.round(q.ph)); });
assert.deepStrictEqual(W.layout(photos(10), free), ten, 'the same photos should land in the same places');
// a mix of pins and tape, turned both ways
assert(ten.some(function (q) { return q.fast === 'pin'; }) && ten.some(function (q) { return q.fast === 'tape'; }));
assert(ten.some(function (q) { return q.rot > 0; }) && ten.some(function (q) { return q.rot < 0; }));
// no two photos (the pictures, not their white borders) cover each other's middles
for (let i = 0; i < ten.length; i++) for (let j = i + 1; j < ten.length; j++) {
  const a = ten[i], b = ten[j];
  const ax = a.x + a.w / 2, ay = a.y + a.pad + a.ph / 2, bx = b.x + b.w / 2, by = b.y + b.pad + b.ph / 2;
  assert(!(Math.abs(ax - bx) < (a.w + b.w) / 4 && Math.abs(ay - by) < (a.ph + b.ph) / 4), a.id + ' and ' + b.id + ' cover each other');
}

// one photo, lots of photos, a laptop with the schedule on the left, no room at all
inside(W.layout(photos(1), free), free);
const many = W.layout(photos(30), free);
assert.strictEqual(many.length, 30);
inside(many, free);
const laptop = { x: 560, y: 35, w: 770, h: 670 };
inside(W.layout(photos(10), laptop), laptop);
assert.deepStrictEqual(W.layout(photos(10), { x: 0, y: 0, w: 20, h: 20 }), []);
assert.deepStrictEqual(W.layout([], free), []);

// the on/off choice is kept, and only as a yes/no
const d = defaults();
d.settings.deskWall = false;
assert.strictEqual(sanitize(JSON.parse(JSON.stringify(d))).settings.deskWall, false);
d.settings.deskWall = 'yes';
assert.strictEqual(sanitize(JSON.parse(JSON.stringify(d))).settings.deskWall, undefined);

console.log('photowall: ok (' + ten.map(function (q) { return Math.round(q.ph); }).join(' ') + ' px tall)');
