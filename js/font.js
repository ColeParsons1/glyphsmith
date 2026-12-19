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

  var GlyphFont = {
    contourToTrueType: contourToTrueType,
    glyphToTrueType: glyphToTrueType,
    trueTypeSegments: trueTypeSegments
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GlyphFont;
  else root.GlyphFont = GlyphFont;
})(typeof window !== 'undefined' ? window : this);
