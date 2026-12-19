/*
 * Glyphsmith I/O: .glyphsmith JSON serialisation with validation, SVG export,
 * browser download/upload helpers and localStorage autosave.
 *
 * serialize/parse/toSVG are DOM-free and exported for Node tests; the
 * download/upload helpers only run in the browser.
 */
(function (root) {
  'use strict';

  var Geometry = (typeof module !== 'undefined' && module.exports)
    ? require('./geometry.js') : root.Geometry;

  var AUTOSAVE_KEY = 'glyphsmith.autosave.v1';

  function GlyphError(message) {
    this.name = 'GlyphError';
    this.message = message;
    this.stack = (new Error(message)).stack;
  }
  GlyphError.prototype = Object.create(Error.prototype);
  GlyphError.prototype.constructor = GlyphError;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** Pretty JSON with one point per line, small enough to diff by hand. */
  function serialize(doc) {
    validate(doc);
    var copy = JSON.parse(JSON.stringify(doc));
    var text = JSON.stringify(copy, null, 2);
    // Collapse {"x":..,"y":..,"type":..} objects onto one line.
    return text.replace(/\{\s*"x": ([^,]+),\s*"y": ([^,]+),\s*"type": "(on|off)"(,\s*"smooth": (true|false))?\s*\}/g,
      function (_, x, y, type, sm, smv) {
        return '{ "x": ' + x + ', "y": ' + y + ', "type": "' + type + '"' + (sm ? ', "smooth": ' + smv : '') + ' }';
      }) + '\n';
  }

  /** Throws GlyphError describing the first problem found. */
  function validate(doc) {
    if (!doc || typeof doc !== 'object') throw new GlyphError('document must be an object');
    if (doc.format !== 'glyphsmith') throw new GlyphError('not a .glyphsmith file (format field missing)');
    if (doc.version !== 1) throw new GlyphError('unsupported version ' + doc.version);
    ['unitsPerEm', 'ascender', 'descender', 'xHeight'].forEach(function (k) {
      if (!isNum(doc[k])) throw new GlyphError(k + ' must be a number');
    });
    if (doc.capHeight !== undefined && !isNum(doc.capHeight)) throw new GlyphError('capHeight must be a number');
    if (doc.unitsPerEm < 16 || doc.unitsPerEm > 16384) {
      throw new GlyphError('unitsPerEm must be between 16 and 16384 (got ' + doc.unitsPerEm + ')');
    }
    if (doc.ascender <= doc.descender) {
      throw new GlyphError('ascender (' + doc.ascender + ') must be above descender (' + doc.descender + ')');
    }
    var g = doc.glyph;
    if (!g || typeof g !== 'object') throw new GlyphError('glyph missing');
    if (typeof g.name !== 'string' || !g.name) throw new GlyphError('glyph.name must be a non-empty string');
    if (g.unicode !== undefined && (typeof g.unicode !== 'string' || Array.from(g.unicode).length !== 1)) {
      throw new GlyphError('glyph.unicode must be a single character');
    }
    if (!isNum(g.advanceWidth) || g.advanceWidth < 0) throw new GlyphError('glyph.advanceWidth must be >= 0');
    if (!Array.isArray(g.contours)) throw new GlyphError('glyph.contours must be an array');
    g.contours.forEach(function (c, ci) {
      if (!c || !Array.isArray(c.points)) throw new GlyphError('contour ' + ci + ' has no points array');
      var ons = 0;
      c.points.forEach(function (p, pi) {
        if (!p || !isNum(p.x) || !isNum(p.y)) {
          throw new GlyphError('contour ' + ci + ' point ' + pi + ' needs numeric x and y');
        }
        if (p.type !== 'on' && p.type !== 'off') {
          throw new GlyphError('contour ' + ci + ' point ' + pi + ' type must be "on" or "off"');
        }
        if (p.smooth !== undefined && typeof p.smooth !== 'boolean') {
          throw new GlyphError('contour ' + ci + ' point ' + pi + ' smooth must be true or false');
        }
        if (p.type === 'on') ons++;
      });
      if (c.points.length && ons === 0) throw new GlyphError('contour ' + ci + ' has no on-curve points');
    });
    return true;
  }

  /** Parse and validate .glyphsmith text; fills optional fields with defaults. */
  function parse(text) {
    var doc;
    try { doc = JSON.parse(text); } catch (e) { throw new GlyphError('invalid JSON: ' + e.message); }
    if (doc && typeof doc === 'object' && doc.glyph && typeof doc.glyph === 'object') {
      if (doc.capHeight === undefined) doc.capHeight = 700;
      var cs = doc.glyph.contours === undefined ? [] : doc.glyph.contours;
      if (Array.isArray(cs)) {
        doc.glyph.contours = cs.map(function (c) {
          // Leave malformed entries alone so validate() reports them by index.
          if (!c || typeof c !== 'object') return c;
          return { closed: c.closed !== false, points: c.points };
        });
      }
      if (doc.glyph.unicode === undefined) doc.glyph.unicode = doc.glyph.name;
    }
    validate(doc);
    return doc;
  }

  /** Standalone SVG of the glyph, sized to the em box and advance width. */
  function toSVG(doc) {
    var height = doc.ascender - doc.descender;
    var d = Geometry.glyphToPathData(doc.glyph, doc.ascender);
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + doc.glyph.advanceWidth + ' ' +
      height + '" width="' + doc.glyph.advanceWidth + '" height="' + height + '">\n' +
      '  <path fill="#111" fill-rule="nonzero" d="' + d + '"/>\n</svg>\n';
  }

  /**
   * Parse SVG path data into glyph contours. SVG y points down, so font
   * y = ascender - svg y (the inverse of toSVG). Supports M L H V C S Q T Z
   * in absolute and relative forms; arcs are rejected with a GlyphError.
   * Quadratic commands keep their single handle.
   */
  function parseSVGPath(d, ascender) {
    var tokens = String(d).match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || [];
    var i = 0, contours = [], cur = null, x = 0, y = 0, sx = 0, sy = 0;
    var cmd = null, lastCtrl = null, lastCmd = '';
    function num() {
      if (i >= tokens.length || /[a-zA-Z]/.test(tokens[i])) {
        throw new GlyphError('SVG path: missing number after ' + cmd);
      }
      return Number(tokens[i++]);
    }
    function push(px, py, type) { cur.points.push({ x: round2(px), y: round2(ascender - py), type: type }); }
    function finish(closed) {
      if (!cur) return;
      var pts = cur.points;
      if (closed && pts.length > 1) {
        var a = pts[0], b = pts[pts.length - 1];
        if (b.type === 'on' && a.x === b.x && a.y === b.y) pts.pop();
      }
      cur.closed = closed;
      if (pts.length) contours.push(cur);
      cur = null;
    }
    while (i < tokens.length) {
      if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
      else if (cmd === null) throw new GlyphError('SVG path must start with a command');
      var rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
      var ox = rel ? x : 0, oy = rel ? y : 0;
      if (C === 'Z') {
        finish(true);
        x = sx; y = sy; lastCtrl = null; lastCmd = 'Z';
        continue;
      }
      if (C === 'A') throw new GlyphError('SVG path: arcs (A) are not supported; convert them to curves first');
      if (C === 'M') {
        finish(false);
        x = ox + num(); y = oy + num(); sx = x; sy = y;
        cur = { closed: false, points: [] };
        push(x, y, 'on');
        cmd = rel ? 'l' : 'L';          // further pairs are implicit lines
        lastCtrl = null; lastCmd = 'M';
        continue;
      }
      if (!cur) { cur = { closed: false, points: [] }; push(x, y, 'on'); sx = x; sy = y; }
      if (C === 'L') { x = ox + num(); y = oy + num(); push(x, y, 'on'); lastCtrl = null; }
      else if (C === 'H') { x = ox + num(); push(x, y, 'on'); lastCtrl = null; }
      else if (C === 'V') { y = oy + num(); push(x, y, 'on'); lastCtrl = null; }
      else if (C === 'C' || C === 'S') {
        var c1x, c1y;
        if (C === 'C') { c1x = ox + num(); c1y = oy + num(); }
        else if (lastCtrl && (lastCmd === 'C' || lastCmd === 'S')) { c1x = 2 * x - lastCtrl.x; c1y = 2 * y - lastCtrl.y; }
        else { c1x = x; c1y = y; }
        var c2x = ox + num(), c2y = oy + num();
        x = ox + num(); y = oy + num();
        push(c1x, c1y, 'off'); push(c2x, c2y, 'off'); push(x, y, 'on');
        lastCtrl = { x: c2x, y: c2y };
      } else if (C === 'Q' || C === 'T') {
        var qx, qy;
        if (C === 'Q') { qx = ox + num(); qy = oy + num(); }
        else if (lastCtrl && (lastCmd === 'Q' || lastCmd === 'T')) { qx = 2 * x - lastCtrl.x; qy = 2 * y - lastCtrl.y; }
        else { qx = x; qy = y; }
        x = ox + num(); y = oy + num();
        push(qx, qy, 'off'); push(x, y, 'on');
        lastCtrl = { x: qx, y: qy };
      } else throw new GlyphError('SVG path: unknown command ' + cmd);
      lastCmd = C;
    }
    finish(false);
    return contours;
  }

  /** All path d attributes in an SVG document, joined (no DOM needed). */
  function svgPathData(svgText) {
    var out = [], re = /<path\b[^>]*?\sd\s*=\s*("([^"]*)"|'([^']*)')/gi, m;
    while ((m = re.exec(svgText))) out.push(m[2] !== undefined ? m[2] : m[3]);
    if (!out.length) throw new GlyphError('no <path d="..."> found in the SVG');
    return out.join(' ');
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 0);
  }

  /** Read a File chosen in an <input type=file>; resolves to a parsed document. */
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        try { resolve(parse(String(reader.result))); } catch (e) { reject(e); }
      };
      reader.onerror = function () { reject(new GlyphError('could not read file')); };
      reader.readAsText(file);
    });
  }

  function autosave(doc) {
    try { root.localStorage.setItem(AUTOSAVE_KEY, serialize(doc)); } catch (e) { /* private mode */ }
  }

  function loadAutosave() {
    try {
      var text = root.localStorage.getItem(AUTOSAVE_KEY);
      return text ? parse(text) : null;
    } catch (e) { return null; }
  }

  function clearAutosave() {
    try { root.localStorage.removeItem(AUTOSAVE_KEY); } catch (e) { /* ignore */ }
  }

  var GlyphIO = {
    GlyphError: GlyphError, serialize: serialize, parse: parse, validate: validate,
    toSVG: toSVG, parseSVGPath: parseSVGPath, svgPathData: svgPathData, download: download, readFile: readFile,
    autosave: autosave, loadAutosave: loadAutosave, clearAutosave: clearAutosave
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GlyphIO;
  else root.GlyphIO = GlyphIO;
})(typeof window !== 'undefined' ? window : this);
