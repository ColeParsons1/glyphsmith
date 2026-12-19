// Run with: node tests/font.test.js
'use strict';
var assert = require('assert');
var G = require('../js/geometry.js');
var S = require('../js/state.js');
var F = require('../js/font.js');

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

/* Worst distance from samples of the source outline to the TrueType outline. */
function deviation(contour, ttPoints) {
  var segs = F.trueTypeSegments(ttPoints).map(function (s) {
    if (!s.q) return { type: 'line', pts: [s.p0, s.p1] };
    return { type: 'cubic', pts: [s.p0, G.lerp(s.p0, s.q, 2 / 3), G.lerp(s.p1, s.q, 2 / 3), s.p1] };
  });
  var worst = 0;
  G.contourSegments(contour).forEach(function (seg) {
    for (var i = 0; i <= 24; i++) {
      var q = G.segmentPoint(seg, i / 24), best = Infinity;
      segs.forEach(function (s) { best = Math.min(best, G.nearestOnSegment(s, q).distance); });
      worst = Math.max(worst, best);
    }
  });
  return worst;
}

console.log('font.js');

test('default "a" converts to integer quadratic contours within budget', function () {
  var g = S.defaultGlyph();
  var tt = F.glyphToTrueType(g, 1);
  assert.strictEqual(tt.contours.length, 2);
  assert.ok(tt.maxBound <= 1);
  tt.contours.forEach(function (pts, ci) {
    pts.forEach(function (p) { assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y)); });
    var d = deviation(g.contours[ci], pts);
    assert.ok(d <= 1 + Math.SQRT1_2, 'contour ' + ci + ' deviates ' + d);
    assert.ok(pts[0].on, 'starts on-curve');
  });
});

test('implied on-curve points are dropped and restored', function () {
  var contour = { closed: true, points: [
    { x: 0, y: 0, type: 'on' }, { x: 0, y: 100, type: 'off' },
    { x: 50, y: 100, type: 'on' }, { x: 100, y: 100, type: 'off' },
    { x: 100, y: 0, type: 'on' }] };
  var tt = F.contourToTrueType(contour, 1);
  assert.deepStrictEqual(tt.points.map(function (p) { return [p.x, p.y, p.on]; }),
    [[0, 0, true], [0, 100, false], [100, 100, false], [100, 0, true]]);
  var segs = F.trueTypeSegments(tt.points);
  assert.strictEqual(segs.length, 3);
  assert.deepStrictEqual([segs[0].p1.x, segs[0].p1.y], [50, 100]);
  assert.strictEqual(segs[2].q, null, 'closing line');
});

test('open contours are closed and lines stay on-curve only', function () {
  var c = { closed: false, points: [
    { x: 0, y: 0, type: 'on' }, { x: 10.4, y: 0, type: 'on' }, { x: 10, y: 20.6, type: 'on' }] };
  var tt = F.contourToTrueType(c, 1);
  assert.deepStrictEqual(tt.points, [{ x: 0, y: 0, on: true }, { x: 10, y: 0, on: true }, { x: 10, y: 21, on: true }]);
  assert.strictEqual(tt.quads, 0);
});

test('tighter tolerance gives more quadratics', function () {
  var g = S.defaultGlyph();
  var coarse = F.glyphToTrueType(g, 4), fine = F.glyphToTrueType(g, 0.1);
  assert.ok(fine.quads > coarse.quads, fine.quads + ' vs ' + coarse.quads);
  assert.ok(fine.maxBound <= 0.1);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
