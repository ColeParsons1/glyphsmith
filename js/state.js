/*
 * Glyphsmith state: the glyph document, selection, view transform and an
 * undo/redo history of document snapshots.
 *
 * DOM-free like geometry.js, so it works in Node (require) and the browser
 * (window.GlyphState).
 */
(function (root) {
  'use strict';

  var HISTORY_LIMIT = 200;
  var G = (typeof module !== 'undefined' && module.exports)
    ? require('./geometry.js') : root.Geometry;

  function on(x, y) { return { x: x, y: y, type: 'on' }; }
  function off(x, y) { return { x: x, y: y, type: 'off' }; }

  /**
   * The bundled glyph: a stylised single-storey "a" in 1000-unit em space.
   * The outer contour (bowl + stem with a flared foot) runs clockwise and
   * the counter runs counter-clockwise, so non-zero filling punches the hole.
   */
  function defaultGlyph() {
    return {
      name: 'a',
      unicode: 'a',
      advanceWidth: 560,
      contours: [
        {
          closed: true,
          points: [
            on(470, 500),
            on(470, 90),
            off(470, 40), off(490, 20),
            on(530, 20),
            on(530, -10),
            on(450, -10),
            off(420, -10), off(400, 20),
            on(400, 60),
            off(360, 10), off(310, -10),
            on(240, -10),
            off(120, -10), off(40, 100),
            on(40, 250),
            off(40, 400), off(120, 510),
            on(240, 510),
            off(310, 510), off(360, 490),
            on(400, 440),
            on(400, 500)
          ]
        },
        {
          closed: true,
          points: [
            on(400, 390),
            off(370, 420), off(320, 430),
            on(260, 430),
            off(180, 430), off(130, 350),
            on(130, 250),
            off(130, 150), off(180, 70),
            on(260, 70),
            off(320, 70), off(370, 80),
            on(400, 110)
          ]
        }
      ]
    };
  }

  function defaultDocument() {
    return {
      format: 'glyphsmith',
      version: 1,
      unitsPerEm: 1000,
      ascender: 750,
      descender: -250,
      xHeight: 500,
      capHeight: 700,
      glyph: defaultGlyph()
    };
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  /** Editor state with snapshot-based undo/redo. */
  function Store(doc) {
    this.doc = doc ? clone(doc) : defaultDocument();
    this.undoStack = [];
    this.redoStack = [];
    this.selection = [];          // [{c: contourIndex, p: pointIndex}]
    this.view = { scale: 0.6, ox: 0, oy: 0 };  // screen = (ox + x*s, oy - y*s)
    this.tool = 'select';
    this.listeners = [];
  }

  Store.prototype.subscribe = function (fn) { this.listeners.push(fn); };
  Store.prototype.emit = function (reason) {
    for (var i = 0; i < this.listeners.length; i++) this.listeners[i](reason || 'change', this);
  };

  /** Record the current document before a mutation (call once per action). */
  Store.prototype.checkpoint = function () {
    this.nudgeKey = null;
    this.undoStack.push(JSON.stringify(this.doc));
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  };

  /** Drop the most recent checkpoint if the action turned out to be a no-op. */
  Store.prototype.discardCheckpointIfUnchanged = function () {
    var top = this.undoStack[this.undoStack.length - 1];
    if (top !== undefined && top === JSON.stringify(this.doc)) this.undoStack.pop();
  };

  Store.prototype.canUndo = function () { return this.undoStack.length > 0; };
  Store.prototype.canRedo = function () { return this.redoStack.length > 0; };

  Store.prototype.undo = function () {
    if (!this.canUndo()) return false;
    this.nudgeKey = null;
    this.redoStack.push(JSON.stringify(this.doc));
    this.doc = JSON.parse(this.undoStack.pop());
    this.selection = this.validSelection();
    this.emit('undo');
    return true;
  };

  Store.prototype.redo = function () {
    if (!this.canRedo()) return false;
    this.nudgeKey = null;
    this.undoStack.push(JSON.stringify(this.doc));
    this.doc = JSON.parse(this.redoStack.pop());
    this.selection = this.validSelection();
    this.emit('redo');
    return true;
  };

  Store.prototype.replaceDocument = function (doc) {
    this.checkpoint();
    this.doc = clone(doc);
    this.selection = [];
    this.emit('load');
  };

  Store.prototype.validSelection = function () {
    var cs = this.doc.glyph.contours;
    return this.selection.filter(function (s) {
      return cs[s.c] && cs[s.c].points[s.p];
    });
  };

  Store.prototype.point = function (ref) {
    return this.doc.glyph.contours[ref.c].points[ref.p];
  };

  Store.prototype.isSelected = function (c, p) {
    return this.selection.some(function (s) { return s.c === c && s.p === p; });
  };

  Store.prototype.select = function (refs, additive) {
    if (!additive) this.selection = [];
    var self = this;
    refs.forEach(function (r) {
      if (!self.isSelected(r.c, r.p)) self.selection.push({ c: r.c, p: r.p });
    });
    this.emit('select');
  };

  /**
   * Indices that move together when the selection is dragged: each selected
   * point plus, for on-curve points, their adjacent off-curve handles.
   */
  Store.prototype.dragSet = function () {
    var cs = this.doc.glyph.contours;
    var set = {};
    this.selection.forEach(function (s) {
      var c = cs[s.c];
      if (!c) return;
      set[s.c + ':' + s.p] = s;
      if (c.points[s.p].type === 'on') {
        var n = c.points.length;
        [-1, 1].forEach(function (dir) {
          var j = s.p + dir;
          if (c.closed !== false) j = (j + n) % n;
          if (j >= 0 && j < n && c.points[j].type === 'off') set[s.c + ':' + j] = { c: s.c, p: j };
        });
      }
    });
    return Object.keys(set).map(function (k) { return set[k]; });
  };

  /** Move the drag set by (dx, dy) font units (no checkpoint; caller handles it). */
  Store.prototype.moveSelection = function (dx, dy) {
    var self = this;
    var set = this.dragSet();
    set.forEach(function (r) {
      var p = self.point(r);
      p.x = Math.round((p.x + dx) * 100) / 100;
      p.y = Math.round((p.y + dy) * 100) / 100;
    });
    this.enforceSmooth(set);
  };

  /**
   * Arrow-key nudge. A run of nudges on the same selection is one undo
   * step, so holding an arrow key doesn't flood the 200-step history.
   */
  Store.prototype.nudge = function (dx, dy) {
    if (!this.selection.length) return false;
    var key = JSON.stringify(this.selection) + '@' + this.undoStack.length;
    if (this.nudgeKey !== key) {
      this.checkpoint();
      key = JSON.stringify(this.selection) + '@' + this.undoStack.length;
    }
    this.moveSelection(dx, dy);
    this.nudgeKey = key;
    this.emit('nudge');
    return true;
  };

  /**
   * Delete the selected points. Deleting an on-curve point also removes its
   * neighbouring off-curve handles; contours left with fewer than two
   * on-curve points are removed entirely.
   */
  Store.prototype.deleteSelection = function () {
    if (!this.selection.length) return false;
    var cs = this.doc.glyph.contours;
    var kill = {};
    var self = this;
    this.dragSet().forEach(function (r) { kill[r.c + ':' + r.p] = true; });
    this.selection.forEach(function (s) { kill[s.c + ':' + s.p] = true; });
    this.checkpoint();
    var kept = [];
    cs.forEach(function (c, ci) {
      var pts = c.points.filter(function (_, pi) { return !kill[ci + ':' + pi]; });
      // Collapse runs of more than two off-curve points left behind.
      pts = normalizeOffRuns(pts, c.closed !== false);
      var ons = pts.filter(function (p) { return p.type === 'on'; }).length;
      if (ons >= 2) kept.push({ closed: c.closed, points: pts });
    });
    this.doc.glyph.contours = kept;
    this.selection = [];
    self.emit('delete');
    return true;
  };

  /** Drop off-curve points so no more than two sit between on-curve points. */
  function normalizeOffRuns(pts, closed) {
    var n = pts.length;
    if (!n) return pts;
    var start = -1;
    for (var i = 0; i < n; i++) if (pts[i].type === 'on') { start = i; break; }
    if (start < 0) return [];
    var rotated = closed ? pts.slice(start).concat(pts.slice(0, start)) : pts.slice();
    var out = [], run = [];
    rotated.forEach(function (p) {
      if (p.type === 'off') { run.push(p); return; }
      if (run.length > 2) run = [run[0], run[run.length - 1]];
      out = out.concat(run);
      run = [];
      out.push(p);
    });
    if (run.length > 2) run = [run[0], run[run.length - 1]];
    if (!closed) {
      // Open contours have no segment before the first or after the last
      // on-curve point, so handles there would dangle: drop them.
      while (out.length && out[0].type === 'off') out.shift();
      return out;
    }
    return out.concat(run);
  }

  /** Insert points into contour `c` after index `afterIndex` (wraps for closed). */
  Store.prototype.insertPoints = function (c, afterIndex, newPoints) {
    var pts = this.doc.glyph.contours[c].points;
    var args = [afterIndex + 1, 0].concat(newPoints);
    Array.prototype.splice.apply(pts, args);
  };

  /**
   * Parse a numeric inspector field. Returns null for blank or non-numeric
   * text so the caller can restore the old value instead of writing 0
   * (Number('') is 0, which used to zero the advance width).
   */
  function parseNumberField(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) return null;
    var v = Number(t);
    return isFinite(v) ? v : null;
  }

  /** Split text into characters by code point, so astral glyphs stay whole. */
  function chars(text) { return Array.from(String(text == null ? '' : text)); }

  /** First character (code point) of text, or '' when empty. */
  function firstChar(text) { return chars(text)[0] || ''; }

  function round2(v) { return Math.round(v * 100) / 100; }

  /**
   * Replace the off-curve points strictly inside segment `seg` of contour
   * `c` with `newPts`. Segments that wrap past the end of a closed contour
   * are handled without rotating the point list, so the contour keeps its
   * first on-curve point (and its start marker) where it was. Returns the
   * index of the first inserted point.
   */
  Store.prototype.replaceSegmentInterior = function (c, seg, newPts) {
    var contour = this.doc.glyph.contours[c];
    var pts = contour.points;
    if (seg.to > seg.from) {
      Array.prototype.splice.apply(pts, [seg.from + 1, seg.to - seg.from - 1].concat(newPts));
      return seg.from + 1;
    }
    // Wrapping segment: interior is (from, n) plus [0, to). Points [0, to)
    // are leading handles of the closing segment, so dropping them only
    // shifts indices; the first on-curve point stays first.
    contour.points = pts.slice(seg.to, seg.from + 1).concat(newPts);
    return seg.from - seg.to + 1;
  };

  /**
   * Insert an on-curve point on a segment at parameter t. Cubics are split
   * exactly with de Casteljau, so the outline does not change shape.
   * Selects the new on-curve point.
   */
  Store.prototype.splitSegment = function (c, seg, t) {
    this.checkpoint();
    var newPts, sel;
    if (seg.type === 'line') {
      var m = G.segmentPoint(seg, t);
      newPts = [{ x: round2(m.x), y: round2(m.y), type: 'on' }];
      sel = 0;
    } else {
      var p = seg.pts;
      var halves = G.cubicSplit(p[0], p[1], p[2], p[3], t);
      newPts = [halves[0][1], halves[0][2], halves[0][3], halves[1][1], halves[1][2]].map(function (q, i) {
        return { x: round2(q.x), y: round2(q.y), type: i === 2 ? 'on' : 'off' };
      });
      sel = 2;
    }
    var at = this.replaceSegmentInterior(c, seg, newPts);
    this.selection = [{ c: c, p: at + sel }];
    this.emit('insert');
  };

  /** Toggle a segment between a straight line and a cubic curve. */
  Store.prototype.toggleSegment = function (c, seg) {
    this.checkpoint();
    var a = seg.pts[0], b = seg.pts[seg.pts.length - 1];
    var replacement = [];
    if (seg.type === 'line') {
      var h1 = G.lerp(a, b, 1 / 3), h2 = G.lerp(a, b, 2 / 3);
      // Bow the new curve slightly so the handles are visible and grabbable.
      var nx = -(b.y - a.y) * 0.12, ny = (b.x - a.x) * 0.12;
      replacement = [
        { x: round2(h1.x + nx), y: round2(h1.y + ny), type: 'off' },
        { x: round2(h2.x + nx), y: round2(h2.y + ny), type: 'off' }
      ];
    }
    this.replaceSegmentInterior(c, seg, replacement);
    this.selection = [];
    this.emit('convert');
  };

  /**
   * Reverse a contour's direction. Closed contours keep their first
   * on-curve point first; open contours simply run end to start.
   */
  function reversedPoints(contour) {
    var pts = contour.points.slice();
    if (contour.closed === false) return pts.reverse();
    var start = 0;
    while (start < pts.length && pts[start].type !== 'on') start++;
    if (start === pts.length) return pts.reverse();
    pts = pts.slice(start).concat(pts.slice(0, start));
    return [pts[0]].concat(pts.slice(1).reverse());
  }

  /** Reverse the given contour indices (all when omitted). Returns how many changed. */
  Store.prototype.reverseContours = function (indices) {
    var cs = this.doc.glyph.contours;
    if (!indices) indices = cs.map(function (_, i) { return i; });
    indices = indices.filter(function (i) { return cs[i] && cs[i].points.length > 1; });
    if (!indices.length) return 0;
    this.checkpoint();
    indices.forEach(function (i) { cs[i].points = reversedPoints(cs[i]); });
    this.selection = [];
    this.emit('reverse');
    return indices.length;
  };

  /** Contours touched by the selection (sorted, unique). */
  Store.prototype.selectedContours = function () {
    var seen = {};
    this.selection.forEach(function (s) { seen[s.c] = true; });
    return Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
  };

  /**
   * Make outer contours run clockwise and counters counter-clockwise (by
   * nesting depth), the orientation the non-zero fill and TrueType expect.
   * Returns the number of contours reversed (0 means nothing changed).
   */
  Store.prototype.correctDirections = function () {
    var g = this.doc.glyph;
    var depths = G.contourDepths(g);
    var wrong = [];
    g.contours.forEach(function (c, i) {
      if (depths[i] < 0) return;
      var area = G.signedArea(c);
      var wantClockwise = depths[i] % 2 === 0;
      if (area !== 0 && (area < 0) !== wantClockwise) wrong.push(i);
    });
    return this.reverseContours(wrong);
  };

  /** Index of the neighbour of point i in direction dir (+1/-1), or -1. */
  function neighbour(contour, i, dir) {
    var n = contour.points.length, j = i + dir;
    if (contour.closed !== false) j = (j + n) % n;
    return (j >= 0 && j < n && j !== i) ? j : -1;
  }

  /**
   * Make the handles around smooth on-curve point i collinear. With two
   * handles each keeps its length and both turn to the average direction;
   * with one handle next to a straight segment, the handle lines up with
   * that segment so the join is tangent-continuous.
   */
  function alignSmooth(contour, i) {
    var pts = contour.points, p = pts[i];
    var a = neighbour(contour, i, -1), b = neighbour(contour, i, 1);
    if (a < 0 || b < 0) return;
    var A = pts[a], B = pts[b];
    var ua = unit(A.x - p.x, A.y - p.y), ub = unit(B.x - p.x, B.y - p.y);
    if (!ua || !ub) return;
    var dir;
    if (A.type === 'off' && B.type === 'off') {
      dir = unit(ub.x - ua.x, ub.y - ua.y) || ub;      // points from A's side to B's side
    } else if (A.type === 'off') {
      dir = ub;                                       // follow the line towards B
    } else if (B.type === 'off') {
      dir = unit(-ua.x, -ua.y);                       // continue the line from A
    } else return;
    if (A.type === 'off') setAlong(A, p, dir, -1);
    if (B.type === 'off') setAlong(B, p, dir, 1);
  }

  function unit(x, y) {
    var l = Math.hypot(x, y);
    return l < 1e-9 ? null : { x: x / l, y: y / l };
  }

  function setAlong(h, p, dir, sign) {
    var len = Math.hypot(h.x - p.x, h.y - p.y);
    h.x = round2(p.x + sign * dir.x * len);
    h.y = round2(p.y + sign * dir.y * len);
  }

  /**
   * Toggle the smooth flag on the selected on-curve points. If any of them
   * is a corner, all become smooth (and their handles are aligned);
   * otherwise all become corners. Returns the new state or null if no
   * on-curve point is selected.
   */
  Store.prototype.toggleSmooth = function () {
    var self = this;
    var refs = this.selection.filter(function (r) { return self.point(r).type === 'on'; });
    if (!refs.length) return null;
    var makeSmooth = refs.some(function (r) { return !self.point(r).smooth; });
    this.checkpoint();
    refs.forEach(function (r) {
      var p = self.point(r);
      if (makeSmooth) {
        p.smooth = true;
        alignSmooth(self.doc.glyph.contours[r.c], r.p);
      } else delete p.smooth;
    });
    this.emit('smooth');
    return makeSmooth;
  };

  /**
   * After the points in `moved` changed, keep smooth joins smooth: for each
   * moved handle whose on-curve neighbour is smooth (and did not move
   * itself), turn the handle on the other side of that point to face the
   * opposite way, keeping its length. Call with the drag set.
   */
  Store.prototype.enforceSmooth = function (moved) {
    var cs = this.doc.glyph.contours;
    var movedKey = {};
    moved.forEach(function (r) { movedKey[r.c + ':' + r.p] = true; });
    moved.forEach(function (r) {
      var c = cs[r.c];
      if (!c || c.points[r.p].type !== 'off') return;
      [-1, 1].forEach(function (dir) {
        var o = neighbour(c, r.p, dir);
        if (o < 0) return;
        var on = c.points[o];
        if (on.type !== 'on' || !on.smooth || movedKey[r.c + ':' + o]) return;
        var opp = neighbour(c, o, dir);
        if (opp < 0 || opp === r.p || movedKey[r.c + ':' + opp] || c.points[opp].type !== 'off') return;
        var h = c.points[r.p];
        var u = unit(on.x - h.x, on.y - h.y);
        if (u) setAlong(c.points[opp], on, u, 1);
      });
    });
  };

  /**
   * Mirror the selection (or the whole glyph when nothing is selected)
   * across the vertical ('x') or horizontal ('y') centre line of its points.
   * Whole contours that get mirrored are also reversed so their winding,
   * and with it the fill, stays correct.
   */
  Store.prototype.flip = function (axis) {
    var cs = this.doc.glyph.contours, self = this;
    var refs = this.selection.length ? this.dragSet() : [];
    if (!refs.length) {
      cs.forEach(function (c, ci) { c.points.forEach(function (_, pi) { refs.push({ c: ci, p: pi }); }); });
    }
    if (!refs.length) return false;
    var lo = Infinity, hi = -Infinity;
    refs.forEach(function (r) { var v = self.point(r)[axis]; lo = Math.min(lo, v); hi = Math.max(hi, v); });
    var sum = lo + hi;
    this.checkpoint();
    var count = {};
    refs.forEach(function (r) {
      var p = self.point(r);
      p[axis] = round2(sum - p[axis]);
      count[r.c] = (count[r.c] || 0) + 1;
    });
    Object.keys(count).forEach(function (ci) {
      if (count[ci] === cs[ci].points.length) cs[ci].points = reversedPoints(cs[ci]);
    });
    this.selection = this.validSelection();
    this.emit('flip');
    return true;
  };

  /**
   * Copy the contours touched by the selection to the store's clipboard
   * (whole contours, so pasted outlines are always valid). Returns the
   * number of contours copied.
   */
  Store.prototype.copySelection = function () {
    var cs = this.doc.glyph.contours;
    var picked = this.selectedContours().map(function (i) { return clone(cs[i]); });
    if (picked.length) { this.clipboard = picked; this.pasteCount = 0; }
    return picked.length;
  };

  /**
   * Paste the clipboard as new contours, each paste offset a further
   * 20 units right and down, and select the pasted points.
   */
  Store.prototype.paste = function () {
    if (!this.clipboard || !this.clipboard.length) return 0;
    this.pasteCount = (this.pasteCount || 0) + 1;
    var off = 20 * this.pasteCount;
    var cs = this.doc.glyph.contours, sel = [];
    this.checkpoint();
    this.clipboard.forEach(function (c) {
      var copy = clone(c);
      copy.points.forEach(function (p) { p.x = round2(p.x + off); p.y = round2(p.y - off); });
      cs.push(copy);
      copy.points.forEach(function (_, pi) { sel.push({ c: cs.length - 1, p: pi }); });
    });
    this.selection = sel;
    this.emit('paste');
    return this.clipboard.length;
  };

  /**
   * Pen-tool drag: while drawing, dragging from the newest on-curve point
   * `p` of contour `c` towards D pulls out symmetric handles. The incoming
   * segment becomes a cubic whose second handle is P mirrored through D
   * (2P - D). If it is already a cubic (appendPoint started it from the
   * previous point's pulled handle) only that second handle moves;
   * otherwise its first handle sits a third of the way along.
   * Marks P smooth and returns its (possibly shifted) index. No checkpoint:
   * the click that added the point already recorded one.
   */
  Store.prototype.pullHandle = function (c, p, D) {
    var contour = this.doc.glyph.contours[c], pts = contour.points, P = pts[p];
    P.smooth = true;
    if (p === 0) return p;
    var c2 = { x: round2(2 * P.x - D.x), y: round2(2 * P.y - D.y), type: 'off' };
    if (pts[p - 1].type === 'off') {
      pts[p - 1].x = c2.x; pts[p - 1].y = c2.y;
      return p;
    }
    var prev = pts[p - 1];
    var c1 = { x: round2(prev.x + (P.x - prev.x) / 3), y: round2(prev.y + (P.y - prev.y) / 3), type: 'off' };
    pts.splice(p, 0, c1, c2);
    return p + 2;
  };

  /**
   * Append on-curve point `pt` to the drawn contour `c` (or close it onto
   * its first point when `close` is true). If the last point has a pending
   * outgoing handle from a pen drag, the new segment starts as a cubic
   * leaving along that handle. Records an undo step; returns the new
   * point's index (or 0 when closing).
   */
  Store.prototype.appendPoint = function (c, pt, pendingOut, close) {
    var contour = this.doc.glyph.contours[c];
    var target = close ? contour.points[0] : pt;
    this.checkpoint();
    if (pendingOut) {
      var h2 = G.lerp(pendingOut, target, 2 / 3);
      contour.points.push({ x: round2(pendingOut.x), y: round2(pendingOut.y), type: 'off' },
                          { x: round2(h2.x), y: round2(h2.y), type: 'off' });
    }
    if (close) { contour.closed = true; return 0; }
    contour.points.push({ x: pt.x, y: pt.y, type: 'on' });
    return contour.points.length - 1;
  };

  var GlyphState = {
    alignSmooth: alignSmooth,
    reversedPoints: reversedPoints,
    parseNumberField: parseNumberField,
    chars: chars,
    firstChar: firstChar,
    Store: Store,
    defaultDocument: defaultDocument,
    defaultGlyph: defaultGlyph,
    normalizeOffRuns: normalizeOffRuns,
    clone: clone,
    HISTORY_LIMIT: HISTORY_LIMIT
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GlyphState;
  else root.GlyphState = GlyphState;
})(typeof window !== 'undefined' ? window : this);
