# Glyphsmith

**In-browser Bézier glyph outline editor with live text preview.**

Glyphsmith is a small type-design tool that runs in the browser with plain
HTML, CSS and JavaScript: no dependencies, no build step, no framework. You
edit a glyph's outline as on-curve points and off-curve Bézier handles on a
zoomable canvas, and a preview panel stamps the glyph into a sample word (and a
size waterfall) as you drag. The editor opens with a stylized single-storey
**"a"** so there is something to work on straight away.

The geometry, document state and file I/O modules have no DOM dependencies,
so the same files run in the browser and under Node for testing.

## The hard system

The core engine is the **exact Bézier geometry kernel**
(`js/geometry.js`): cubic point-at-t, derivatives and unit tangents,
de Casteljau splits, adaptive arc-length flattening, exact bounding boxes
from derivative roots, arc-length-to-t inversion and nearest-point
projection, all operating on glyph contours in font units.

The hard problem it must get right: **curve math that is exact to
tolerance**, because every other module consumes it — splitting a segment
with the Add tool must not change the shape, the flatten-to-polyline path
must stay inside a stated deviation for rendering, bounding boxes must find
interior extrema or hit-testing and metrics are wrong, and all of it is the
foundation for real OpenType export (roadmap).

**How it is scored** — `node tests/geometry.test.js` (17 tests, all
passing, plus 10 state/I-O tests in `node tests/state_io.test.js`; measured
2026-12-18, Node 24, suite runs in ~0.2s). The kernel is verified against
*analytic* values, not golden files. The tolerances actually asserted:

| property | asserted against | tolerance |
| --- | --- | --- |
| straight cubic length | chord `hypot(30,60)` | `1e-9` |
| quarter-circle cubic length | `pi/2 * r` (kappa 0.5522847498...) | `0.05%` relative |
| arc length additivity across a de Casteljau split | whole | `1e-3` |
| flattening deviation | 201 true-curve samples vs polyline | `<= 0.25` font units |
| bounding-box extrema | 10,001-point sampled reference | `1e-3` |
| unit tangent at coincident control points | exact axis | `1e-6` |
| nearest-point projection | analytic foot of the arch | `1e-4` (t), `1e-3` (distance) |
| point-at-t vs de Casteljau split | each other | exact (deep equality on endpoints) |

**Scale:** the shipped default "a" is 2 contours / 36 points / 16
segments; a full-glyph flatten at 0.25-unit tolerance produces 208
polyline points and takes **0.115 ms measured** (Node 24, 1000-run
average), i.e. ~145 glyph-flattens per 60fps frame — so outlines with
dozens of control points redraw interactively at 60fps with two orders of
magnitude of headroom. That is the current measured point, verified in
Node; in-browser frame-rate profiling is not instrumented yet.

## Features implemented

- **Outline editing** (`js/editor.js`)
  - On-curve points (squares) and off-curve handles (circles) with handle lines
  - Click, shift-click and marquee selection; Cmd/Ctrl+A selects everything
  - Cmd/Ctrl+C, X and V copy, cut and paste the contours touched by the
    selection (each paste lands a further 20 units right and down);
    Cmd/Ctrl+D duplicates them in one step
  - Drag to move. Dragging an on-curve point carries its handles along.
    Snap to whole font units (toggle **Snap**).
  - **Add** tool: click a segment to split it at that spot (cubics are split
    exactly with de Casteljau, so the shape doesn't change); click empty
    space to draw a new contour, then click its first point (or press Esc) to
    close it
  - Double-click a segment to switch it between a straight line and a curve
  - **Smooth** (S) marks the selected on-curve points as smooth (drawn as
    round dots) and swings their handles onto one line, keeping each
    handle's length; pressing it again makes them corners. Next to a
    straight segment the handle lines up with the line. Dragging or nudging
    one handle of a smooth point swings the opposite handle so the join
    stays smooth. Saved as `"smooth": true` on the point
  - Delete/Backspace removes points along with their handles; a contour left
    with fewer than two on-curve points is removed
  - **Flip H** / **Flip V** mirror the selected points (with their
    handles), or the whole glyph when nothing is selected, across the
    centre of their bounding box; fully mirrored contours are reversed too
    so the fill stays correct
  - **Reverse** flips the direction of the selected contours (all of them
    when nothing is selected); **Fix directions** finds each contour's
    nesting depth and makes outer contours clockwise and counters
    counter-clockwise, the orientation non-zero filling and TrueType expect
  - Arrow keys nudge by 1 unit (Shift: 10); a run of nudges on the same
    selection is a single undo step
  - Undo/redo (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z or Ctrl+Y) of up to 200 steps
  - Pan (H tool, Space-drag, or middle/right-drag) and zoom around the cursor
    with the mouse wheel; **Fit** (F) frames the em box
  - Touch and stylus: the editor uses pointer events, so a pen or finger
    selects and drags like the mouse (with a doubled hit radius for
    fingers), and two fingers pinch-zoom and pan
  - Metric lines (ascender, cap height, x-height, baseline, descender), the
    advance-width box and a unit grid
- **Geometry** (`js/geometry.js`): cubic point-at-t, derivative and unit
  tangent, de Casteljau split, adaptive arc-length flattening with a
  guaranteed tolerance, arc length, exact bounding boxes (derivative roots),
  arc-length to t inversion, nearest point on a segment, contour parsing
  (lines, cubics, quadratic to cubic promotion, closed/open), signed area
  (winding), SVG path export, and cubic-to-quadratic conversion with a
  proven error bound (sqrt(3)/36 times the third difference, cut into the
  fewest equal-t pieces that meet the tolerance)
- **Live preview** (`js/preview.js`): the glyph is drawn wherever its
  character appears in the sample text, and other letters fall back to a
  system serif so you can judge it in context. Options: stamp the glyph for
  every letter, a size slider, dark paper, and a 12/18/24/36 px waterfall.
- **Files** (`js/io.js`): save/open `.glyphsmith` JSON (validated, with clear
  error messages), export SVG, **Import SVG** (replaces the outline with
  the file's `<path d>` data, y flipped at the ascender; M/L/H/V/C/S/Q/T/Z
  absolute and relative, quadratics keep their single handle, arcs are
  refused with a message; importing `samples/a.svg` gives back the default
  "a" exactly), and autosave to `localStorage` so a reload
  keeps your work. **Reset** brings back the default "a" (and you can undo
  the reset).
- **Inspector**: edit the glyph's character and advance width, type exact
  x/y values for the selected point, and read the contour/point counts,
  bounding box, total outline length, cursor position and zoom. The
  **TrueType** line shows how many quadratic segments the outline needs at a
  1-unit tolerance and the worst proven curve error (the default "a": 15
  quads, at most 0.68 units).
- **TrueType conversion** (`js/font.js`): cubic segments become quadratics
  via `cubicToQuadratics`, single-handle segments stay quadratic, coordinates
  are rounded to integers, implied on-curve points (exact midpoints of two
  handles) are dropped and open contours are closed. `buildTrueType(doc)`
  assembles a complete, deterministic `.ttf` (`head`, `hhea`, `maxp`,
  `OS/2`, `hmtx`, `cmap` formats 4 and 12, `loca`, `glyf`, `name`, `post`)
  holding `.notdef`, space and the glyph; the default "a" is 952 bytes.
  Tests re-read it with an independent sfnt parser, and Chrome's font
  sanitizer loads it through the `FontFace` API (advance 560, space 260).

## Requirements

- Any modern browser (Chrome, Safari, Firefox, Edge)
- Python 3 (or any static file server) to serve the folder
- Node.js (only for running the tests; tested with Node 24)

## Running it

The page loads its scripts with relative paths, so serve the repository root
over HTTP:

```
python3 -m http.server 8000
```

Then open **http://localhost:8000/** in your browser.

### Quick tour

1. Drag a white square on the bowl of the "a" and watch both preview lines
   update.
2. Press **P** (Add) and click on the curve of the counter to insert a point
   with new handles. Press **Cmd/Ctrl+Z** to undo it.
3. Double-click a straight segment (the stem's right edge) to turn it into a
   curve, and pull its handles.
4. Type a new word in **Text**, or tick **Stamp glyph for every letter**.
5. **Save** downloads `a.glyphsmith`, and **Open** loads it back. **SVG**
   exports the outline.

## File format

`.glyphsmith` files are JSON in font units (1000 per em, y up, baseline at 0).
`samples/a.glyphsmith` is the default document:

```json
{
  "format": "glyphsmith",
  "version": 1,
  "unitsPerEm": 1000,
  "ascender": 750,
  "descender": -250,
  "xHeight": 500,
  "capHeight": 700,
  "glyph": {
    "name": "a",
    "unicode": "a",
    "advanceWidth": 560,
    "contours": [
      {
        "closed": true,
        "points": [
          { "x": 470, "y": 500, "type": "on" },
          { "x": 470, "y": 90, "type": "on" },
          { "x": 470, "y": 40, "type": "off" },
          { "x": 490, "y": 20, "type": "off" },
          { "x": 530, "y": 20, "type": "on" }
        ]
      }
    ]
  }
}
```

(The excerpt above is shortened. The real file has the full outer contour and
the counter.) Between two on-curve points there can be zero off-curve points
(a line), one (a quadratic, drawn as the equivalent cubic) or two (a cubic).
Outer contours run clockwise and counters counter-clockwise, and the glyph is
filled with the non-zero rule. `samples/a.svg` is the SVG export of the same
glyph, and `samples/a.ttf` is its TrueType export, regenerated with:

```
node -e "require('fs').writeFileSync('samples/a.ttf', require('./js/font.js').buildTrueType(require('./js/state.js').defaultDocument()).bytes)"
```

## Tests

The geometry and state/I/O modules are plain scripts that also export
themselves with a `typeof module` guard, so Node can `require` them directly:

```
$ node tests/geometry.test.js
geometry.js
  ok   cubicPoint hits endpoints at t=0 and t=1
  ok   cubicPoint midpoint of the arch is (50, 75)
  ok   cubicPoint agrees with de Casteljau split point
  ok   derivative at ends equals 3*(p1-p0) and 3*(p3-p2)
  ok   unit tangent: arch top is horizontal, quarter circle tangent is perpendicular to radius
  ok   tangent survives coincident control points
  ok   length of a straight cubic equals its chord
  ok   quarter-circle cubic length is pi/2 * r within 0.05%
  ok   length is additive across a split
  ok   flattening stays within tolerance of the true curve
  ok   finer tolerance gives more points
  ok   cubicBBox finds interior extrema exactly
  ok   contourSegments: lines, cubics, quadratic promotion, closing segment
  ok   tAtLength inverts arc length
  ok   nearestOnSegment projects onto the curve
  ok   default "a": two contours, opposite winding, sensible bbox
  ok   glyphToPathData emits M/L/C/Z with flipped y

17 passed, 0 failed
```

```
$ node tests/state_io.test.js
state.js + io.js
  ok   serialize/parse round-trips the default document
  ok   parse rejects malformed documents with a clear message
  ok   parse fills optional fields
  ok   toSVG produces a standalone svg path
  ok   undo/redo restores exact snapshots
  ok   new checkpoint clears redo; no-op checkpoints are discarded
  ok   dragging an on-curve point carries its handles
  ok   deleting an on-curve point removes its handles and keeps the contour valid
  ok   deleting most of a contour removes it
  ok   normalizeOffRuns keeps at most two handles between on-curve points

10 passed, 0 failed
```

```
$ node tests/font.test.js
font.js
  ok   default "a" converts to integer quadratic contours within budget
  ok   implied on-curve points are dropped and restored
  ok   open contours are closed and lines stay on-curve only
  ok   tighter tolerance gives more quadratics

4 passed, 0 failed
```

Each script exits non-zero if any test fails.

## Library usage (Node or browser)

```js
const G = require('./js/geometry.js');   // window.Geometry in the browser

const p = [{x: 0, y: 0}, {x: 0, y: 100}, {x: 100, y: 100}, {x: 100, y: 0}];
G.cubicPoint(p[0], p[1], p[2], p[3], 0.5);   // { x: 50, y: 75 }
G.cubicBBox(p[0], p[1], p[2], p[3]);         // { minX: 0, minY: 0, maxX: 100, maxY: 75 }
G.cubicLength(p[0], p[1], p[2], p[3]);       // about 200
G.flattenCubic(p[0], p[1], p[2], p[3], 0.25); // polyline within 0.25 units
G.cubicToQuadratics(p[0], p[1], p[2], p[3], 1);
// 3 quadratics, controls (1.85, 50) (50, 83.33) (98.15, 50), each within
// 0.356 units of the cubic (proven bound, compared at equal t)
```

## Project layout

```
index.html          app shell (toolbar, editor canvas, side panels)
css/style.css       dark UI theme
js/geometry.js      Bézier + contour math (Node-importable)
js/state.js         document model, default "a", selection, undo/redo (Node-importable)
js/io.js            .glyphsmith JSON, validation, SVG export, autosave (Node-importable)
js/font.js          TrueType quadratic contours (Node-importable)
js/editor.js        canvas rendering and interaction
js/preview.js       sample-word and waterfall preview
js/app.js           wires toolbar, inspector and panels together
samples/            a.glyphsmith and a.svg (the default glyph)
tests/              Node test scripts
```

## Roadmap

Most future milestones stay on the geometry kernel, since every feature
sits on it:

- **OpenType/TrueType export**: cubic-to-quadratic conversion with a
  bounded-approximation-error guarantee, `glyf` table assembly, and round-trip
  tests that re-parse the generated font — the kernel's graduation exam.
- **Remove-overlap**: contour booleans (union with the non-zero winding
  rule), the hardest piece of geometry still missing, with correctness tests
  against known results.
- **Cubic-to-quadratic error budget**: extend the flattening-tolerance
  machinery to quantify and report the worst-case deviation of a converted
  outline.
- Smooth vs. corner points with handle symmetry constraints
- Multiple glyphs per document with kerning pairs in the preview
- Component glyphs and anchors for diacritics
- Pen-tool handle dragging while drawing new contours (currently new
  contours start as straight segments and are curved with a double-click)

## License

Released under the MIT License. See [LICENSE](LICENSE).
