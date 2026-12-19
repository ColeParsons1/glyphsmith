/*
 * Glyphsmith geometry: cubic Bézier math and glyph-contour helpers.
 *
 * Pure functions on plain {x, y} objects, no DOM access, so the same file is
 * loaded by the browser (as window.Geometry) and by Node tests
 * (require('../js/geometry.js')).
 *
 * Contour model: an array of points {x, y, type: 'on' | 'off'}. Between two
 * consecutive on-curve points there are either zero off-curve points (a
 * straight line), one (a quadratic, promoted to a cubic) or two (a cubic).
 * A closed contour wraps from its last point back to its first.
 */
(function (root) {
  'use strict';

  function pt(x, y) { return { x: x, y: y }; }
  function lerp(a, b, t) { return pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t); }
  function dist(a, b) { return Math.hypot(b.x - a.x, b.y - a.y); }

  /** Point on a cubic Bézier at parameter t (Bernstein form). */
  function cubicPoint(p0, p1, p2, p3, t) {
    var mt = 1 - t;
    var a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    return pt(a * p0.x + b * p1.x + c * p2.x + d * p3.x,
              a * p0.y + b * p1.y + c * p2.y + d * p3.y);
  }

  /** First derivative B'(t) (an unnormalised tangent vector). */
  function cubicDerivative(p0, p1, p2, p3, t) {
    var mt = 1 - t;
    var a = 3 * mt * mt, b = 6 * mt * t, c = 3 * t * t;
    return pt(a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
              a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y));
  }

  /** Unit tangent at t. Falls back to the chord when the derivative vanishes. */
  function cubicTangent(p0, p1, p2, p3, t) {
    var d = cubicDerivative(p0, p1, p2, p3, t);
    var len = Math.hypot(d.x, d.y);
    if (len < 1e-12) {
      // Coincident control points: nudge t or use the chord direction.
      var e = cubicPoint(p0, p1, p2, p3, Math.min(1, t + 1e-4));
      var s = cubicPoint(p0, p1, p2, p3, Math.max(0, t - 1e-4));
      d = pt(e.x - s.x, e.y - s.y);
      len = Math.hypot(d.x, d.y);
      if (len < 1e-12) { d = pt(p3.x - p0.x, p3.y - p0.y); len = Math.hypot(d.x, d.y) || 1; }
    }
    return pt(d.x / len, d.y / len);
  }

  /** De Casteljau split at t: returns [leftCurve, rightCurve], 4 points each. */
  function cubicSplit(p0, p1, p2, p3, t) {
    var a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t);
    var d = lerp(a, b, t), e = lerp(b, c, t);
    var m = lerp(d, e, t);
    return [[p0, a, d, m], [m, e, c, p3]];
  }

  /* Distance from p to the infinite line through a-b (or to a if a == b). */
  function lineDistance(p, a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.hypot(dx, dy);
    if (len < 1e-12) return dist(p, a);
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
  }

  /**
   * Adaptive flattening: recursively split until both control points lie
   * within `tolerance` of the chord. Returns a polyline including both
   * endpoints. The maximum deviation from the true curve is <= tolerance.
   */
  function flattenCubic(p0, p1, p2, p3, tolerance, out, depth) {
    tolerance = tolerance || 0.25;
    if (!out) out = [p0];
    depth = depth || 0;
    if (depth >= 18 ||
        (lineDistance(p1, p0, p3) <= tolerance && lineDistance(p2, p0, p3) <= tolerance &&
         // guard against control points beyond the chord ends (cusps/loops)
         dist(p0, p1) + dist(p1, p2) + dist(p2, p3) - dist(p0, p3) <= tolerance * 4)) {
      out.push(p3);
      return out;
    }
    var halves = cubicSplit(p0, p1, p2, p3, 0.5);
    flattenCubic(halves[0][0], halves[0][1], halves[0][2], halves[0][3], tolerance, out, depth + 1);
    flattenCubic(halves[1][0], halves[1][1], halves[1][2], halves[1][3], tolerance, out, depth + 1);
    return out;
  }

  function polylineLength(points) {
    var s = 0;
    for (var i = 1; i < points.length; i++) s += dist(points[i - 1], points[i]);
    return s;
  }

  /** Arc length of a cubic via adaptive flattening. */
  function cubicLength(p0, p1, p2, p3, tolerance) {
    return polylineLength(flattenCubic(p0, p1, p2, p3, tolerance || 0.01));
  }

  /**
   * Roots in (0, 1) of a*t^2 + b*t + c = 0 (handles the linear case).
   * Uses the cancellation-free form q = -(b + sign(b) sqrt(disc)) / 2,
   * roots q/a and c/q, so near-linear derivatives (tiny a) stay exact.
   */
  function unitQuadraticRoots(a, b, c) {
    var roots = [];
    var scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    if (scale === 0) return roots;
    if (Math.abs(a) <= scale * 1e-15) {
      if (Math.abs(b) > scale * 1e-15) roots.push(-c / b);
    } else {
      var disc = b * b - 4 * a * c;
      if (disc >= 0) {
        var q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(disc));
        roots.push(q / a);
        if (q !== 0) roots.push(c / q);
      }
    }
    return roots.filter(function (t) { return t > 0 && t < 1; });
  }

  /** Exact axis-aligned bounding box {minX, minY, maxX, maxY} of a cubic. */
  function cubicBBox(p0, p1, p2, p3) {
    var ts = [0, 1];
    ['x', 'y'].forEach(function (k) {
      // B'(t)/3 = a t^2 + b t + c
      var a = -p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k];
      var b = 2 * (p0[k] - 2 * p1[k] + p2[k]);
      var c = p1[k] - p0[k];
      ts = ts.concat(unitQuadraticRoots(a, b, c));
    });
    var box = emptyBox();
    ts.forEach(function (t) { growBox(box, cubicPoint(p0, p1, p2, p3, t)); });
    return box;
  }

  function emptyBox() { return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }; }
  function growBox(box, p) {
    if (p.x < box.minX) box.minX = p.x;
    if (p.y < box.minY) box.minY = p.y;
    if (p.x > box.maxX) box.maxX = p.x;
    if (p.y > box.maxY) box.maxY = p.y;
    return box;
  }
  function unionBox(a, b) {
    return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
             maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
  }

  /**
   * Split a contour into drawable segments. Each segment is
   * {type: 'line'|'cubic', pts: [p0, (c1, c2,) p3], from: i, to: j} where
   * `from`/`to` are indices of its on-curve endpoints in contour.points.
   */
  function contourSegments(contour) {
    var pts = contour.points;
    var n = pts.length;
    var segs = [];
    if (n === 0) return segs;
    var start = -1;
    for (var i = 0; i < n; i++) if (pts[i].type !== 'off') { start = i; break; }
    if (start < 0) return segs; // no on-curve points: nothing drawable
    var closed = contour.closed !== false;
    var count = closed ? n : n - start;
    var i0 = start, offs = [];
    for (var k = 1; k <= count; k++) {
      var j = (start + k) % n;
      if (!closed && start + k >= n) break;
      var p = pts[j];
      if (p.type === 'off') { offs.push(p); continue; }
      segs.push(makeSegment(pts[i0], offs, p, i0, j));
      i0 = j;
      offs = [];
    }
    return segs;
  }

  function makeSegment(a, offs, b, from, to) {
    if (offs.length === 0) return { type: 'line', pts: [a, b], from: from, to: to };
    if (offs.length === 1) {
      // Quadratic -> cubic: c1 = a + 2/3 (q - a), c2 = b + 2/3 (q - b)
      var q = offs[0];
      return { type: 'cubic', from: from, to: to,
               pts: [a, lerp(a, q, 2 / 3), lerp(b, q, 2 / 3), b] };
    }
    // Two or more: use the first and last as cubic handles.
    return { type: 'cubic', pts: [a, offs[0], offs[offs.length - 1], b], from: from, to: to };
  }

  function segmentPoint(seg, t) {
    var p = seg.pts;
    return seg.type === 'line' ? lerp(p[0], p[1], t) : cubicPoint(p[0], p[1], p[2], p[3], t);
  }

  function segmentLength(seg, tolerance) {
    var p = seg.pts;
    return seg.type === 'line' ? dist(p[0], p[1]) : cubicLength(p[0], p[1], p[2], p[3], tolerance);
  }

  function segmentBBox(seg) {
    var p = seg.pts;
    if (seg.type === 'line') return growBox(growBox(emptyBox(), p[0]), p[1]);
    return cubicBBox(p[0], p[1], p[2], p[3]);
  }

  /** Flatten a whole contour to a polyline (closed contours repeat the start). */
  function flattenContour(contour, tolerance) {
    var out = [];
    contourSegments(contour).forEach(function (seg, idx) {
      var p = seg.pts;
      var poly = seg.type === 'line' ? [p[0], p[1]] : flattenCubic(p[0], p[1], p[2], p[3], tolerance);
      out = out.concat(idx === 0 ? poly : poly.slice(1));
    });
    return out;
  }

  function contourLength(contour, tolerance) {
    return contourSegments(contour).reduce(function (s, seg) {
      return s + segmentLength(seg, tolerance);
    }, 0);
  }

  function contourBBox(contour) {
    return contourSegments(contour).reduce(function (box, seg) {
      return unionBox(box, segmentBBox(seg));
    }, emptyBox());
  }

  function glyphBBox(glyph) {
    return glyph.contours.reduce(function (box, c) { return unionBox(box, contourBBox(c)); }, emptyBox());
  }

  /** Signed area of a flattened contour (positive = counter-clockwise, y up). */
  function signedArea(contour, tolerance) {
    var poly = flattenContour(contour, tolerance || 0.5);
    var a = 0;
    for (var i = 0; i < poly.length - 1; i++) a += poly[i].x * poly[i + 1].y - poly[i + 1].x * poly[i].y;
    return a / 2;
  }

  /** Even-odd point-in-polygon test against a closed polyline. */
  function pointInPolygon(q, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a.y > q.y) !== (b.y > q.y) &&
          q.x < (b.x - a.x) * (q.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  /**
   * Nesting depth of each closed contour: how many other closed contours
   * contain it (tested with a point on its outline). Open contours get -1.
   */
  function contourDepths(glyph, tolerance) {
    var cs = glyph.contours;
    var polys = cs.map(function (c) {
      return c.closed === false ? null : flattenContour(c, tolerance || 0.5);
    });
    return cs.map(function (c, i) {
      if (!polys[i] || polys[i].length < 3) return -1;
      // Midpoint of the first polyline edge: on the outline, away from corners.
      var q = lerp(polys[i][0], polys[i][1], 0.5);
      var depth = 0;
      polys.forEach(function (other, j) {
        if (j !== i && other && other.length >= 3 && pointInPolygon(q, other)) depth++;
      });
      return depth;
    });
  }

  /**
   * Parameter t at which the arc length from the segment start equals s,
   * found by bisection on the flattened length.
   */
  function tAtLength(seg, s, tolerance) {
    var total = segmentLength(seg, tolerance);
    if (s <= 0) return 0;
    if (s >= total) return 1;
    if (seg.type === 'line') return s / total;
    var lo = 0, hi = 1, p = seg.pts;
    for (var it = 0; it < 40; it++) {
      var mid = (lo + hi) / 2;
      var left = cubicSplit(p[0], p[1], p[2], p[3], mid)[0];
      var len = cubicLength(left[0], left[1], left[2], left[3], tolerance);
      if (len < s) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /**
   * Nearest point on a segment to q: coarse sampling followed by golden-
   * section refinement. Returns {t, point, distance}.
   */
  function nearestOnSegment(seg, q, samples) {
    samples = samples || 48;
    var best = 0, bestD = Infinity;
    for (var i = 0; i <= samples; i++) {
      var d = dist(segmentPoint(seg, i / samples), q);
      if (d < bestD) { bestD = d; best = i / samples; }
    }
    var lo = Math.max(0, best - 1 / samples), hi = Math.min(1, best + 1 / samples);
    var g = (Math.sqrt(5) - 1) / 2;
    for (var k = 0; k < 40; k++) {
      var a = hi - g * (hi - lo), b = lo + g * (hi - lo);
      if (dist(segmentPoint(seg, a), q) < dist(segmentPoint(seg, b), q)) hi = b; else lo = a;
    }
    var t = (lo + hi) / 2;
    var p = segmentPoint(seg, t);
    return { t: t, point: p, distance: dist(p, q) };
  }

  /** Point on a quadratic Bézier at t. */
  function quadPoint(p0, q, p1, t) {
    var mt = 1 - t;
    return pt(mt * mt * p0.x + 2 * mt * t * q.x + t * t * p1.x,
              mt * mt * p0.y + 2 * mt * t * q.y + t * t * p1.y);
  }

  /* Third difference |p3 - 3p2 + 3p1 - p0|: drives the quadratic error. */
  function thirdDifference(p0, p1, p2, p3) {
    return Math.hypot(p3.x - 3 * p2.x + 3 * p1.x - p0.x, p3.y - 3 * p2.y + 3 * p1.y - p0.y);
  }

  /**
   * Approximate a cubic with quadratics, each within `tolerance` of the
   * cubic. For a single piece the midpoint quadratic with control
   * (3(p1 + p2) - (p0 + p3)) / 4 deviates by at most
   * sqrt(3)/36 * |p3 - 3p2 + 3p1 - p0| (compared at equal t), and cutting
   * the cubic into n equal-t pieces divides that third difference by n^3,
   * so n = ceil(cbrt(bound / tolerance)) pieces is guaranteed to fit.
   * Returns [{p0, q, p1, bound}], contiguous from p0 to p3.
   */
  function cubicToQuadratics(p0, p1, p2, p3, tolerance) {
    tolerance = tolerance || 1;
    var whole = Math.sqrt(3) / 36 * thirdDifference(p0, p1, p2, p3);
    var n = Math.max(1, Math.ceil(Math.cbrt(whole / tolerance) - 1e-9));
    var out = [], rest = [p0, p1, p2, p3];
    for (var i = 0; i < n; i++) {
      var piece;
      if (i === n - 1) piece = rest;
      else {
        var halves = cubicSplit(rest[0], rest[1], rest[2], rest[3], 1 / (n - i));
        piece = halves[0];
        rest = halves[1];
      }
      var q = pt((3 * (piece[1].x + piece[2].x) - piece[0].x - piece[3].x) / 4,
                 (3 * (piece[1].y + piece[2].y) - piece[0].y - piece[3].y) / 4);
      out.push({ p0: piece[0], q: q, p1: piece[3],
                 bound: Math.sqrt(3) / 36 * thirdDifference(piece[0], piece[1], piece[2], piece[3]) });
    }
    return out;
  }

  /** SVG path data for a glyph (font units, y flipped so it draws upright). */
  function glyphToPathData(glyph, ascender) {
    var flip = function (p) { return round2(p.x) + ' ' + round2(ascender - p.y); };
    var d = [];
    glyph.contours.forEach(function (c) {
      var segs = contourSegments(c);
      if (!segs.length) return;
      d.push('M' + flip(segs[0].pts[0]));
      segs.forEach(function (s) {
        if (s.type === 'line') d.push('L' + flip(s.pts[1]));
        else d.push('C' + flip(s.pts[1]) + ' ' + flip(s.pts[2]) + ' ' + flip(s.pts[3]));
      });
      if (c.closed !== false) d.push('Z');
    });
    return d.join(' ');
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  var Geometry = {
    pt: pt, lerp: lerp, dist: dist,
    cubicPoint: cubicPoint, cubicDerivative: cubicDerivative, cubicTangent: cubicTangent,
    cubicSplit: cubicSplit, flattenCubic: flattenCubic, cubicLength: cubicLength,
    cubicBBox: cubicBBox, polylineLength: polylineLength, lineDistance: lineDistance,
    emptyBox: emptyBox, growBox: growBox, unionBox: unionBox,
    contourSegments: contourSegments, segmentPoint: segmentPoint,
    segmentLength: segmentLength, segmentBBox: segmentBBox,
    flattenContour: flattenContour, contourLength: contourLength,
    contourBBox: contourBBox, glyphBBox: glyphBBox, signedArea: signedArea,
    pointInPolygon: pointInPolygon, contourDepths: contourDepths,
    quadPoint: quadPoint, cubicToQuadratics: cubicToQuadratics,
    tAtLength: tAtLength, nearestOnSegment: nearestOnSegment,
    glyphToPathData: glyphToPathData
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Geometry;
  else root.Geometry = Geometry;
})(typeof window !== 'undefined' ? window : this);
