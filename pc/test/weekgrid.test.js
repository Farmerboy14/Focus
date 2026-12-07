'use strict';
// Editing the week with the mouse: shared edges move together, overnight blocks, inserting into a busy day.
const assert = require('assert');
const { test, run } = require('./harness');
const W = require('../app/ui/weekgrid');
const week = require('../app/res/week.json');

const titles = (l) => l.map((b) => b.start + '-' + b.end + ' ' + b.title);
const find = (days, k, title) => W.segments(days, k).findIndex((g) => g.b.title === title && !g.tail);

test('a weekday column starts with the tail of the night before', () => {
  const segs = W.segments(week, 'mon');
  assert.strictEqual(segs[0].tail, true);
  assert.strictEqual(segs[0].day, 'sun');
  assert.strictEqual(segs[0].e, 6 * 60 + 30);
  assert.strictEqual(segs[segs.length - 1].cont, true, 'Monday\'s Sleep runs on past midnight');
});

test('dragging a shared edge moves both blocks', () => {
  const n = find(week, 'mon', 'Store: floor and stocking');
  const r = W.drag(week, 'mon', n, 'end', 11 * 60);
  const mon = r.mon;
  assert.ok(titles(mon).indexOf('08:00-11:00 Store: floor and stocking') >= 0, titles(mon).join('\n'));
  assert.ok(titles(mon).indexOf('11:00-12:15 Catch-up') >= 0);
  assert.deepStrictEqual(Object.keys(r), ['mon'], 'only Monday changed');
});

test('an edge stops 5 minutes short of swallowing the neighbour', () => {
  const n = find(week, 'mon', 'Store: floor and stocking');
  const r = W.drag(week, 'mon', n, 'end', 14 * 60);
  assert.ok(titles(r.mon).indexOf('12:10-12:15 Catch-up') >= 0, titles(r.mon).join('\n'));
});

test('sliding a block moves the edges on both sides', () => {
  const n = find(week, 'mon', "Dad's website");
  const r = W.drag(week, 'mon', n, 'move', 15 * 60);       // 3:30 -> 3:00
  const t = titles(r.mon);
  assert.ok(t.indexOf('13:00-15:00 Ledger, register and scale') >= 0, t.join('\n'));
  assert.ok(t.indexOf("15:00-16:00 Dad's website") >= 0);
  assert.ok(t.indexOf('16:00-17:30 Catch-up and close-out') >= 0);
});

test('the morning edge moves last night\'s Sleep on the day before', () => {
  const segs = W.segments(week, 'mon');
  const n = segs.findIndex((g) => g.b.title === 'Up, and morning with God' && g.day === 'mon');
  const r = W.drag(week, 'mon', n, 'start', 6 * 60);
  assert.strictEqual(r.mon[0].start, '06:00');
  const sunSleep = r.sun[r.sun.length - 1];
  assert.strictEqual(sunSleep.title, 'Sleep');
  assert.strictEqual(sunSleep.end, '06:00');
});

test('dragging the tail\'s bottom edge changes the night before', () => {
  const r = W.drag(week, 'tue', 0, 'end', 7 * 60);
  assert.strictEqual(r.mon[r.mon.length - 1].end, '07:00');
  assert.strictEqual(r.tue[0].start, '07:00');
});

test('overnight blocks don\'t slide; nothing moved gives null', () => {
  const segs = W.segments(week, 'mon');
  assert.strictEqual(W.drag(week, 'mon', segs.length - 1, 'move', 20 * 60), null);
  const n = find(week, 'mon', 'Lunch and a walk');
  assert.strictEqual(W.drag(week, 'mon', n, 'move', 12 * 60 + 15), null);
});

test('placing a block in the middle of another splits it', () => {
  const r = W.place(week, 'mon', { start: '09:00', end: '10:00', title: 'Supplier call', preset: 'work', note: '' }, -1);
  const t = titles(r.mon);
  assert.ok(t.indexOf('08:00-09:00 Store: floor and stocking') >= 0, t.join('\n'));
  assert.ok(t.indexOf('09:00-10:00 Supplier call') >= 0);
  assert.ok(t.indexOf('10:00-11:30 Store: floor and stocking') >= 0);
});

test('placing over whole blocks removes them and trims the edges', () => {
  const r = W.place(week, 'mon', { start: '11:00', end: '13:30', title: 'Errands', preset: 'normal', note: '' }, -1);
  const t = titles(r.mon);
  assert.ok(t.indexOf('08:00-11:00 Store: floor and stocking') >= 0);
  assert.ok(!t.some((x) => /Catch-up$|Lunch and a walk/.test(x)), t.join('\n'));
  assert.ok(t.indexOf('13:30-15:30 Ledger, register and scale') >= 0);
});

test('an early block shortens the night before', () => {
  const r = W.place(week, 'mon', { start: '05:30', end: '06:30', title: 'Run', preset: 'strict', note: '' }, -1);
  assert.strictEqual(r.sun[r.sun.length - 1].end, '05:30');
});

test('editing a block in place keeps the rest', () => {
  const i = week.mon.findIndex((b) => b.title === 'Lunch and a walk');
  const r = W.place(week, 'mon', Object.assign({}, week.mon[i], { title: 'Lunch' }), i);
  assert.strictEqual(r.mon.length, week.mon.length);
  assert.ok(titles(r.mon).indexOf('12:15-13:00 Lunch') >= 0);
});

test('a new block clicked in fills up to the next block', () => {
  const days = { sun: [], mon: [{ start: '09:00', end: '10:00', title: 'A', preset: 'work', note: '' }], tue: [], wed: [], thu: [], fri: [], sat: [] };
  assert.deepStrictEqual(W.newAt(days, 'mon', 8 * 60 + 30), { s: 510, e: 540 });
  assert.deepStrictEqual(W.newAt(days, 'mon', 12 * 60), { s: 720, e: 780 });
});

test('copy a day to others', () => {
  const r = W.copyDay(week, 'mon', ['tue', 'wed', 'mon']);
  assert.deepStrictEqual(Object.keys(r), ['tue', 'wed']);
  assert.deepStrictEqual(r.tue, week.mon);
});

run();
