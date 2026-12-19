// Run with: node tests/geometry.test.js
'use strict';
var assert = require('assert');
var G = require('../js/geometry.js');
var S = require('../js/state.js');

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}
function near(a, b, eps, msg) {
  assert.ok(Math.abs(a - b) <= eps, (msg || '') + ' expected ' + b + ' got ' + a + ' (eps ' + eps + ')');
}
function P(x, y) { return { x: x, y: y }; }

var arch = [P(0, 0), P(0, 100), P(100, 100), P(100, 0)];       // symmetric arch
var straight = [P(0, 0), P(10, 20), P(20, 40), P(30, 60)];     // evenly spaced line
var K = 0.5522847498307936;                                    // circle kappa
var quarter = [P(100, 0), P(100, 100 * K), P(100 * K, 100), P(0, 100)];

console.log('geometry.js');

test('cubicPoint hits endpoints at t=0 and t=1', function () {
  assert.deepStrictEqual(G.cubicPoint(arch[0], arch[1], arch[2], arch[3], 0), P(0, 0));
  assert.deepStrictEqual(G.cubicPoint(arch[0], arch[1], arch[2], arch[3], 1), P(100, 0));
});

test('cubicPoint midpoint of the arch is (50, 75)', function () {
  var m = G.cubicPoint(arch[0], arch[1], arch[2], arch[3], 0.5);
  near(m.x, 50, 1e-12); near(m.y, 75, 1e-12);
});

test('cubicPoint agrees with de Casteljau split point', function () {
  [0.1, 0.33, 0.8].forEach(function (t) {
    var m = G.cubicSplit(quarter[0], quarter[1], quarter[2], quarter[3], t)[0][3];
    var p = G.cubicPoint(quarter[0], quarter[1], quarter[2], quarter[3], t);
    near(m.x, p.x, 1e-9); near(m.y, p.y, 1e-9);
  });
});

test('derivative at ends equals 3*(p1-p0) and 3*(p3-p2)', function () {
  var d0 = G.cubicDerivative(arch[0], arch[1], arch[2], arch[3], 0);
  var d1 = G.cubicDerivative(arch[0], arch[1], arch[2], arch[3], 1);
  assert.deepStrictEqual(d0, P(0, 300));
  assert.deepStrictEqual(d1, P(0, -300));
});

test('unit tangent: arch top is horizontal, quarter circle tangent is perpendicular to radius', function () {
  var t = G.cubicTangent(arch[0], arch[1], arch[2], arch[3], 0.5);
  near(t.x, 1, 1e-12); near(t.y, 0, 1e-12);
  [0, 0.25, 0.5, 0.75, 1].forEach(function (u) {
    var p = G.cubicPoint(quarter[0], quarter[1], quarter[2], quarter[3], u);
    var tg = G.cubicTangent(quarter[0], quarter[1], quarter[2], quarter[3], u);
    near(Math.hypot(tg.x, tg.y), 1, 1e-12, 'unit length');
    near((p.x * tg.x + p.y * tg.y) / Math.hypot(p.x, p.y), 0, 2e-3, 'perpendicular');
  });
});

test('tangent survives coincident control points', function () {
  var t = G.cubicTangent(P(0, 0), P(0, 0), P(10, 0), P(10, 0), 0);
  near(t.x, 1, 1e-6); near(t.y, 0, 1e-6);
});

test('length of a straight cubic equals its chord', function () {
  near(G.cubicLength(straight[0], straight[1], straight[2], straight[3]), Math.hypot(30, 60), 1e-9);
});

test('quarter-circle cubic length is pi/2 * r within 0.05%', function () {
  var len = G.cubicLength(quarter[0], quarter[1], quarter[2], quarter[3], 0.001);
  near(len / (Math.PI * 50), 1, 5e-4);
});

test('length is additive across a split', function () {
  var h = G.cubicSplit(arch[0], arch[1], arch[2], arch[3], 0.3);
  var whole = G.cubicLength(arch[0], arch[1], arch[2], arch[3], 0.001);
  var parts = G.cubicLength(h[0][0], h[0][1], h[0][2], h[0][3], 0.001) +
              G.cubicLength(h[1][0], h[1][1], h[1][2], h[1][3], 0.001);
  near(parts, whole, 1e-3);
});

test('flattening stays within tolerance of the true curve', function () {
  var tol = 0.25;
  var poly = G.flattenCubic(arch[0], arch[1], arch[2], arch[3], tol);
  assert.ok(poly.length > 4, 'subdivided');
  assert.deepStrictEqual(poly[0], arch[0]);
  assert.deepStrictEqual(poly[poly.length - 1], arch[3]);
  // Every true curve sample is close to some polyline segment.
  for (var i = 0; i <= 200; i++) {
    var c = G.cubicPoint(arch[0], arch[1], arch[2], arch[3], i / 200);
    var best = Infinity;
    for (var j = 1; j < poly.length; j++) {
      var a = poly[j - 1], b = poly[j];
      var dx = b.x - a.x, dy = b.y - a.y;
      var t = Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(c.x - (a.x + t * dx), c.y - (a.y + t * dy)));
    }
    assert.ok(best <= tol + 1e-9, 'deviation ' + best);
  }
});

test('finer tolerance gives more points', function () {
  var coarse = G.flattenCubic(arch[0], arch[1], arch[2], arch[3], 2).length;
  var fine = G.flattenCubic(arch[0], arch[1], arch[2], arch[3], 0.05).length;
  assert.ok(fine > coarse);
});

test('cubicBBox finds interior extrema exactly', function () {
  assert.deepStrictEqual(G.cubicBBox(arch[0], arch[1], arch[2], arch[3]),
                         { minX: 0, minY: 0, maxX: 100, maxY: 75 });
  var s = [P(0, 0), P(-60, 50), P(160, 50), P(100, 0)];          // overshoots in x
  var box = G.cubicBBox(s[0], s[1], s[2], s[3]);
  var sampled = G.emptyBox();
  for (var i = 0; i <= 10000; i++) G.growBox(sampled, G.cubicPoint(s[0], s[1], s[2], s[3], i / 10000));
  near(box.minX, sampled.minX, 1e-3); near(box.maxX, sampled.maxX, 1e-3);
  near(box.maxY, sampled.maxY, 1e-3);
  assert.ok(box.maxX > 100 && box.minX < 0, 'overshoots both ends');
});

test('cubicBBox stays exact when the derivative is nearly linear', function () {
  // a = -y0 + 3y1 - 3y2 + y3 is tiny here, which made the textbook
  // quadratic formula lose ~0.16 units to cancellation.
  [1e-6, 1e-8, 1e-10, 1e-11, 3e-12, 1e-13, 0].forEach(function (e) {
    var box = G.cubicBBox(P(0, 0), P(1, 1000), P(2, 1000), P(3, e));
    near(box.maxY, 750, 1e-6, 'eps ' + e);
  });
  // Exactly-degenerate cubic still finds the single extremum.
  var flat = G.cubicBBox(P(0, 0), P(0, 0), P(0, 0), P(0, 0));
  assert.deepStrictEqual(flat, { minX: 0, minY: 0, maxX: 0, maxY: 0 });
});

test('contourSegments: lines, cubics, quadratic promotion, closing segment', function () {
  var c = { closed: true, points: [
    { x: 0, y: 0, type: 'on' }, { x: 100, y: 0, type: 'on' },
    { x: 150, y: 50, type: 'off' }, { x: 150, y: 100, type: 'off' }, { x: 100, y: 150, type: 'on' },
    { x: 0, y: 150, type: 'off' }
  ] };
  var segs = G.contourSegments(c);
  assert.strictEqual(segs.length, 3);
  assert.strictEqual(segs[0].type, 'line');
  assert.strictEqual(segs[1].type, 'cubic');
  assert.strictEqual(segs[2].type, 'cubic');          // quadratic wrap back to start
  assert.deepStrictEqual(segs[2].pts[3], c.points[0]);
  near(segs[2].pts[1].x, 100 + (0 - 100) * 2 / 3, 1e-12);
  var open = { closed: false, points: c.points.slice(0, 5) };
  assert.strictEqual(G.contourSegments(open).length, 2);
});

test('tAtLength inverts arc length', function () {
  var seg = { type: 'cubic', pts: quarter };
  var total = G.segmentLength(seg, 0.001);
  var t = G.tAtLength(seg, total / 2, 0.001);
  var m = G.cubicPoint(quarter[0], quarter[1], quarter[2], quarter[3], t);
  near(Math.atan2(m.y, m.x), Math.PI / 4, 2e-3);       // halfway round the arc
  assert.strictEqual(G.tAtLength(seg, 0), 0);
  assert.strictEqual(G.tAtLength(seg, total * 2), 1);
});

test('nearestOnSegment projects onto the curve', function () {
  var seg = { type: 'cubic', pts: arch };
  var hit = G.nearestOnSegment(seg, P(50, 90));
  near(hit.t, 0.5, 1e-4); near(hit.point.y, 75, 1e-3); near(hit.distance, 15, 1e-3);
});

test('cubicToQuadratics stays within tolerance and uses few pieces', function () {
  var seed = 7;
  function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 * 1000; }
  var worstRatio = 0;
  for (var k = 0; k < 200; k++) {
    var c = [P(rnd(), rnd()), P(rnd(), rnd()), P(rnd(), rnd()), P(rnd(), rnd())];
    [4, 1, 0.25].forEach(function (tol) {
      var quads = G.cubicToQuadratics(c[0], c[1], c[2], c[3], tol);
      var n = quads.length;
      assert.deepStrictEqual(quads[0].p0, c[0]);
      assert.deepStrictEqual(quads[n - 1].p1, c[3]);
      quads.forEach(function (q, i) {
        if (i) assert.deepStrictEqual(q.p0, quads[i - 1].p1, 'contiguous');
        assert.ok(q.bound <= tol * (1 + 1e-9), 'bound ' + q.bound);
        // Compare at equal parameter: piece i covers t in [i/n, (i+1)/n].
        for (var j = 0; j <= 16; j++) {
          var u = j / 16;
          var a = G.quadPoint(q.p0, q.q, q.p1, u);
          var b = G.cubicPoint(c[0], c[1], c[2], c[3], (i + u) / n);
          var d = G.dist(a, b);
          assert.ok(d <= tol + 1e-6, 'deviation ' + d + ' > ' + tol);
          worstRatio = Math.max(worstRatio, d / tol);
        }
      });
      if (n > 1) {
        // One fewer piece would break the guaranteed bound.
        var whole = Math.sqrt(3) / 36 * Math.hypot(c[3].x - 3 * c[2].x + 3 * c[1].x - c[0].x,
                                                   c[3].y - 3 * c[2].y + 3 * c[1].y - c[0].y);
        assert.ok(whole / Math.pow(n - 1, 3) > tol, 'piece count is minimal for the bound');
      }
    });
  }
  assert.ok(worstRatio > 0.5, 'bound is reasonably tight (worst ' + worstRatio.toFixed(3) + ')');
  // A quadratic written as a cubic converts to exactly one exact piece.
  var a = P(0, 0), q = P(50, 100), b = P(100, 0);
  var cub = [a, G.lerp(a, q, 2 / 3), G.lerp(b, q, 2 / 3), b];
  var one = G.cubicToQuadratics(cub[0], cub[1], cub[2], cub[3], 0.01);
  assert.strictEqual(one.length, 1);
  near(one[0].q.x, 50, 1e-9); near(one[0].q.y, 100, 1e-9);
});

test('default "a": two contours, opposite winding, sensible bbox', function () {
  var glyph = S.defaultGlyph();
  assert.strictEqual(glyph.contours.length, 2);
  var outer = G.signedArea(glyph.contours[0]), counter = G.signedArea(glyph.contours[1]);
  assert.ok(outer < 0 && counter > 0, 'outer clockwise, counter counter-clockwise');
  assert.ok(Math.abs(outer) > Math.abs(counter));
  var box = G.glyphBBox(glyph);
  assert.ok(box.minX >= 0 && box.maxX <= glyph.advanceWidth, 'inside advance');
  assert.ok(box.minY < 0 && box.minY > -20 && box.maxY > 500 && box.maxY < 520, 'x-height glyph');
  assert.ok(G.contourLength(glyph.contours[0]) > 1000);
});

test('glyphToPathData emits M/L/C/Z with flipped y', function () {
  var d = G.glyphToPathData({ contours: [{ closed: true, points: [
    { x: 0, y: 0, type: 'on' }, { x: 10, y: 0, type: 'on' },
    { x: 10, y: 5, type: 'off' }, { x: 5, y: 10, type: 'off' }, { x: 0, y: 10, type: 'on' }] }] }, 100);
  assert.strictEqual(d, 'M0 100 L10 100 C10 95 5 90 0 90 L0 100 Z');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
