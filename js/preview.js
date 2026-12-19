/*
 * Glyphsmith live preview: stamps the glyph into a sample word on a canvas.
 *
 * Wherever the sample text contains the glyph's character the edited outline
 * is drawn; other characters fall back to a system serif so the glyph can be
 * judged in context. "Stamp every letter" draws the glyph for all non-space
 * characters instead. A small size waterfall runs underneath.
 */
(function (root) {
  'use strict';

  var G = root.Geometry;

  function Preview(canvas, store) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.text = 'banana bread';
    this.size = 72;
    this.stampAll = false;
    this.dark = false;
    var self = this;
    store.subscribe(function (reason) {
      if (reason === 'cursor' || reason === 'view' || reason === 'select' || reason === 'tool') return;
      self.render();
    });
    root.addEventListener('resize', function () { self.resize(); });
    this.resize();
  }

  Preview.prototype.resize = function () {
    var dpr = root.devicePixelRatio || 1;
    var w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.render();
  };

  /** Path2D of the glyph in font units with y pointing down (baseline at 0). */
  Preview.prototype.unitPath = function () {
    var path = new Path2D();
    this.store.doc.glyph.contours.forEach(function (c) {
      var segs = G.contourSegments(c);
      if (!segs.length || c.closed === false) return;
      path.moveTo(segs[0].pts[0].x, -segs[0].pts[0].y);
      segs.forEach(function (s) {
        var p = s.pts;
        if (s.type === 'line') path.lineTo(p[1].x, -p[1].y);
        else path.bezierCurveTo(p[1].x, -p[1].y, p[2].x, -p[2].y, p[3].x, -p[3].y);
      });
      path.closePath();
    });
    return path;
  };

  /**
   * Lay out `text` at `size` px starting at (x, baseline). Wraps at maxX.
   * Returns the baseline after the last line.
   */
  Preview.prototype.stampLine = function (text, size, x, baseline, maxX, path, ink) {
    var ctx = this.ctx, doc = this.store.doc, glyph = doc.glyph;
    var k = size / doc.unitsPerEm;
    var lineH = (doc.ascender - doc.descender) * k * 1.1;
    var penX = x;
    ctx.font = (size * 0.72) + 'px Georgia, "Times New Roman", serif';
    var list = root.GlyphState.chars(text);
    for (var i = 0; i < list.length; i++) {
      var ch = list[i];
      var isGlyph = ch === glyph.unicode || (this.stampAll && ch.trim() !== '');
      var adv = ch === ' ' ? doc.unitsPerEm * 0.26 * k
        : (isGlyph ? glyph.advanceWidth * k : ctx.measureText(ch).width);
      if (penX + adv > maxX && penX > x) {
        penX = x;
        baseline += lineH;
      }
      if (isGlyph) {
        ctx.save();
        ctx.translate(penX, baseline);
        ctx.scale(k, k);
        ctx.fillStyle = ink;
        ctx.fill(path, 'nonzero');
        ctx.restore();
      } else if (ch !== ' ') {
        ctx.fillStyle = this.dark ? '#7c8596' : '#8a8f99';
        ctx.fillText(ch, penX, baseline);
      }
      penX += adv;
    }
    return baseline;
  };

  Preview.prototype.render = function () {
    var ctx = this.ctx, w = this.width, h = this.height;
    if (!w || !h) return;
    var doc = this.store.doc;
    var paper = this.dark ? '#101216' : '#f6f3ec';
    var ink = this.dark ? '#f2f4f8' : '#16181d';
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, w, h);
    var path = this.unitPath();
    var pad = 18;
    var k = this.size / doc.unitsPerEm;
    var baseline = pad + doc.ascender * k;

    // Baseline and x-height guides for the main line.
    ctx.strokeStyle = this.dark ? '#262a33' : '#e3ddd0';
    ctx.lineWidth = 1;
    [0, doc.xHeight].forEach(function (yy) {
      var y = Math.round(baseline - yy * k) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
    });

    var last = this.stampLine(this.text || ' ', this.size, pad, baseline, w - pad, path, ink);

    // Waterfall of smaller sizes.
    var y = last - doc.descender * k + 14;
    var self = this;
    [12, 18, 24, 36].forEach(function (sz) {
      var kk = sz / doc.unitsPerEm;
      y += doc.ascender * kk + 6;
      if (y > h) return;
      ctx.fillStyle = self.dark ? '#5d6575' : '#a09a8e';
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.fillText(sz + 'px', pad, y);
      y = self.stampLine(self.text || ' ', sz, pad + 40, y, w - pad, path, ink);
      y += -doc.descender * kk;
    });
  };

  root.GlyphPreview = Preview;
})(window);
