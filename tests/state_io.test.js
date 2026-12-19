// Run with: node tests/state_io.test.js
'use strict';
var assert = require('assert');
var S = require('../js/state.js');
var IO = require('../js/io.js');

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

console.log('state.js + io.js');

test('serialize/parse round-trips the default document', function () {
  var doc = S.defaultDocument();
  var text = IO.serialize(doc);
  assert.deepStrictEqual(IO.parse(text), doc);
  assert.ok(/\{ "x": 470, "y": 500, "type": "on" \}/.test(text), 'one point per line');
});

test('parse rejects malformed documents with a clear message', function () {
  assert.throws(function () { IO.parse('{nope'); }, /invalid JSON/);
  assert.throws(function () { IO.parse('{"format":"svg"}'); }, /not a .glyphsmith/);
  var doc = S.defaultDocument();
  doc.glyph.contours[0].points[0].type = 'corner';
  assert.throws(function () { IO.parse(JSON.stringify(doc)); }, /type must be/);
  doc = S.defaultDocument();
  doc.glyph.contours[1].points[0].x = 'left';
  assert.throws(function () { IO.parse(JSON.stringify(doc)); }, /numeric x and y/);
});

test('parse reports malformed contours as GlyphError, not TypeError', function () {
  var doc = S.defaultDocument();
  doc.glyph.contours = [doc.glyph.contours[0], null];
  assert.throws(function () { IO.parse(JSON.stringify(doc)); },
    function (e) { return e instanceof IO.GlyphError && /contour 1 has no points array/.test(e.message); });
  doc.glyph.contours = { 0: 'x' };
  assert.throws(function () { IO.parse(JSON.stringify(doc)); },
    function (e) { return e instanceof IO.GlyphError && /contours must be an array/.test(e.message); });
  doc = S.defaultDocument();
  doc.glyph = 'a';
  assert.throws(function () { IO.parse(JSON.stringify(doc)); },
    function (e) { return e instanceof IO.GlyphError; });
});

test('validate rejects impossible metrics and multi-character unicode', function () {
  function bad(mut, re) {
    var doc = S.defaultDocument();
    mut(doc);
    assert.throws(function () { IO.parse(JSON.stringify(doc)); }, re);
  }
  bad(function (d) { d.unitsPerEm = 0; }, /unitsPerEm must be between/);
  bad(function (d) { d.ascender = -300; }, /ascender \(-300\) must be above descender/);
  bad(function (d) { d.capHeight = 'tall'; }, /capHeight must be a number/);
  bad(function (d) { d.glyph.unicode = 'ab'; }, /single character/);
  bad(function (d) { d.glyph.unicode = 7; }, /single character/);
  // An astral character is one character even though it is two UTF-16 units.
  var doc = S.defaultDocument();
  doc.glyph.unicode = '\ud835\udc1a';
  assert.ok(IO.validate(doc));
});

test('parse fills optional fields', function () {
  var doc = S.defaultDocument();
  delete doc.capHeight;
  delete doc.glyph.unicode;
  delete doc.glyph.contours[0].closed;
  var back = IO.parse(JSON.stringify(doc));
  assert.strictEqual(back.capHeight, 700);
  assert.strictEqual(back.glyph.unicode, 'a');
  assert.strictEqual(back.glyph.contours[0].closed, true);
});

test('toSVG produces a standalone svg path', function () {
  var svg = IO.toSVG(S.defaultDocument());
  assert.ok(svg.indexOf('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 1000"') === 0);
  assert.ok(/d="M[^"]+Z"/.test(svg));
});

test('undo/redo restores exact snapshots', function () {
  var st = new S.Store();
  var before = JSON.stringify(st.doc);
  st.selection = [{ c: 0, p: 0 }];
  st.checkpoint();
  st.moveSelection(10, -5);
  var moved = JSON.stringify(st.doc);
  assert.notStrictEqual(moved, before);
  assert.ok(st.undo());
  assert.strictEqual(JSON.stringify(st.doc), before);
  assert.ok(st.redo());
  assert.strictEqual(JSON.stringify(st.doc), moved);
  assert.ok(!st.redo(), 'nothing left to redo');
});

test('new checkpoint clears redo; no-op checkpoints are discarded', function () {
  var st = new S.Store();
  st.checkpoint();
  st.doc.glyph.advanceWidth = 600;
  st.undo();
  assert.ok(st.canRedo());
  st.checkpoint();
  assert.ok(!st.canRedo());
  st.discardCheckpointIfUnchanged();
  assert.ok(!st.canUndo());
});

test('dragging an on-curve point carries its handles', function () {
  var st = new S.Store();
  // Outer contour index 3 is on(530,20) with off handles at 2 and... none after.
  st.selection = [{ c: 1, p: 3 }];          // counter on(260,430): handles at 2 and 4
  var refs = st.dragSet().map(function (r) { return r.p; }).sort();
  assert.deepStrictEqual(refs, [2, 3, 4]);
  st.selection = [{ c: 1, p: 0 }];          // wraps: handle at 1, previous is on(400,110)
  refs = st.dragSet().map(function (r) { return r.p; }).sort();
  assert.deepStrictEqual(refs, [0, 1]);
});

test('deleting an on-curve point removes its handles and keeps the contour valid', function () {
  var st = new S.Store();
  var n = st.doc.glyph.contours[1].points.length;
  st.selection = [{ c: 1, p: 3 }];
  assert.ok(st.deleteSelection());
  var pts = st.doc.glyph.contours[1].points;
  assert.strictEqual(pts.length, n - 3);
  IO.validate(st.doc);
  // Never more than two off-curve points in a row.
  var run = 0, maxRun = 0;
  pts.concat(pts).forEach(function (p) { run = p.type === 'off' ? run + 1 : 0; maxRun = Math.max(maxRun, run); });
  assert.ok(maxRun <= 2);
  st.undo();
  assert.strictEqual(st.doc.glyph.contours[1].points.length, n);
});

test('deleting most of a contour removes it', function () {
  var st = new S.Store();
  var refs = [];
  st.doc.glyph.contours[1].points.forEach(function (_, i) { if (i > 0) refs.push({ c: 1, p: i }); });
  st.select(refs, false);
  st.deleteSelection();
  assert.strictEqual(st.doc.glyph.contours.length, 1);
});

test('normalizeOffRuns keeps at most two handles between on-curve points', function () {
  var on = function (x) { return { x: x, y: 0, type: 'on' }; };
  var off = function (x) { return { x: x, y: 1, type: 'off' }; };
  var out = S.normalizeOffRuns([on(0), off(1), off(2), off(3), on(4)], false);
  assert.deepStrictEqual(out.map(function (p) { return p.x; }), [0, 1, 3, 4]);
});

test('parseNumberField treats blank input as no value, not zero', function () {
  assert.strictEqual(S.parseNumberField(''), null);
  assert.strictEqual(S.parseNumberField('   '), null);
  assert.strictEqual(S.parseNumberField('abc'), null);
  assert.strictEqual(S.parseNumberField('Infinity'), null);
  assert.strictEqual(S.parseNumberField(' 42 '), 42);
  assert.strictEqual(S.parseNumberField('-12.5'), -12.5);
  assert.strictEqual(S.parseNumberField('0'), 0);
});

test('chars and firstChar keep astral characters whole', function () {
  var bold = '\ud835\udc1a';                      // MATHEMATICAL BOLD SMALL A
  assert.deepStrictEqual(S.chars('a' + bold + 'b'), ['a', bold, 'b']);
  assert.strictEqual(S.firstChar(bold + 'x'), bold);
  assert.strictEqual(S.firstChar(''), '');
  assert.strictEqual(S.firstChar(null), '');
});

var G = require('../js/geometry.js');

function sampleOutline(contour) {
  var out = [];
  G.contourSegments(contour).forEach(function (seg) {
    for (var i = 0; i <= 20; i++) out.push(G.segmentPoint(seg, i / 20));
  });
  return out;
}
function maxDeviation(samples, contour) {
  var segs = G.contourSegments(contour), worst = 0;
  samples.forEach(function (q) {
    var best = Infinity;
    segs.forEach(function (s) { best = Math.min(best, G.nearestOnSegment(s, q).distance); });
    worst = Math.max(worst, best);
  });
  return worst;
}

test('splitSegment keeps the outline and selects the new on-curve point', function () {
  var st = new S.Store();
  var before = sampleOutline(st.doc.glyph.contours[1]);
  var seg = G.contourSegments(st.doc.glyph.contours[1])[1];   // cubic (260,430)->(130,250)
  st.splitSegment(1, seg, 0.4);
  var c = st.doc.glyph.contours[1];
  assert.strictEqual(c.points.length, 16);
  assert.strictEqual(st.point(st.selection[0]).type, 'on');
  assert.ok(maxDeviation(before, c) < 0.05, 'shape unchanged');
  IO.validate(st.doc);
});

test('splitting the closing segment keeps the contour start point', function () {
  var st = new S.Store();
  var c0 = st.doc.glyph.contours[0];
  var segs = G.contourSegments(c0);
  var closing = segs[segs.length - 1];                       // line (400,500) -> (470,500)
  assert.ok(closing.from > closing.to);
  st.splitSegment(0, closing, 0.5);
  var pts = st.doc.glyph.contours[0].points;
  assert.deepStrictEqual(pts[0], { x: 470, y: 500, type: 'on' }, 'start point unchanged');
  assert.deepStrictEqual(pts[pts.length - 1], { x: 435, y: 500, type: 'on' });
  assert.deepStrictEqual(st.selection, [{ c: 0, p: pts.length - 1 }]);

  // Closing cubic whose leading handles sit at the front of the array.
  var doc = S.defaultDocument();
  doc.glyph.contours = [{ closed: true, points: [
    { x: 0, y: 100, type: 'off' }, { x: 100, y: 100, type: 'off' },
    { x: 100, y: 0, type: 'on' }, { x: 0, y: 0, type: 'on' }] }];
  st = new S.Store(doc);
  var before = sampleOutline(st.doc.glyph.contours[0]);
  var wrap = G.contourSegments(st.doc.glyph.contours[0])[1];
  assert.deepStrictEqual([wrap.from, wrap.to], [3, 2]);
  st.splitSegment(0, wrap, 0.5);
  var out = st.doc.glyph.contours[0].points;
  assert.deepStrictEqual(out[0], { x: 100, y: 0, type: 'on' });
  assert.ok(maxDeviation(before, st.doc.glyph.contours[0]) < 0.05);
  assert.strictEqual(st.point(st.selection[0]).type, 'on');
});

test('toggleSegment turns lines into curves and back', function () {
  var st = new S.Store();
  var n = st.doc.glyph.contours[0].points.length;
  var segs = G.contourSegments(st.doc.glyph.contours[0]);
  st.toggleSegment(0, segs[segs.length - 1]);              // closing line -> curve
  var c = st.doc.glyph.contours[0];
  assert.strictEqual(c.points.length, n + 2);
  assert.deepStrictEqual(c.points[0], { x: 470, y: 500, type: 'on' });
  segs = G.contourSegments(c);
  assert.strictEqual(segs[segs.length - 1].type, 'cubic');
  st.toggleSegment(0, segs[segs.length - 1]);              // and back
  assert.deepStrictEqual(st.doc, S.defaultDocument());
});

test('reverseContours flips winding and keeps the start point', function () {
  var st = new S.Store();
  var area = G.signedArea(st.doc.glyph.contours[1]);
  assert.strictEqual(st.reverseContours([1]), 1);
  var c = st.doc.glyph.contours[1];
  assert.deepStrictEqual(c.points[0], { x: 400, y: 390, type: 'on' });
  assert.ok(Math.abs(G.signedArea(c) + area) < 1e-6, 'area negated');
  st.reverseContours([1]);
  assert.deepStrictEqual(st.doc, S.defaultDocument(), 'reversing twice is identity');
});

test('correctDirections orients outers clockwise and counters counter-clockwise', function () {
  var st = new S.Store();
  assert.strictEqual(st.correctDirections(), 0, 'default "a" is already correct');
  st.reverseContours();                                  // break both
  assert.ok(st.canUndo());
  assert.strictEqual(st.correctDirections(), 2);
  assert.deepStrictEqual(st.doc, S.defaultDocument());
  assert.deepStrictEqual(G.contourDepths(st.doc.glyph), [0, 1]);
});

test('toggleSmooth aligns handles and round-trips through the file format', function () {
  var st = new S.Store();
  // Counter point 6 is on(130,250) between handles (130,350) and (130,150):
  // already collinear, so make it lopsided first.
  st.doc.glyph.contours[1].points[5] = { x: 100, y: 330, type: 'off' };
  st.selection = [{ c: 1, p: 6 }];
  assert.strictEqual(st.toggleSmooth(), true);
  var pts = st.doc.glyph.contours[1].points, p = pts[6], a = pts[5], b = pts[7];
  assert.strictEqual(p.smooth, true);
  var cross = (a.x - p.x) * (b.y - p.y) - (a.y - p.y) * (b.x - p.x);
  var dot = (a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y);
  assert.ok(Math.abs(cross) < 60, 'collinear (cross ' + cross + ')');
  assert.ok(dot < 0, 'handles on opposite sides');
  assert.ok(Math.abs(Math.hypot(b.x - p.x, b.y - p.y) - 100) < 0.02, 'lengths kept');
  var text = IO.serialize(st.doc);
  assert.ok(/\{ "x": 130, "y": 250, "type": "on", "smooth": true \}/.test(text));
  assert.deepStrictEqual(IO.parse(text), st.doc);
  assert.strictEqual(st.toggleSmooth(), false);
  assert.strictEqual(st.doc.glyph.contours[1].points[6].smooth, undefined);
  st.selection = [{ c: 1, p: 5 }];
  assert.strictEqual(st.toggleSmooth(), null, 'off-curve points cannot be smooth');
});

test('a smooth point next to a line lines its handle up with the line', function () {
  var c = { closed: false, points: [
    { x: 0, y: 0, type: 'on' }, { x: 100, y: 0, type: 'on', smooth: true },
    { x: 150, y: 40, type: 'off' }, { x: 200, y: 100, type: 'off' }, { x: 200, y: 200, type: 'on' }] };
  S.alignSmooth(c, 1);
  assert.strictEqual(c.points[2].y, 0);
  assert.ok(Math.abs(c.points[2].x - (100 + Math.hypot(50, 40))) < 0.01);
});

test('moving a handle of a smooth point swings the opposite handle', function () {
  var st = new S.Store();
  st.selection = [{ c: 1, p: 6 }];               // on(130,250), handles (130,350)/(130,150)
  st.toggleSmooth();
  st.selection = [{ c: 1, p: 5 }];               // the upper handle
  st.moveSelection(40, 0);                       // now (170,350)
  var pts = st.doc.glyph.contours[1].points;
  // Opposite handle keeps length 100 and points away from (170,350).
  var u = Math.hypot(40, 100);
  assert.ok(Math.abs(pts[7].x - (130 - 40 * 100 / u)) < 0.01, 'x ' + pts[7].x);
  assert.ok(Math.abs(pts[7].y - (250 - 100 * 100 / u)) < 0.01, 'y ' + pts[7].y);
  // Corner points leave the other handle alone.
  st = new S.Store();
  st.selection = [{ c: 1, p: 5 }];
  st.moveSelection(40, 0);
  assert.deepStrictEqual(st.doc.glyph.contours[1].points[7], { x: 130, y: 150, type: 'off' });
});

test('validate rejects a non-boolean smooth flag', function () {
  var doc = S.defaultDocument();
  doc.glyph.contours[0].points[0].smooth = 'yes';
  assert.throws(function () { IO.validate(doc); }, /smooth must be true or false/);
});

test('parseSVGPath reads back an exported SVG exactly', function () {
  var doc = S.defaultDocument();
  var contours = IO.parseSVGPath(IO.svgPathData(IO.toSVG(doc)), doc.ascender);
  assert.deepStrictEqual(contours, doc.glyph.contours);
});

test('parseSVGPath handles relative, shorthand and quadratic commands', function () {
  // Square with relative lines and H/V, then an S-curve and a T-curve.
  var c = IO.parseSVGPath('m10 10 h80 v80 H10 z M0 0 C0 10 10 20 20 20 S40 30 40 40 Q50 50 60 40 T80 40', 100);
  assert.strictEqual(c.length, 2);
  assert.deepStrictEqual(c[0], { closed: true, points: [
    { x: 10, y: 90, type: 'on' }, { x: 90, y: 90, type: 'on' }, { x: 90, y: 10, type: 'on' },
    { x: 10, y: 10, type: 'on' }] });
  var p = c[1].points;
  assert.strictEqual(c[1].closed, false);
  assert.deepStrictEqual(p[4], { x: 30, y: 80, type: 'off' }, 'S reflects the previous handle');
  assert.deepStrictEqual(p.slice(-2), [{ x: 70, y: 70, type: 'off' }, { x: 80, y: 60, type: 'on' }],
    'T reflects the previous quadratic handle');
  assert.throws(function () { IO.parseSVGPath('M0 0 A5 5 0 0 1 10 10', 0); }, /arcs/);
  assert.throws(function () { IO.parseSVGPath('M0 0 L5', 0); }, /missing number/);
  assert.throws(function () { IO.svgPathData('<svg></svg>'); }, /no <path/);
});

test('a run of nudges is a single undo step', function () {
  var st = new S.Store();
  st.selection = [{ c: 1, p: 3 }];
  for (var i = 0; i < 30; i++) st.nudge(1, 0);
  assert.strictEqual(st.point({ c: 1, p: 3 }).x, 290);
  assert.strictEqual(st.undoStack.length, 1);
  st.selection = [{ c: 1, p: 6 }];
  st.nudge(0, 10);
  assert.strictEqual(st.undoStack.length, 2, 'new selection starts a new step');
  st.undo();
  st.nudge(0, 10);
  assert.strictEqual(st.undoStack.length, 2, 'nudging after undo records a fresh step');
  st.undo(); st.undo();
  assert.deepStrictEqual(st.doc, S.defaultDocument());
  st.selection = [];
  assert.strictEqual(st.nudge(1, 1), false);
});

test('flip mirrors the glyph, keeps winding correct and undoes cleanly', function () {
  var st = new S.Store();
  var box = G.glyphBBox(st.doc.glyph);
  st.flip('x');
  var flipped = G.glyphBBox(st.doc.glyph);
  assert.ok(Math.abs(flipped.minX - box.minX) < 0.01 && Math.abs(flipped.maxX - box.maxX) < 0.01);
  assert.deepStrictEqual(st.doc.glyph.contours[0].points[0], { x: 100, y: 500, type: 'on' });
  assert.strictEqual(st.correctDirections(), 0, 'outer still clockwise, counter still counter-clockwise');
  st.flip('x');
  assert.deepStrictEqual(st.doc, S.defaultDocument(), 'flipping twice is identity');
  st.undo(); st.undo();
  assert.deepStrictEqual(st.doc, S.defaultDocument());
  // Flipping part of a contour only mirrors the selected points (with handles).
  st.selection = [{ c: 1, p: 3 }];
  st.flip('y');
  assert.deepStrictEqual(st.doc.glyph.contours[1].points.slice(2, 5), [
    { x: 320, y: 430, type: 'off' }, { x: 260, y: 430, type: 'on' }, { x: 180, y: 430, type: 'off' }]);
  st.selection = [{ c: 1, p: 6 }];
  st.flip('y');
  var p = st.doc.glyph.contours[1].points;
  assert.deepStrictEqual([p[5].y, p[6].y, p[7].y], [150, 250, 350]);
});

test('copy and paste duplicate whole contours with a growing offset', function () {
  var st = new S.Store();
  st.selection = [{ c: 1, p: 3 }];
  assert.strictEqual(st.copySelection(), 1);
  assert.strictEqual(st.paste(), 1);
  assert.strictEqual(st.paste(), 1);
  var cs = st.doc.glyph.contours;
  assert.strictEqual(cs.length, 4);
  assert.deepStrictEqual(cs[2].points[0], { x: 420, y: 370, type: 'on' });
  assert.deepStrictEqual(cs[3].points[0], { x: 440, y: 350, type: 'on' });
  assert.strictEqual(st.selection.length, cs[3].points.length);
  assert.ok(st.selection.every(function (r) { return r.c === 3; }));
  IO.validate(st.doc);
  st.undo(); st.undo();
  assert.deepStrictEqual(st.doc, S.defaultDocument());
  st.selection = [];
  assert.strictEqual(st.copySelection(), 0, 'empty selection leaves the clipboard alone');
  assert.strictEqual(st.paste(), 1);
});

test('pen drags pull symmetric handles and curve the next segment', function () {
  var doc = S.defaultDocument();
  doc.glyph.contours = [{ closed: false, points: [{ x: 0, y: 0, type: 'on' }] }];
  var st = new S.Store(doc);
  var i = st.appendPoint(0, { x: 300, y: 0 }, null, false);
  assert.strictEqual(i, 1);
  i = st.pullHandle(0, i, { x: 400, y: 100 });          // drag up-right from (300,0)
  var pts = st.doc.glyph.contours[0].points;
  assert.strictEqual(i, 3);
  assert.deepStrictEqual(pts.slice(1, 3), [{ x: 100, y: 0, type: 'off' }, { x: 200, y: -100, type: 'off' }]);
  assert.strictEqual(pts[3].smooth, true);
  i = st.pullHandle(0, i, { x: 350, y: 50 });           // keep dragging: same segment updates
  assert.strictEqual(i, 3);
  assert.deepStrictEqual(pts[2], { x: 250, y: -50, type: 'off' });
  // The next click leaves along the pulled handle.
  i = st.appendPoint(0, { x: 600, y: 200 }, { x: 350, y: 50 }, false);
  assert.deepStrictEqual(pts.slice(4), [
    { x: 350, y: 50, type: 'off' }, { x: 516.67, y: 150, type: 'off' }, { x: 600, y: 200, type: 'on' }]);
  // Closing with a pending handle curves the closing segment too.
  st.appendPoint(0, null, { x: 700, y: 300 }, true);
  var c = st.doc.glyph.contours[0];
  assert.strictEqual(c.closed, true);
  assert.deepStrictEqual(c.points.slice(-2), [{ x: 700, y: 300, type: 'off' }, { x: 233.33, y: 100, type: 'off' }]);
  IO.validate(st.doc);
  var segs = G.contourSegments(c);
  assert.deepStrictEqual(segs.map(function (s) { return s.type; }), ['cubic', 'cubic', 'cubic']);
});

test('deleting the end of an open contour leaves no dangling handles', function () {
  var on = function (x) { return { x: x, y: 0, type: 'on' }; };
  var off = function (x) { return { x: x, y: 50, type: 'off' }; };
  var doc = S.defaultDocument();
  doc.glyph.contours = [{ closed: false, points: [on(0), off(10), off(20), on(30), off(40), off(50), on(60)] }];
  var st = new S.Store(doc);
  st.selection = [{ c: 0, p: 6 }];
  st.deleteSelection();
  assert.deepStrictEqual(st.doc.glyph.contours[0].points.map(function (p) { return p.type; }),
    ['on', 'off', 'off', 'on']);
  st.undo();
  st.selection = [{ c: 0, p: 0 }];
  st.deleteSelection();
  assert.strictEqual(st.doc.glyph.contours[0].points[0].type, 'on');
  assert.strictEqual(st.doc.glyph.contours[0].points.length, 4);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
