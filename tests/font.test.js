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

/* ---------- a small independent sfnt reader for round-trip checks ---------- */
function readFont(bytes) {
  var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  var n = v.getUint16(4), tables = {};
  for (var i = 0; i < n; i++) {
    var o = 12 + i * 16;
    var tag = String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    tables[tag] = { sum: v.getUint32(o + 4), off: v.getUint32(o + 8), len: v.getUint32(o + 12) };
  }
  return { v: v, bytes: bytes, tables: tables, numTables: n };
}
function decodeGlyph(font, gid) {
  var v = font.v, loca = font.tables.loca.off, glyf = font.tables.glyf.off;
  var start = v.getUint32(loca + gid * 4), end = v.getUint32(loca + gid * 4 + 4);
  if (start === end) return [];
  var o = glyf + start, nc = v.getInt16(o), ends = [];
  for (var i = 0; i < nc; i++) ends.push(v.getUint16(o + 10 + i * 2));
  var np = ends[nc - 1] + 1;
  o += 10 + nc * 2;
  o += 2 + v.getUint16(o);
  var flags = [];
  while (flags.length < np) {
    var f = v.getUint8(o++); flags.push(f);
    if (f & 8) { var r = v.getUint8(o++); while (r--) flags.push(f); }
  }
  function coords(shortBit, sameBit) {
    var out = [], c = 0;
    flags.forEach(function (f) {
      if (f & shortBit) { var d = v.getUint8(o++); c += (f & sameBit) ? d : -d; }
      else if (!(f & sameBit)) { c += v.getInt16(o); o += 2; }
      out.push(c);
    });
    return out;
  }
  var xs = coords(2, 16), ys = coords(4, 32), contours = [], k = 0;
  ends.forEach(function (e) {
    var pts = [];
    for (; k <= e; k++) pts.push({ x: xs[k], y: ys[k], on: !!(flags[k] & 1) });
    contours.push(pts);
  });
  return contours;
}
function cmapLookup(font, cp) {
  var v = font.v, base = font.tables.cmap.off, n = v.getUint16(base + 2);
  for (var i = 0; i < n; i++) {
    var plat = v.getUint16(base + 4 + i * 8), enc = v.getUint16(base + 6 + i * 8);
    var o = base + v.getUint32(base + 8 + i * 8);
    if (plat === 3 && enc === 10 && v.getUint16(o) === 12) {
      var groups = v.getUint32(o + 12);
      for (var g = 0; g < groups; g++) {
        var s = v.getUint32(o + 16 + g * 12), e = v.getUint32(o + 20 + g * 12);
        if (cp >= s && cp <= e) return v.getUint32(o + 24 + g * 12) + cp - s;
      }
      return 0;
    }
  }
  return -1;
}
function cmap4Lookup(font, cp) {
  var v = font.v, base = font.tables.cmap.off, o = base + v.getUint32(base + 8);
  assert.strictEqual(v.getUint16(o), 4);
  var segX2 = v.getUint16(o + 6), segs = segX2 / 2;
  for (var i = 0; i < segs; i++) {
    var end = v.getUint16(o + 14 + i * 2), start = v.getUint16(o + 16 + segX2 + i * 2);
    var delta = v.getUint16(o + 16 + 2 * segX2 + i * 2);
    if (cp >= start && cp <= end) return (cp + delta) % 65536;
  }
  return 0;
}

test('buildTrueType writes a well-formed sfnt with valid checksums', function () {
  var doc = S.defaultDocument();
  var bytes = F.buildTrueType(doc).bytes;
  var font = readFont(bytes);
  assert.strictEqual(font.v.getUint32(0), 0x00010000);
  assert.deepStrictEqual(Object.keys(font.tables).sort(),
    ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);
  Object.keys(font.tables).forEach(function (t) {
    var tb = font.tables[t];
    assert.strictEqual(tb.off % 4, 0, t + ' aligned');
    var data = Array.prototype.slice.call(bytes, tb.off, tb.off + tb.len);
    if (t === 'head') { data[8] = data[9] = data[10] = data[11] = 0; }
    assert.strictEqual(F.checksum(data), tb.sum, t + ' checksum');
  });
  assert.strictEqual(F.checksum(Array.prototype.slice.call(bytes)), 0xB1B0AFBA, 'whole-font checksum');
  var head = font.tables.head.off;
  assert.strictEqual(font.v.getUint32(head + 12), 0x5F0F3CF5);
  assert.strictEqual(font.v.getUint16(head + 18), 1000);
  assert.strictEqual(font.v.getUint16(font.tables.maxp.off + 4), 3, 'numGlyphs');
});

test('glyf, hmtx and cmap round-trip the glyph', function () {
  var doc = S.defaultDocument();
  var font = readFont(F.buildTrueType(doc).bytes);
  var expect = F.glyphToTrueType(doc.glyph, 1).contours;
  assert.deepStrictEqual(decodeGlyph(font, 2), expect);
  assert.deepStrictEqual(decodeGlyph(font, 1), [], 'space is empty');
  assert.strictEqual(decodeGlyph(font, 0).length, 1, '.notdef box');
  assert.strictEqual(font.v.getUint16(font.tables.hmtx.off + 8), 560, 'advance of "a"');
  assert.strictEqual(cmap4Lookup(font, 97), 2);
  assert.strictEqual(cmap4Lookup(font, 32), 1);
  assert.strictEqual(cmap4Lookup(font, 98), 0);
  assert.strictEqual(cmapLookup(font, 97), 2);
});

test('astral characters map through the format 12 cmap', function () {
  var doc = S.defaultDocument();
  doc.glyph.unicode = '\ud835\udc1a';
  var font = readFont(F.buildTrueType(doc).bytes);
  assert.strictEqual(cmapLookup(font, 0x1D41A), 2);
  assert.strictEqual(cmap4Lookup(font, 0xD41A), 0, 'not in the BMP table');
});

test('font bytes are deterministic and coordinates beyond 255 use words', function () {
  var doc = S.defaultDocument();
  var a = F.buildTrueType(doc).bytes, b = F.buildTrueType(S.defaultDocument()).bytes;
  assert.deepStrictEqual(Array.from(a), Array.from(b));
  doc.glyph.contours = [{ closed: true, points: [
    { x: 0, y: 0, type: 'on' }, { x: 900, y: -200, type: 'on' }, { x: 300, y: 700, type: 'on' }] }];
  var font = readFont(F.buildTrueType(doc).bytes);
  assert.deepStrictEqual(decodeGlyph(font, 2), [[
    { x: 0, y: 0, on: true }, { x: 900, y: -200, on: true }, { x: 300, y: 700, on: true }]]);
});

test('samples/a.ttf matches a fresh build of the default document', function () {
  var path = require('path'), fs = require('fs');
  var sample = fs.readFileSync(path.join(__dirname, '..', 'samples', 'a.ttf'));
  assert.deepStrictEqual(Array.from(sample), Array.from(F.buildTrueType(S.defaultDocument()).bytes));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
