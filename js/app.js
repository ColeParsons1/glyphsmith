/*
 * Glyphsmith app wiring: creates the store, editor and preview, connects the
 * toolbar, inspector and file controls, and autosaves to localStorage.
 */
(function () {
  'use strict';

  var G = window.Geometry, S = window.GlyphState, IO = window.GlyphIO;
  var $ = function (id) { return document.getElementById(id); };

  var restored = IO.loadAutosave();
  var store = new S.Store(restored || S.defaultDocument());
  var editor = new window.GlyphEditor($('editor'), store);
  var preview = new window.GlyphPreview($('preview'), store);
  window.glyphsmith = { store: store, editor: editor, preview: preview };

  function flash(msg, isError) {
    var el = $('status-msg');
    el.textContent = msg;
    el.className = isError ? 'error' : '';
    clearTimeout(flash.t);
    flash.t = setTimeout(function () { el.textContent = ''; }, 4000);
  }

  /* ----- toolbar ----- */
  var toolButtons = document.querySelectorAll('[data-tool]');
  Array.prototype.forEach.call(toolButtons, function (b) {
    b.addEventListener('click', function () { editor.setTool(b.getAttribute('data-tool')); });
  });
  $('btn-undo').onclick = function () { store.undo(); };
  $('btn-redo').onclick = function () { store.redo(); };
  $('btn-delete').onclick = function () { if (store.deleteSelection()) editor.drawing = null; };
  $('btn-smooth').onclick = function () {
    var r = store.toggleSmooth();
    flash(r === null ? 'Select an on-curve point first' : (r ? 'Smooth point' : 'Corner point'));
  };
  $('btn-flip-h').onclick = function () { store.flip('x'); };
  $('btn-flip-v').onclick = function () { store.flip('y'); };
  $('btn-reverse').onclick = function () {
    var sel = store.selectedContours();
    var n = store.reverseContours(sel.length ? sel : null);
    flash(n ? 'Reversed ' + n + ' contour' + (n === 1 ? '' : 's') : 'Nothing to reverse');
  };
  $('btn-directions').onclick = function () {
    var n = store.correctDirections();
    flash(n ? 'Reversed ' + n + ' contour' + (n === 1 ? '' : 's') + ' to fix winding'
            : 'Contour directions are already correct');
  };
  $('btn-fit').onclick = function () { editor.fit(); };
  $('btn-fill').onclick = function () {
    editor.showFill = !editor.showFill;
    $('btn-fill').classList.toggle('active', editor.showFill);
    editor.render();
  };
  $('btn-snap').onclick = function () {
    editor.snap = !editor.snap;
    $('btn-snap').classList.toggle('active', editor.snap);
  };
  $('btn-reset').onclick = function () {
    store.replaceDocument(S.defaultDocument());
    flash('Restored the default "a" (undo to get your edits back)');
  };
  $('btn-save').onclick = function () {
    try {
      IO.download((store.doc.glyph.name || 'glyph') + '.glyphsmith', IO.serialize(store.doc));
      flash('Saved ' + store.doc.glyph.name + '.glyphsmith');
    } catch (e) { flash(e.message, true); }
  };
  $('btn-svg').onclick = function () {
    IO.download((store.doc.glyph.name || 'glyph') + '.svg', IO.toSVG(store.doc), 'image/svg+xml');
    flash('Exported SVG');
  };
  $('btn-ttf').onclick = function () {
    try {
      var font = window.GlyphFont.buildTrueType(store.doc);
      IO.download((store.doc.glyph.name || 'glyph') + '.ttf', font.bytes, 'font/ttf');
      flash('Exported TTF (' + font.bytes.length + ' bytes, ' + font.report.quads +
            ' quads, max error ' + Math.round(font.report.maxBound * 100) / 100 + ' u)');
    } catch (e) { flash('TTF export failed: ' + e.message, true); }
  };
  $('btn-import-svg').onclick = function () { $('svg-input').click(); };
  /** Replace the glyph outline with SVG path data (undoable). */
  function importSVG(text, name) {
    try {
      var contours = IO.parseSVGPath(IO.svgPathData(text), store.doc.ascender);
      var doc = S.clone(store.doc);
      doc.glyph.contours = contours;
      IO.validate(doc);
      store.replaceDocument(doc);
      flash('Imported ' + contours.length + ' contour' + (contours.length === 1 ? '' : 's') + ' from ' + name);
    } catch (err) { flash('Could not import ' + name + ': ' + err.message, true); }
  }
  window.glyphsmith.importSVG = importSVG;
  $('svg-input').onchange = function (e) {
    var f = e.target.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () { importSVG(String(reader.result), f.name); };
    reader.readAsText(f);
    e.target.value = '';
  };
  $('btn-load').onclick = function () { $('file-input').click(); };
  $('file-input').onchange = function (e) {
    var f = e.target.files[0];
    if (!f) return;
    IO.readFile(f).then(function (doc) {
      store.replaceDocument(doc);
      flash('Loaded ' + f.name);
    }, function (err) { flash('Could not load ' + f.name + ': ' + err.message, true); });
    e.target.value = '';
  };

  /* ----- preview controls ----- */
  $('preview-text').addEventListener('input', function (e) { preview.text = e.target.value; preview.render(); });
  $('preview-size').addEventListener('input', function (e) {
    preview.size = Number(e.target.value);
    $('preview-size-label').textContent = e.target.value + 'px';
    preview.render();
  });
  $('preview-stamp').addEventListener('change', function (e) { preview.stampAll = e.target.checked; preview.render(); });
  $('preview-dark').addEventListener('change', function (e) { preview.dark = e.target.checked; preview.render(); });

  /* ----- inspector ----- */
  function bindNumber(id, get, set) {
    var el = $(id);
    el.addEventListener('change', function () {
      var v = S.parseNumberField(el.value);
      if (v === null) { el.value = get(); return; }
      store.checkpoint();
      set(v);
      store.emit('inspector');
    });
    return el;
  }
  bindNumber('glyph-advance', function () { return store.doc.glyph.advanceWidth; },
    function (v) { store.doc.glyph.advanceWidth = Math.max(0, Math.round(v)); });
  bindNumber('pt-x', function () { var s = store.selection[0]; return s ? store.point(s).x : ''; },
    function (v) { var s = store.selection[0]; if (s) store.point(s).x = v; });
  bindNumber('pt-y', function () { var s = store.selection[0]; return s ? store.point(s).y : ''; },
    function (v) { var s = store.selection[0]; if (s) store.point(s).y = v; });
  $('glyph-char').addEventListener('change', function (e) {
    var ch = S.firstChar(e.target.value.trim());
    if (!ch) { e.target.value = store.doc.glyph.unicode; return; }
    store.checkpoint();
    store.doc.glyph.unicode = ch;
    store.doc.glyph.name = ch;
    store.emit('inspector');
  });

  function fmt(v) { return Math.round(v * 10) / 10; }

  function updatePanels(reason) {
    var doc = store.doc, g = doc.glyph;
    var nPts = 0, nOn = 0;
    g.contours.forEach(function (c) {
      nPts += c.points.length;
      c.points.forEach(function (p) { if (p.type === 'on') nOn++; });
    });
    if (reason !== 'cursor') {
      var box = G.glyphBBox(g);
      var len = g.contours.reduce(function (s, c) { return s + G.contourLength(c, 0.5); }, 0);
      $('info-contours').textContent = g.contours.length;
      $('info-points').textContent = nOn + ' on / ' + (nPts - nOn) + ' off';
      $('info-bbox').textContent = isFinite(box.minX)
        ? fmt(box.minX) + ', ' + fmt(box.minY) + ' \u2192 ' + fmt(box.maxX) + ', ' + fmt(box.maxY) : '\u2014';
      $('info-length').textContent = fmt(len) + ' u';
      var tt = window.GlyphFont.glyphToTrueType(g, 1);
      $('info-truetype').textContent = tt.quads + ' quads, \u2264 ' + Math.round(tt.maxBound * 1000) / 1000 + ' u';
      $('glyph-advance').value = g.advanceWidth;
      $('glyph-char').value = g.unicode || g.name;
      var sel = store.selection[0];
      $('pt-x').disabled = $('pt-y').disabled = !sel;
      $('pt-x').value = sel ? store.point(sel).x : '';
      $('pt-y').value = sel ? store.point(sel).y : '';
      $('info-selection').textContent = store.selection.length
        ? store.selection.length + ' selected' + (sel ? ' (' + store.point(sel).type + '-curve)' : '') : 'none';
      $('btn-undo').disabled = !store.canUndo();
      $('btn-redo').disabled = !store.canRedo();
      Array.prototype.forEach.call(toolButtons, function (b) {
        b.classList.toggle('active', b.getAttribute('data-tool') === store.tool);
      });
    }
    var c = editor.cursorFont;
    $('info-cursor').textContent = c ? Math.round(c.x) + ', ' + Math.round(c.y) : '\u2014';
    $('info-zoom').textContent = Math.round(store.view.scale * 100) + '%';
  }

  var saveTimer = null;
  store.subscribe(function (reason) {
    updatePanels(reason);
    if (reason === 'cursor' || reason === 'view' || reason === 'select' || reason === 'tool' || reason === 'drag') return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { IO.autosave(store.doc); }, 300);
  });

  editor.setTool('select');
  updatePanels('init');
  if (restored) flash('Restored your last session from local storage');
})();
