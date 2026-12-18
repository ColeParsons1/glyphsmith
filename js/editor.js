/*
 * Glyphsmith outline editor: draws the glyph on a <canvas> and handles
 * selection, dragging, point insertion/deletion, segment conversion,
 * pan/zoom and keyboard shortcuts. Depends on Geometry and GlyphState.
 */
(function (root) {
  'use strict';

  var G = root.Geometry;
  var HIT_PX = 8;

  var COLORS = {
    bg: '#15171d', grid: '#1d2029', gridMajor: '#242835', metric: '#3b4357',
    metricText: '#7a849a', baseline: '#5a6782', advance: '#4b5873',
    fill: 'rgba(214, 222, 240, 0.10)', outline: '#e6ebf5', handle: '#6c7896',
    on: '#ffffff', off: '#8fb4ff', selected: '#ffb347', hover: '#ff6fa0',
    marquee: 'rgba(143, 180, 255, 0.15)', marqueeEdge: '#8fb4ff', draw: '#7ee0a3'
  };

  function Editor(canvas, store) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.drag = null;        // {kind: 'points'|'pan'|'marquee', ...}
    this.hover = null;       // {c, p} under the cursor
    this.hoverSeg = null;    // {c, seg, hit} nearest segment in add mode
    this.drawing = null;     // index of an open contour being drawn with the add tool
    this.spaceDown = false;
    this.showFill = true;
    this.snap = true;
    this.needsFit = true;
    var self = this;
    store.subscribe(function (reason) {
      if (reason === 'load') { self.drawing = null; self.needsFit = true; }
      self.render();
    });
    this.bind();
    this.resize();
  }

  /* ---------- coordinates ---------- */

  Editor.prototype.toScreen = function (p) {
    var v = this.store.view;
    return { x: v.ox + p.x * v.scale, y: v.oy - p.y * v.scale };
  };

  Editor.prototype.toFont = function (sx, sy) {
    var v = this.store.view;
    return { x: (sx - v.ox) / v.scale, y: (v.oy - sy) / v.scale };
  };

  Editor.prototype.eventPos = function (e) {
    var r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  Editor.prototype.resize = function () {
    var dpr = root.devicePixelRatio || 1;
    var w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    if (this.needsFit) this.fit();
    this.render();
  };

  /** Fit the em box (descender..ascender) and advance width into the canvas. */
  Editor.prototype.fit = function () {
    var d = this.store.doc;
    if (!this.width || !this.height) return;
    var emH = d.ascender - d.descender;
    var adv = Math.max(d.glyph.advanceWidth, 200);
    var s = Math.min(this.height * 0.82 / emH, this.width * 0.7 / adv);
    var v = this.store.view;
    v.scale = s;
    v.ox = (this.width - adv * s) / 2;
    v.oy = (this.height - emH * s) / 2 + d.ascender * s;
    this.needsFit = false;
    this.render();
  };

  Editor.prototype.zoomAt = function (sx, sy, factor) {
    var v = this.store.view;
    var before = this.toFont(sx, sy);
    v.scale = Math.min(8, Math.max(0.05, v.scale * factor));
    v.ox = sx - before.x * v.scale;
    v.oy = sy + before.y * v.scale;
    this.render();
    this.store.emit('view');
  };

  /* ---------- hit testing ---------- */

  Editor.prototype.hitPoint = function (sx, sy) {
    var cs = this.store.doc.glyph.contours;
    var best = null, bestD = HIT_PX;
    for (var c = 0; c < cs.length; c++) {
      for (var p = 0; p < cs[c].points.length; p++) {
        var s = this.toScreen(cs[c].points[p]);
        var d = Math.hypot(s.x - sx, s.y - sy);
        // Prefer on-curve points when an off-curve handle sits on top.
        if (cs[c].points[p].type === 'on') d -= 0.5;
        if (d < bestD) { bestD = d; best = { c: c, p: p }; }
      }
    }
    return best;
  };

  Editor.prototype.hitSegment = function (sx, sy) {
    var q = this.toFont(sx, sy);
    var cs = this.store.doc.glyph.contours;
    var best = null;
    for (var c = 0; c < cs.length; c++) {
      var segs = G.contourSegments(cs[c]);
      for (var i = 0; i < segs.length; i++) {
        var hit = G.nearestOnSegment(segs[i], q);
        var px = hit.distance * this.store.view.scale;
        if (px < HIT_PX && (!best || px < best.px)) best = { c: c, seg: segs[i], hit: hit, px: px };
      }
    }
    return best;
  };

  /* ---------- editing operations ---------- */

  /** Rotate a closed contour so the segment starts at index 0; returns new indices. */
  function rotateForSegment(contour, seg) {
    var n = contour.points.length;
    if (seg.to > seg.from || contour.closed === false) return { from: seg.from, to: seg.to };
    contour.points = contour.points.slice(seg.from).concat(contour.points.slice(0, seg.from));
    return { from: 0, to: (seg.to - seg.from + n) % n || n };
  }

  /** Insert an on-curve point on a segment at parameter t (cubics split exactly). */
  Editor.prototype.insertOnSegment = function (c, seg, t) {
    var store = this.store;
    store.checkpoint();
    var contour = store.doc.glyph.contours[c];
    var idx = rotateForSegment(contour, seg);
    var newPts, sel;
    if (seg.type === 'line') {
      var m = G.segmentPoint(seg, t);
      newPts = [{ x: round(m.x), y: round(m.y), type: 'on' }];
      sel = 0;
    } else {
      var p = seg.pts;
      var halves = G.cubicSplit(p[0], p[1], p[2], p[3], t);
      newPts = [halves[0][1], halves[0][2], halves[0][3], halves[1][1], halves[1][2]].map(function (q, i) {
        return { x: round(q.x), y: round(q.y), type: i === 2 ? 'on' : 'off' };
      });
      sel = 2;
    }
    var removeCount = idx.to - idx.from - 1;
    var args = [idx.from + 1, removeCount].concat(newPts);
    Array.prototype.splice.apply(contour.points, args);
    store.selection = [{ c: c, p: idx.from + 1 + sel }];
    store.emit('insert');
  };

  /** Toggle a segment between a straight line and a cubic curve. */
  Editor.prototype.toggleSegment = function (c, seg) {
    var store = this.store;
    store.checkpoint();
    var contour = store.doc.glyph.contours[c];
    var idx = rotateForSegment(contour, seg);
    var a = seg.pts[0], b = seg.pts[seg.pts.length - 1];
    var replacement = [];
    if (seg.type === 'line') {
      var h1 = G.lerp(a, b, 1 / 3), h2 = G.lerp(a, b, 2 / 3);
      // Bow the new curve slightly so the handles are visible and grabbable.
      var nx = -(b.y - a.y) * 0.12, ny = (b.x - a.x) * 0.12;
      replacement = [
        { x: round(h1.x + nx), y: round(h1.y + ny), type: 'off' },
        { x: round(h2.x + nx), y: round(h2.y + ny), type: 'off' }
      ];
    }
    var args = [idx.from + 1, idx.to - idx.from - 1].concat(replacement);
    Array.prototype.splice.apply(contour.points, args);
    store.selection = [];
    store.emit('convert');
  };

  /** Add tool click on empty canvas: extend or close the contour being drawn. */
  Editor.prototype.addFreePoint = function (fp, hitRef) {
    var store = this.store;
    var cs = store.doc.glyph.contours;
    var pt = { x: this.snapValue(fp.x), y: this.snapValue(fp.y), type: 'on' };
    if (this.drawing !== null && cs[this.drawing]) {
      var contour = cs[this.drawing];
      if (hitRef && hitRef.c === this.drawing && hitRef.p === 0 && contour.points.length >= 3) {
        store.checkpoint();
        contour.closed = true;
        this.drawing = null;
        store.selection = [];
        store.emit('close');
        return;
      }
      store.checkpoint();
      contour.points.push(pt);
      store.selection = [{ c: this.drawing, p: contour.points.length - 1 }];
      store.emit('add');
      return;
    }
    store.checkpoint();
    cs.push({ closed: false, points: [pt] });
    this.drawing = cs.length - 1;
    store.selection = [{ c: this.drawing, p: 0 }];
    store.emit('add');
  };

  Editor.prototype.finishDrawing = function () {
    var cs = this.store.doc.glyph.contours;
    if (this.drawing !== null && cs[this.drawing]) {
      var contour = cs[this.drawing];
      if (contour.points.length >= 3) {
        this.store.checkpoint();
        contour.closed = true;
      } else if (contour.points.length < 2) {
        this.store.checkpoint();
        cs.splice(this.drawing, 1);
        this.store.selection = [];
      }
    }
    this.drawing = null;
    this.store.emit('finish');
  };

  Editor.prototype.snapValue = function (v) {
    return this.snap ? Math.round(v) : Math.round(v * 100) / 100;
  };

  function round(v) { return Math.round(v * 100) / 100; }

  /* ---------- events ---------- */

  Editor.prototype.bind = function () {
    var self = this, cv = this.canvas;
    cv.addEventListener('mousedown', function (e) { self.onDown(e); });
    root.addEventListener('mousemove', function (e) { self.onMove(e); });
    root.addEventListener('mouseup', function (e) { self.onUp(e); });
    cv.addEventListener('dblclick', function (e) { self.onDoubleClick(e); });
    cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    cv.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = self.eventPos(e);
      self.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    root.addEventListener('keydown', function (e) { self.onKey(e, true); });
    root.addEventListener('keyup', function (e) { self.onKey(e, false); });
    root.addEventListener('resize', function () { self.resize(); });
  };

  Editor.prototype.onDown = function (e) {
    var pos = this.eventPos(e);
    var store = this.store;
    this.canvas.focus && this.canvas.focus();
    if (e.button === 1 || e.button === 2 || this.spaceDown || store.tool === 'pan') {
      this.drag = { kind: 'pan', last: pos };
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    var hit = this.hitPoint(pos.x, pos.y);
    if (store.tool === 'add') {
      if (hit && !(this.drawing !== null && hit.c === this.drawing && hit.p === 0)) {
        store.select([hit], false);
      } else if (!hit) {
        var seg = this.hitSegment(pos.x, pos.y);
        if (seg && this.drawing === null) {
          this.insertOnSegment(seg.c, seg.seg, seg.hit.t);
        } else {
          this.addFreePoint(this.toFont(pos.x, pos.y), null);
        }
      } else {
        this.addFreePoint(this.toFont(pos.x, pos.y), hit);
        return;
      }
    } else if (hit) {
      if (e.shiftKey && store.isSelected(hit.c, hit.p)) {
        store.selection = store.selection.filter(function (s) { return !(s.c === hit.c && s.p === hit.p); });
        store.emit('select');
        return;
      }
      if (!store.isSelected(hit.c, hit.p)) store.select([hit], e.shiftKey);
    } else {
      if (!e.shiftKey) { store.selection = []; store.emit('select'); }
      this.drag = { kind: 'marquee', start: pos, now: pos, additive: e.shiftKey,
                    base: store.selection.slice() };
      return;
    }
    if (!store.selection.length) return;
    // Begin dragging the selection (and attached handles).
    store.checkpoint();
    var orig = store.dragSet().map(function (r) {
      var p = store.point(r);
      return { ref: r, x: p.x, y: p.y };
    });
    this.drag = { kind: 'points', start: pos, orig: orig };
  };

  Editor.prototype.onMove = function (e) {
    var pos = this.eventPos(e);
    var d = this.drag, store = this.store;
    if (!d) {
      if (e.target !== this.canvas) return;
      var h = this.hitPoint(pos.x, pos.y);
      var hs = (!h && store.tool === 'add') ? this.hitSegment(pos.x, pos.y) : null;
      var changed = JSON.stringify(h) !== JSON.stringify(this.hover) ||
                    !!hs !== !!this.hoverSeg || (hs && this.hoverSeg && hs.hit.t !== this.hoverSeg.hit.t);
      this.hover = h;
      this.hoverSeg = hs;
      this.cursorFont = this.toFont(pos.x, pos.y);
      if (changed || store.tool === 'add') this.render();
      store.emit('cursor');
      return;
    }
    if (d.kind === 'pan') {
      store.view.ox += pos.x - d.last.x;
      store.view.oy += pos.y - d.last.y;
      d.last = pos;
      this.render();
      return;
    }
    if (d.kind === 'marquee') {
      d.now = pos;
      var a = this.toFont(Math.min(d.start.x, pos.x), Math.max(d.start.y, pos.y));
      var b = this.toFont(Math.max(d.start.x, pos.x), Math.min(d.start.y, pos.y));
      var refs = [];
      store.doc.glyph.contours.forEach(function (c, ci) {
        c.points.forEach(function (p, pi) {
          if (p.x >= a.x && p.x <= b.x && p.y >= a.y && p.y <= b.y) refs.push({ c: ci, p: pi });
        });
      });
      store.selection = d.additive ? d.base.slice() : [];
      store.select(refs, true);
      return;
    }
    if (d.kind === 'points') {
      var dx = (pos.x - d.start.x) / store.view.scale;
      var dy = -(pos.y - d.start.y) / store.view.scale;
      var self = this;
      d.orig.forEach(function (o) {
        var p = store.point(o.ref);
        p.x = self.snapValue(o.x + dx);
        p.y = self.snapValue(o.y + dy);
      });
      d.moved = true;
      store.emit('drag');
    }
  };

  Editor.prototype.onUp = function () {
    var d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'points') {
      this.store.discardCheckpointIfUnchanged();
      this.store.emit('commit');
    }
    this.render();
  };

  Editor.prototype.onDoubleClick = function (e) {
    var pos = this.eventPos(e);
    if (this.hitPoint(pos.x, pos.y)) return;
    var seg = this.hitSegment(pos.x, pos.y);
    if (seg) this.toggleSegment(seg.c, seg.seg);
  };

  Editor.prototype.onKey = function (e, down) {
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    var store = this.store;
    var mod = e.metaKey || e.ctrlKey;
    if (e.code === 'Space') { this.spaceDown = down; e.preventDefault(); return; }
    if (!down) return;
    var k = e.key;
    if (mod && (k === 'z' || k === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) store.redo(); else store.undo();
      return;
    }
    if (mod && (k === 'y' || k === 'Y')) { e.preventDefault(); store.redo(); return; }
    if (mod && (k === 'a' || k === 'A')) {
      e.preventDefault();
      var all = [];
      store.doc.glyph.contours.forEach(function (c, ci) {
        c.points.forEach(function (_, pi) { all.push({ c: ci, p: pi }); });
      });
      store.select(all, false);
      return;
    }
    if (mod) return;
    if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault();
      if (store.deleteSelection()) this.drawing = null;
      return;
    }
    if (k === 'Escape') {
      if (this.drawing !== null) this.finishDrawing();
      store.selection = [];
      store.emit('select');
      return;
    }
    var arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (arrows[k] && store.selection.length) {
      e.preventDefault();
      var step = e.shiftKey ? 10 : 1;
      store.checkpoint();
      store.moveSelection(arrows[k][0] * step, arrows[k][1] * step);
      store.emit('nudge');
      return;
    }
    if (k === 'v' || k === 'V') this.setTool('select');
    else if (k === 'p' || k === 'P') this.setTool('add');
    else if (k === 'h' || k === 'H') this.setTool('pan');
    else if (k === 'f' || k === 'F') this.fit();
  };

  Editor.prototype.setTool = function (tool) {
    if (this.store.tool === 'add' && tool !== 'add' && this.drawing !== null) this.finishDrawing();
    this.store.tool = tool;
    this.canvas.style.cursor = tool === 'pan' ? 'grab' : (tool === 'add' ? 'crosshair' : 'default');
    this.store.emit('tool');
  };

  /* ---------- drawing ---------- */

  Editor.prototype.render = function () {
    var ctx = this.ctx, w = this.width, h = this.height;
    if (!w || !h) return;
    var store = this.store, doc = store.doc, v = store.view, self = this;
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    // Grid (every 50 units, emphasised every 250) once it is not too dense.
    var stepUnits = v.scale * 50 >= 10 ? 50 : 250;
    var tl = this.toFont(0, 0), br = this.toFont(w, h);
    ctx.lineWidth = 1;
    for (var gx = Math.ceil(tl.x / stepUnits) * stepUnits; gx <= br.x; gx += stepUnits) {
      var sx = Math.round(this.toScreen({ x: gx, y: 0 }).x) + 0.5;
      ctx.strokeStyle = gx % 250 === 0 ? COLORS.gridMajor : COLORS.grid;
      line(ctx, sx, 0, sx, h);
    }
    for (var gy = Math.ceil(br.y / stepUnits) * stepUnits; gy <= tl.y; gy += stepUnits) {
      var sy = Math.round(this.toScreen({ x: 0, y: gy }).y) + 0.5;
      ctx.strokeStyle = gy % 250 === 0 ? COLORS.gridMajor : COLORS.grid;
      line(ctx, 0, sy, w, sy);
    }

    // Metric lines.
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    [['ascender', doc.ascender], ['cap height', doc.capHeight], ['x-height', doc.xHeight],
     ['baseline', 0], ['descender', doc.descender]].forEach(function (m) {
      if (m[1] === undefined) return;
      var y = Math.round(self.toScreen({ x: 0, y: m[1] }).y) + 0.5;
      ctx.strokeStyle = m[1] === 0 ? COLORS.baseline : COLORS.metric;
      line(ctx, 0, y, w, y);
      ctx.fillStyle = COLORS.metricText;
      ctx.fillText(m[0] + ' ' + m[1], 8, y - 4);
    });
    // Advance width box.
    var x0 = Math.round(this.toScreen({ x: 0, y: 0 }).x) + 0.5;
    var x1 = Math.round(this.toScreen({ x: doc.glyph.advanceWidth, y: 0 }).x) + 0.5;
    ctx.strokeStyle = COLORS.advance;
    ctx.setLineDash([4, 4]);
    line(ctx, x0, 0, x0, h);
    line(ctx, x1, 0, x1, h);
    ctx.setLineDash([]);
    ctx.fillStyle = COLORS.metricText;
    ctx.fillText('advance ' + doc.glyph.advanceWidth, x1 + 6, 16);

    // Glyph fill + outline.
    var path = this.glyphPath();
    if (this.showFill) {
      ctx.fillStyle = COLORS.fill;
      ctx.fill(path, 'nonzero');
    }
    ctx.strokeStyle = COLORS.outline;
    ctx.lineWidth = 1.5;
    ctx.stroke(path);

    // Handles: lines from on-curve points to their adjacent off-curve points.
    ctx.strokeStyle = COLORS.handle;
    ctx.lineWidth = 1;
    doc.glyph.contours.forEach(function (c) {
      var n = c.points.length, closed = c.closed !== false;
      c.points.forEach(function (p, i) {
        if (p.type !== 'off') return;
        [-1, 1].forEach(function (dir) {
          var j = i + dir;
          if (closed) j = (j + n) % n;
          if (j < 0 || j >= n || c.points[j].type !== 'on') return;
          var a = self.toScreen(p), b = self.toScreen(c.points[j]);
          line(ctx, a.x, a.y, b.x, b.y);
        });
      });
    });

    // Insertion preview in add mode.
    if (this.hoverSeg && store.tool === 'add' && !this.drag) {
      var hp = this.toScreen(this.hoverSeg.hit.point);
      ctx.fillStyle = COLORS.draw;
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Points.
    doc.glyph.contours.forEach(function (c, ci) {
      c.points.forEach(function (p, pi) {
        var s = self.toScreen(p);
        var sel = store.isSelected(ci, pi);
        var hov = self.hover && self.hover.c === ci && self.hover.p === pi;
        var color = sel ? COLORS.selected : (hov ? COLORS.hover : (p.type === 'on' ? COLORS.on : COLORS.off));
        ctx.fillStyle = color;
        ctx.strokeStyle = COLORS.bg;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (p.type === 'on') {
          var r = pi === 0 ? 5 : 4;  // first point of each contour is larger
          ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
        } else {
          ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
      });
    });

    // Marquee.
    var d = this.drag;
    if (d && d.kind === 'marquee') {
      var mx = Math.min(d.start.x, d.now.x), my = Math.min(d.start.y, d.now.y);
      var mw = Math.abs(d.now.x - d.start.x), mh = Math.abs(d.now.y - d.start.y);
      ctx.fillStyle = COLORS.marquee;
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeStyle = COLORS.marqueeEdge;
      ctx.strokeRect(mx + 0.5, my + 0.5, mw, mh);
    }
  };

  /** Path2D of the glyph in screen space. */
  Editor.prototype.glyphPath = function () {
    var self = this;
    var path = new Path2D();
    this.store.doc.glyph.contours.forEach(function (c) {
      var segs = G.contourSegments(c);
      if (!segs.length) return;
      var s0 = self.toScreen(segs[0].pts[0]);
      path.moveTo(s0.x, s0.y);
      segs.forEach(function (seg) {
        var p = seg.pts.map(function (q) { return self.toScreen(q); });
        if (seg.type === 'line') path.lineTo(p[1].x, p[1].y);
        else path.bezierCurveTo(p[1].x, p[1].y, p[2].x, p[2].y, p[3].x, p[3].y);
      });
      if (c.closed !== false) path.closePath();
    });
    return path;
  };

  function line(ctx, x0, y0, x1, y1) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  root.GlyphEditor = Editor;
})(window);
