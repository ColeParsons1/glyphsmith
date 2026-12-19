/*
 * Glyphsmith font export: turns the glyph outline into TrueType quadratic
 * contours and assembles a minimal installable .ttf.
 *
 * DOM-free (Node: require('../js/font.js'); browser: window.GlyphFont).
 */
(function (root) {
  'use strict';

  var G = (typeof module !== 'undefined' && module.exports)
    ? require('./geometry.js') : root.Geometry;

  /**
   * Convert one contour to TrueType points [{x, y, on}] with integer
   * coordinates. Lines keep their on-curve points, single-handle segments
   * stay quadratic, and cubics are split by cubicToQuadratics. An on-curve
   * point that sits exactly midway between two off-curve points is dropped
   * (TrueType implies it). Open contours are closed, as TrueType requires.
   * Returns {points, quads, maxBound}.
   */
  function contourToTrueType(contour, tolerance) {
    var segs = G.contourSegments(contour);
    var raw = [], quads = 0, maxBound = 0;
    if (!segs.length) return { points: [], quads: 0, maxBound: 0 };
    var pts = contour.points;
    segs.forEach(function (seg) {
      var a = seg.pts[0];
      raw.push({ x: a.x, y: a.y, on: true });
      if (seg.type === 'line') return;
      // How many handles did the source segment have?
      var offs = [], i = seg.from, n = pts.length;
      while (true) {
        i = (i + 1) % n;
        if (i === seg.to || pts[i].type === 'on') break;
        offs.push(pts[i]);
      }
      if (offs.length === 1) {
        raw.push({ x: offs[0].x, y: offs[0].y, on: false });
        quads++;
        return;
      }
      var p = seg.pts;
      G.cubicToQuadratics(p[0], p[1], p[2], p[3], tolerance).forEach(function (q, k) {
        if (k > 0) raw.push({ x: q.p0.x, y: q.p0.y, on: true });
        raw.push({ x: q.q.x, y: q.q.y, on: false });
        quads++;
        if (q.bound > maxBound) maxBound = q.bound;
      });
    });
    var last = segs[segs.length - 1];
    if (contour.closed === false) {
      var end = last.pts[last.pts.length - 1];
      raw.push({ x: end.x, y: end.y, on: true });
    }
    var rounded = raw.map(function (p) { return { x: Math.round(p.x), y: Math.round(p.y), on: p.on }; });
    // Drop on-curve points implied by their off-curve neighbours.
    var m = rounded.length, out = [];
    for (var j = 0; j < m; j++) {
      var cur = rounded[j], prev = rounded[(j - 1 + m) % m], next = rounded[(j + 1) % m];
      if (j > 0 && cur.on && !prev.on && !next.on &&
          prev.x + next.x === 2 * cur.x && prev.y + next.y === 2 * cur.y) continue;
      out.push(cur);
    }
    // Drop exact duplicates of the previous point (zero-length lines).
    out = out.filter(function (p, k) {
      var q = out[(k - 1 + out.length) % out.length];
      return out.length === 1 || k === 0 || !(p.on && q.on && p.x === q.x && p.y === q.y);
    });
    return { points: out, quads: quads, maxBound: maxBound };
  }

  /**
   * Whole glyph: {contours: [[{x, y, on}]], quads, maxBound}, where
   * maxBound is the worst proven curve error before integer rounding
   * (rounding adds at most sqrt(2)/2 units per point).
   */
  function glyphToTrueType(glyph, tolerance) {
    tolerance = tolerance || 1;
    var res = { contours: [], quads: 0, maxBound: 0 };
    glyph.contours.forEach(function (c) {
      var t = contourToTrueType(c, tolerance);
      if (t.points.length < 2) return;
      res.contours.push(t.points);
      res.quads += t.quads;
      res.maxBound = Math.max(res.maxBound, t.maxBound);
    });
    return res;
  }

  /** Expand TrueType points back into quadratic segments [{p0, q|null, p1}]. */
  function trueTypeSegments(points) {
    var n = points.length, segs = [];
    if (n < 2) return segs;
    var start = 0;
    while (start < n && !points[start].on) start++;
    var list = start < n ? points.slice(start).concat(points.slice(0, start))
                         : [mid(points[n - 1], points[0])].concat(points);
    list = list.concat([list[0]]);
    var cur = list[0], ctrl = null;
    for (var i = 1; i < list.length; i++) {
      var p = list[i];
      if (p.on) { segs.push({ p0: cur, q: ctrl, p1: p }); cur = p; ctrl = null; }
      else if (ctrl) { var m = mid(ctrl, p); segs.push({ p0: cur, q: ctrl, p1: m }); cur = m; ctrl = p; }
      else ctrl = p;
    }
    return segs;
  }

  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true }; }

  /* ---------- binary sfnt assembly ---------- */

  function Writer() { this.b = []; }
  Writer.prototype.u8 = function (v) { this.b.push(v & 255); return this; };
  Writer.prototype.u16 = function (v) { this.b.push((v >> 8) & 255, v & 255); return this; };
  Writer.prototype.i16 = function (v) { return this.u16(v < 0 ? v + 65536 : v); };
  Writer.prototype.u32 = function (v) {
    v = v >>> 0;
    this.b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
    return this;
  };
  Writer.prototype.tag = function (t) { for (var i = 0; i < 4; i++) this.u8(t.charCodeAt(i)); return this; };
  Writer.prototype.bytes = function (arr) { for (var i = 0; i < arr.length; i++) this.b.push(arr[i]); return this; };
  Writer.prototype.pad4 = function () { while (this.b.length % 4) this.b.push(0); return this; };

  function checksum(bytes) {
    var sum = 0;
    for (var i = 0; i < bytes.length; i += 4) {
      sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] || 0) << 16) |
                     ((bytes[i + 2] || 0) << 8) | (bytes[i + 3] || 0)) >>> 0)) >>> 0;
    }
    return sum;
  }

  function utf16be(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i) >> 8, str.charCodeAt(i) & 255);
    return out;
  }

  function bboxOf(contours) {
    var b = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 }, first = true;
    contours.forEach(function (pts) {
      pts.forEach(function (p) {
        if (first) { b = { xMin: p.x, yMin: p.y, xMax: p.x, yMax: p.y }; first = false; return; }
        b.xMin = Math.min(b.xMin, p.x); b.yMin = Math.min(b.yMin, p.y);
        b.xMax = Math.max(b.xMax, p.x); b.yMax = Math.max(b.yMax, p.y);
      });
    });
    return b;
  }

  /** Encode a simple glyph (no instructions); empty glyphs encode to []. */
  function encodeGlyf(contours) {
    if (!contours.length) return [];
    var w = new Writer(), bb = bboxOf(contours);
    w.i16(contours.length).i16(bb.xMin).i16(bb.yMin).i16(bb.xMax).i16(bb.yMax);
    var end = -1;
    contours.forEach(function (pts) { end += pts.length; w.u16(end); });
    w.u16(0);                                   // no hinting instructions
    var flags = [], xs = new Writer(), ys = new Writer(), px = 0, py = 0;
    contours.forEach(function (pts) {
      pts.forEach(function (p) {
        var f = p.on ? 1 : 0, dx = p.x - px, dy = p.y - py;
        if (dx === 0) f |= 0x10;
        else if (Math.abs(dx) <= 255) { f |= 0x02 | (dx > 0 ? 0x10 : 0); xs.u8(Math.abs(dx)); }
        else xs.i16(dx);
        if (dy === 0) f |= 0x20;
        else if (Math.abs(dy) <= 255) { f |= 0x04 | (dy > 0 ? 0x20 : 0); ys.u8(Math.abs(dy)); }
        else ys.i16(dy);
        flags.push(f);
        px = p.x; py = p.y;
      });
    });
    return w.bytes(flags).bytes(xs.b).bytes(ys.b).pad4().b;
  }

  function cmapTable(map) {          // map: [[codepoint, glyphId]] sorted
    var bmp = map.filter(function (m) { return m[0] <= 0xFFFF; }).concat([[0xFFFF, 0]]);
    var segX2 = bmp.length * 2;
    var es = Math.floor(Math.log2(bmp.length)), sr = 2 * Math.pow(2, es);
    var f4 = new Writer();
    f4.u16(4).u16(16 + bmp.length * 8).u16(0).u16(segX2).u16(sr).u16(es).u16(segX2 - sr);
    bmp.forEach(function (m) { f4.u16(m[0]); });
    f4.u16(0);
    bmp.forEach(function (m) { f4.u16(m[0]); });
    bmp.forEach(function (m) { f4.u16(m[0] === 0xFFFF ? 1 : (m[1] - m[0] + 65536) % 65536); });
    bmp.forEach(function () { f4.u16(0); });
    var f12 = new Writer();
    f12.u16(12).u16(0).u32(16 + map.length * 12).u32(0).u32(map.length);
    map.forEach(function (m) { f12.u32(m[0]).u32(m[0]).u32(m[1]); });
    var w = new Writer();
    w.u16(0).u16(2);
    w.u16(3).u16(1).u32(4 + 16);
    w.u16(3).u16(10).u32(4 + 16 + f4.b.length);
    return w.bytes(f4.b).bytes(f12.b).b;
  }

  function nameTable(names) {
    var ids = Object.keys(names).map(Number).sort(function (a, b) { return a - b; });
    var w = new Writer(), strings = [];
    w.u16(0).u16(ids.length).u16(6 + ids.length * 12);
    ids.forEach(function (id) {
      var data = utf16be(names[id]);
      w.u16(3).u16(1).u16(0x409).u16(id).u16(data.length).u16(strings.length);
      strings = strings.concat(data);
    });
    return w.bytes(strings).b;
  }

  /**
   * Build a TrueType font holding .notdef, space and the document's glyph.
   * Deterministic (fixed timestamps), so the same document always gives the
   * same bytes. Returns {bytes: Uint8Array, report: {quads, maxBound, points}}.
   */
  function buildTrueType(doc, opts) {
    opts = opts || {};
    var upm = doc.unitsPerEm, glyph = doc.glyph;
    var family = opts.family || 'Glyphsmith';
    var psName = (family + '-Regular').replace(/[^A-Za-z0-9-]/g, '');
    var tt = glyphToTrueType(glyph, opts.tolerance || 1);
    var em = upm / 1000;
    var notdef = [[{ x: 50, y: 0, on: true }, { x: 50, y: Math.round(700 * em), on: true },
                   { x: Math.round(450 * em), y: Math.round(700 * em), on: true },
                   { x: Math.round(450 * em), y: 0, on: true }]];
    var code = glyph.unicode ? glyph.unicode.codePointAt(0) : null;
    var glyphs = [
      { contours: notdef, adv: Math.round(500 * em) },
      { contours: [], adv: Math.round(260 * em) },
      { contours: code === 32 ? [] : tt.contours, adv: Math.round(glyph.advanceWidth) }
    ];
    var map = [[32, 1]];
    if (code !== null && code !== 32) map.push([code, 2]);
    map.sort(function (a, b) { return a[0] - b[0]; });

    var glyf = new Writer(), loca = new Writer();
    glyphs.forEach(function (g) {
      loca.u32(glyf.b.length);
      g.data = encodeGlyf(g.contours);
      g.bbox = bboxOf(g.contours);
      glyf.bytes(g.data);
    });
    loca.u32(glyf.b.length);

    var inked = glyphs.filter(function (g) { return g.contours.length; });
    var fb = bboxOf(inked.map(function (g) {
      return [{ x: g.bbox.xMin, y: g.bbox.yMin }, { x: g.bbox.xMax, y: g.bbox.yMax }];
    }));
    var maxAdv = Math.max.apply(null, glyphs.map(function (g) { return g.adv; }));
    var minRSB = Math.min.apply(null, inked.map(function (g) { return g.adv - g.bbox.xMax; }));
    var maxPts = 0, maxCont = 0;
    glyphs.forEach(function (g) {
      maxCont = Math.max(maxCont, g.contours.length);
      maxPts = Math.max(maxPts, g.contours.reduce(function (s, c) { return s + c.length; }, 0));
    });
    var stamp = [0, 0xE1F0BD00];   // 2024-01-01 in seconds since 1904, fixed for determinism

    var head = new Writer();
    head.u32(0x00010000).u32(0x00010000).u32(0).u32(0x5F0F3CF5).u16(0x000B).u16(upm)
      .u32(stamp[0]).u32(stamp[1]).u32(stamp[0]).u32(stamp[1])
      .i16(fb.xMin).i16(fb.yMin).i16(fb.xMax).i16(fb.yMax)
      .u16(0).u16(8).i16(2).i16(1).i16(0);

    var hhea = new Writer();
    hhea.u32(0x00010000).i16(doc.ascender).i16(doc.descender).i16(0).u16(maxAdv)
      .i16(fb.xMin).i16(minRSB).i16(fb.xMax).i16(1).i16(0).i16(0)
      .i16(0).i16(0).i16(0).i16(0).i16(0).u16(glyphs.length);

    var maxp = new Writer();
    maxp.u32(0x00010000).u16(glyphs.length).u16(maxPts).u16(maxCont)
      .u16(0).u16(0).u16(2).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0);

    var hmtx = new Writer();
    glyphs.forEach(function (g) { hmtx.u16(g.adv).i16(g.contours.length ? g.bbox.xMin : 0); });

    var avg = Math.round(glyphs.reduce(function (s, g) { return s + g.adv; }, 0) / glyphs.length);
    var os2 = new Writer();
    os2.u16(4).i16(avg).u16(400).u16(5).u16(0)
      .i16(Math.round(650 * em)).i16(Math.round(600 * em)).i16(0).i16(Math.round(75 * em))
      .i16(Math.round(650 * em)).i16(Math.round(600 * em)).i16(0).i16(Math.round(350 * em))
      .i16(Math.round(50 * em)).i16(Math.round(300 * em)).i16(0)
      .bytes([2, 0, 5, 0, 0, 0, 0, 0, 0, 0])
      .u32(1).u32(0).u32(0).u32(0).tag('GSMT').u16(0x40)
      .u16(Math.min(map[0][0], 0xFFFF)).u16(Math.min(map[map.length - 1][0], 0xFFFF))
      .i16(doc.ascender).i16(doc.descender).i16(0)
      .u16(Math.max(0, fb.yMax, doc.ascender)).u16(Math.max(0, -fb.yMin, -doc.descender))
      .u32(1).u32(0).i16(doc.xHeight).i16(doc.capHeight || 0).u16(0).u16(32).u16(1);

    var post = new Writer();
    post.u32(0x00030000).u32(0).i16(Math.round(-100 * em)).i16(Math.round(50 * em))
      .u32(0).u32(0).u32(0).u32(0).u32(0);

    var tables = {
      'OS/2': os2.b, cmap: cmapTable(map), glyf: glyf.b, head: head.b, hhea: hhea.b,
      hmtx: hmtx.b, loca: loca.b, maxp: maxp.b,
      name: nameTable({ 1: family, 2: 'Regular', 3: psName + ' ' + glyph.name, 4: family + ' Regular',
                        5: 'Version 1.000', 6: psName }),
      post: post.b
    };
    var tags = Object.keys(tables).sort();
    var n = tags.length, es = Math.floor(Math.log2(n)), sr = Math.pow(2, es) * 16;
    var out = new Writer();
    out.u32(0x00010000).u16(n).u16(sr).u16(es).u16(n * 16 - sr);
    var offset = 12 + n * 16, headOffset = 0;
    tags.forEach(function (t) {
      var data = tables[t];
      out.tag(t).u32(checksum(data)).u32(offset).u32(data.length);
      if (t === 'head') headOffset = offset;
      offset += Math.ceil(data.length / 4) * 4;
    });
    tags.forEach(function (t) { out.bytes(tables[t]).pad4(); });
    var adj = (0xB1B0AFBA - checksum(out.b)) >>> 0;
    var bytes = new Uint8Array(out.b);
    bytes[headOffset + 8] = adj >>> 24; bytes[headOffset + 9] = (adj >>> 16) & 255;
    bytes[headOffset + 10] = (adj >>> 8) & 255; bytes[headOffset + 11] = adj & 255;
    return { bytes: bytes, report: { quads: tt.quads, maxBound: tt.maxBound, points: maxPts } };
  }

  var GlyphFont = {
    buildTrueType: buildTrueType,
    encodeGlyf: encodeGlyf,
    checksum: checksum,
    contourToTrueType: contourToTrueType,
    glyphToTrueType: glyphToTrueType,
    trueTypeSegments: trueTypeSegments
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GlyphFont;
  else root.GlyphFont = GlyphFont;
})(typeof window !== 'undefined' ? window : this);
