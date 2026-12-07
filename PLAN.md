# Box Designer — Implementation Plan

A browser-based parametric box generator for 3D printing. You change parameters in a side panel, a live 3D preview updates, and you export a print-ready, watertight STL or 3MF.

The headline feature is **independent wall heights**. Each wall can have its own height (or a sloped start→end height), so you can make "scoop front" boxes like the reference image: tall back, short front, side walls and dividers sloping between them.

---

## 1. Goals & non-goals

**Goals (v1)**
- Rectangular box with rounded vertical corners
- Parameters: dimensions (inner or outer), wall thickness, floor thickness, corner radius, rim style, bottom chamfer
- Per-wall heights, flat or sloped, with smooth transitions around corners
- Dividers on X and Y. Count or explicit positions, thickness, and a height mode (follow walls / fixed / % of wall)
- Live 3D preview (orbit, section view, dimensions)
- Export watertight manifold **STL** (binary) and **3MF** (mm units)
- Presets, save/load JSON, shareable URL
- Runs 100% client-side (static hosting, no backend)

**Non-goals (v1)** — see Phase 4: lids, Gridfinity bases, stacking lips, label slots, removable/slotted dividers, STEP export.

---

## 2. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Build | **Vite + TypeScript** | Fast, simple static output |
| UI | **React 19** | Panel + viewer composition |
| State | **Zustand** (+ `persist`) | Small, easy undo/redo via history middleware |
| Validation | **Zod** | One schema → types, defaults, clamping, URL/JSON parsing |
| 3D viewer | **three.js** via **@react-three/fiber** + **@react-three/drei** | OrbitControls, Grid, GizmoHelper, Html labels |
| Geometry kernel | **manifold-3d** (WASM) | Fast, robust booleans that always produce manifold (watertight) meshes, which matters for slicers |
| Off-main-thread | **Web Worker** + **Comlink** | Geometry rebuild never blocks UI |
| Export | Custom binary STL writer; 3MF via **fflate** (zip) + XML | Both are tiny formats; no heavy deps |
| UI components | Radix primitives / shadcn-style, Tailwind | Sliders, number inputs, accordions, tabs |
| Tests | **Vitest** (geometry), **Playwright** (smoke/E2E) | |

> Alternatives considered: OpenSCAD-WASM (slow rebuilds, string-generated code) and JSCAD (slower booleans, weaker manifold guarantees). Manifold, plus a custom sweep for the walls, gives sub-100 ms rebuilds for typical boxes.

---

## 3. Coordinate system & conventions

- Units: **millimetres** everywhere.
- **Z up**. Origin at the **bottom-centre** of the box footprint.
- **Front = −Y**, Back = +Y, Left = −X, Right = +X.
- Perimeter parameter `s` runs **counter-clockwise from the front-left corner tangent point**: front wall → front-right corner arc → right wall → back-right arc → back wall → back-left arc → left wall → front-left arc. `s ∈ [0, P)` where `P` is the perimeter length.

---

## 4. Parameter model

Defined once in `src/model/schema.ts` with Zod. Everything below has a default and a min/max.

```ts
type BoxParams = {
  // Footprint
  dimensionMode: 'outer' | 'inner';
  width: number;            // X, mm
  depth: number;            // Y, mm
  wallThickness: number;    // mm (suggest multiples of nozzle width)
  floorThickness: number;   // mm
  cornerRadius: number;     // outer vertical corner radius, mm
  bottomChamfer: number;    // mm, outer bottom edge (helps elephant's foot); 0 = off
  innerFloorFillet: number; // mm, fillet between floor and inner walls; 0 = off (Phase 3)

  // Wall heights (the special feature)
  walls: {
    front: WallHeight;
    right: WallHeight;
    back:  WallHeight;
    left:  WallHeight;
  };
  cornerTransition: 'linear' | 'smooth' | 'step'; // how height changes across a corner arc

  // Rim
  rim: {
    style: 'flat' | 'rounded' | 'chamfer' | 'bead'; // 'bead' = the rolled lip in the reference image
    size: number;           // radius / chamfer size / bead diameter, mm
  };

  // Dividers
  dividers: {
    x: DividerSet;          // dividers running front↔back, positioned along X
    y: DividerSet;          // dividers running left↔right, positioned along Y
    thickness: number;
    heightMode: 'follow' | 'fixed' | 'percent';
    heightValue: number;    // mm for 'fixed', % for 'percent'
    followOffset: number;   // mm below the wall line when 'follow' (0 = flush)
    rimStyleMatchesWalls: boolean;
  };

  // Print helpers
  printer: { bedX: number; bedY: number; bedZ: number; nozzle: number };
};

type WallHeight =
  | { mode: 'flat';  height: number }
  | { mode: 'slope'; start: number; end: number }   // start/end follow the CCW perimeter direction
  | { mode: 'auto' };                               // inherit: slope linearly between neighbours

type DividerSet =
  | { mode: 'count'; count: number }                // evenly spaced
  | { mode: 'positions'; positions: number[] };     // mm from inner left/front, user-dragged
```

**The reference image** maps to: `front: flat 40`, `back: flat 90`, `left: auto`, `right: auto`, `rim: bead`, one X-divider with `heightMode: follow`.

### Derived values (`src/model/derive.ts`)
A pure function turns `BoxParams` into `Derived`, with all clamping in one place:
- `outerW/outerD`, `innerW/innerD` (from `dimensionMode`)
- `rOuter = clamp(cornerRadius, 0, min(outerW, outerD)/2)`
- `rInner = max(0, rOuter − wallThickness)` (inner corner becomes sharp when r < t)
- Resolved **corner heights** (see §5.2)
- Divider absolute positions
- A list of **warnings** (not errors), e.g. "wall < 2× nozzle", "exceeds bed size", "rim size > wall thickness, clamped", "slope steeper than 60°, rim may sag", "wall height < floor thickness".

---

## 5. Geometry engine (the core)

Everything lives in `src/geometry/`, is pure TypeScript, has no React, and runs inside the worker.

### 5.1 Perimeter path (`path.ts`)
- `roundedRectPath(w, d, r)` → an ordered list of segments (4 lines + 4 arcs) with arc-length bookkeeping.
- `samplePath(path, opts)` → points `{x, y, nx, ny, s, wallId, isCorner}` with the outward normal at each point.
  - Lines: sample at the ends, plus extra points wherever the height function has a breakpoint.
  - Arcs: adaptive segment count (`max(8, r·π/2 / 0.5mm)`), capped for performance.
- Inner path = same parameterisation offset by `−wallThickness` along the normal. Keep **identical sample counts** for outer and inner so they can be stitched into quads.

### 5.2 Height function (`heights.ts`)
Resolve the 4 walls into a single function **`h(s)`**, the rim height at perimeter position `s`.

1. **Resolve each wall's endpoint heights**
   - `flat h` → `(h, h)`
   - `slope a b` → `(a, b)`
   - `auto` → `(end height of previous wall, start height of next wall)`. Two adjacent `auto` walls make an ill-posed case: fall back to the average of the defined walls and emit a warning.
2. **Corner arcs** blend from wall A's end height to wall B's start height:
   - `linear` in arc length
   - `smooth` = smoothstep, which gives a tangent-continuous rim (looks best with sloped sides)
   - `step` = vertical step at the arc midpoint. Insert two samples at the same `s` to get a crisp vertical face.
3. Export `h(s)` plus a breakpoint list so `samplePath` places vertices exactly at slope changes.

**Interior height field `H(x, y)`** (used for dividers in `follow` mode). For a divider spanning between two walls, its top is the straight line between the heights where its two ends meet those walls: sample `h(s)` at the divider's two wall contact points and interpolate linearly along the divider. That is exactly what the reference image shows.

### 5.3 Wall shell by sweep (`shell.ts`)
**Key design decision:** don't model the shell as "box minus box, then cut with a plane". Several planes per wall plus corner transitions make boolean cutting fragile and slow. Instead, **sweep a 2D wall cross-section along the perimeter with a variable height**. That builds a manifold mesh directly.

Cross-section at each sample (in local `(n, z)` coords, `n` = outward normal offset):
```
 rim profile (depends on rim.style), top at z = h(s)
   ┌──╮        flat:    square top
   │  │        rounded: semicircle of radius t/2 (or rim.size)
   │  │        chamfer: 45° bevels inner/outer
   │  │        bead:    wall top + circle of dia rim.size centred on wall
   │  │                 (bead may overhang outwards slightly, as in the image)
   └──┘  z = 0 (or bottomChamfer profile at the outer bottom)
  inner outer
```
- The profile is a closed 2D polygon whose vertices are tagged `bottom` / `top`. `top` vertices are shifted to `h(s) + profileDz`; `bottom` vertices stay at 0.
- Corner arcs: inner and outer points come from the inner and outer paths, so radii differ correctly. Where `rInner = 0` the inner points collapse to the sharp corner. Handle that by emitting the inner corner as a single repeated point and skipping degenerate triangles, or (simpler) by using a tiny `rInner = 0.01`.
- Stitch consecutive profiles into quads → triangles. The loop closes, so the result is a **torus-like closed solid** (genus 1). Validate with `manifold.status() === NoError`.
- **Bottom chamfer:** bake it into the profile (outer bottom vertex moved inward by `c` and up by `c`).
- On steep slopes the profile stays vertical in world Z, so wall thickness is constant horizontally. That is correct for printing.

Why the sweep wins:
- Any `h(s)` is supported, including steps, smooth corners and future per-segment curves
- The rounded/bead rim follows slopes and corners for free, with no fillet booleans
- It is O(samples), one mesh, and needs no boolean for the shell

### 5.4 Floor (`floor.ts`)
- Extrude the **inner** rounded rect (expanded by a small overlap, e.g. +0.01 mm into the walls) from `z = 0` to `floorThickness`.
- With a bottom chamfer: the floor sits inside the walls so it is unaffected; the chamfer lives on the wall profile only.
- Union with the shell via Manifold (`Manifold.union`). The overlap guarantees a clean fused solid.

### 5.5 Dividers (`dividers.ts`)
For each divider:
1. Compute its span. It runs from the inner wall on one side to the inner wall on the other, extending **0.2 mm into each wall** to guarantee fusion. Rounded inner corners mean a divider near a corner meets the arc, not the flat wall. Clip the length using the inner path.
2. Build its **side profile** as a 2D polygon in (along, z): bottom at `floorThickness − overlap`, top following `follow` / `fixed` / `percent`. In `follow` mode, `top(u) = lerp(hA, hB, u) − followOffset`.
3. Extrude by `thickness` and rotate/position it (Manifold `CrossSection.extrude`).
4. Rim style: optionally round the top by intersecting with a swept rounded profile. Phase 3; v1 uses flat tops.
5. Crossing X/Y dividers: union them. Fixed heights may differ, which is fine.
6. Union all dividers with shell + floor.

### 5.6 Assembly & output (`assemble.ts`)
```
buildBox(params) → { mesh: {positions: Float32Array, indices: Uint32Array}, stats, warnings }
  derive → heights → shell (sweep → Manifold.ofMesh)
         → floor → dividers → union all → getMesh()
```
- `stats`: volume (mm³), estimated filament grams (volume × density, PLA 1.24 g/cm³, adjusted for typical infill), bounding box, triangle count.
- Cache per sub-part keyed by a hash of the params that affect it (e.g. changing divider count doesn't rebuild the shell).

### 5.7 Export (`export/`)
- `stl.ts`: binary STL (80-byte header, uint32 count, 50 bytes per triangle), computing face normals.
- `3mf.ts`: `3D/3dmodel.model` XML (unit="millimeter", vertices + triangles) + `[Content_Types].xml` + `_rels/.rels`, zipped with fflate. 3MF is preferred by PrusaSlicer, Bambu and Orca, and keeps units.
- Filename from params, e.g. `box_120x80_h40-90_2div.3mf`.
- Optional: export params JSON alongside.

---

## 6. Worker & performance

- `src/worker/geometry.worker.ts` exposes `build(params)` via Comlink. It initialises the Manifold WASM once.
- Main thread: param changes are **debounced at ~60 ms**. Every build carries a request id, and stale results are dropped.
- Positions/indices are returned as **transferable** ArrayBuffers (zero-copy).
- Budget: < 50 ms for a box with 6 dividers on a mid laptop. Adaptive arc sampling keeps triangle counts low (~5–20k).
- While dragging sliders, use "preview quality" (coarser arcs). Rebuild at full quality on release and on export.

---

## 7. UI / UX

### 7.1 Layout
```
┌──────────────────────────────────────────────────────────────┐
│ Box Designer   [Presets ▾] [Undo][Redo]  [Share] [Export ▾]  │
├───────────────────┬──────────────────────────────────────────┤
│ ▸ Dimensions      │                                          │
│ ▸ Walls & Corners │          3D viewport                     │
│ ▾ Wall heights    │   (orbit, grid = print bed, gizmo)       │
│   [unrolled chart]│                                          │
│ ▸ Rim             │                                          │
│ ▸ Dividers        │                                          │
│   [top-down SVG]  │  [Solid|Wire|Section] [Dims on/off]      │
│ ▸ Printer         │  120×80×90 mm · 38 g · ⚠ 1 warning       │
└───────────────────┴──────────────────────────────────────────┘
```

### 7.2 Controls
- Every numeric param gets a **slider + numeric input** with units, min/max, step, and reset-to-default.
- Inputs accept expressions (`80+2*1.6`); optional.
- Collapsible sections with sensible grouping; "Advanced" toggles hide rarely used params.

### 7.3 Wall-height editor (signature control)
Two linked views:
1. **Per-wall rows**: a mode selector (Flat / Slope / Auto) plus height inputs for Front / Right / Back / Left.
2. **Unrolled perimeter chart (SVG):** the four walls laid out left-to-right with the perimeter `s` on the x-axis and height on the y-axis, with corner arcs shaded. It draws `h(s)` as a line. **Draggable handles** sit at each wall's start/end; dragging a handle on a flat wall turns it into a slope (Shift locks to flat). This makes the "diagonal cut-off" intuitive.
- Quick presets: *Flat*, *Scoop front* (the reference image), *Scoop both ends*, *Diagonal* (one corner high, the opposite corner low), *Tray*.
- Hovering a wall in the panel highlights it in the 3D view.

### 7.4 Divider editor
- Count inputs for X and Y, plus "Evenly spaced" vs "Custom".
- **Top-down SVG** of the inner footprint. Dividers are draggable lines with snap (1 mm, or to equal spacing). Double-click adds one; dragging a divider out of the box deletes it. Cell sizes are labelled in mm.
- Height mode + value + offset.

### 7.5 Viewport
- Print bed grid sized from `printer.bedX/Y`; the box turns red if it exceeds the bed.
- Toggles: solid / wireframe / **section view** (a clipping plane slider along X or Y, useful for checking wall thickness and divider joins).
- Dimension overlay with drei `Html` labels for W/D/max H.
- Camera presets: Iso, Front, Top, Side.
- Material: matte grey like the reference, with soft environment lighting and edge lines (`EdgesGeometry` with a threshold angle) for that CAD look.

### 7.6 Persistence & sharing
- Autosave the current design to localStorage.
- **Share link:** params → compact JSON → base64url in the URL hash (`#p=...`), parsed with the Zod schema on load. Bad or old values fall back to defaults. Include a `version` field for migrations.
- Save/Load `.box.json` files; user presets list.

### 7.7 Accessibility
- All controls are keyboard-operable with labels. Chart handles support arrow keys.
- Warnings are announced via an `aria-live` region.

---

## 8. Project structure

```
box-designer/
├─ index.html
├─ package.json / vite.config.ts / tsconfig.json
├─ src/
│  ├─ main.tsx, App.tsx
│  ├─ model/
│  │  ├─ schema.ts          # Zod schema, defaults, version
│  │  ├─ derive.ts          # clamping, resolved values, warnings
│  │  ├─ presets.ts
│  │  └─ urlState.ts        # hash encode/decode
│  ├─ geometry/             # pure, worker-side, unit-tested
│  │  ├─ path.ts
│  │  ├─ heights.ts
│  │  ├─ profile.ts         # rim cross-section polygons
│  │  ├─ shell.ts           # sweep → mesh
│  │  ├─ floor.ts
│  │  ├─ dividers.ts
│  │  ├─ assemble.ts
│  │  └─ manifold.ts        # WASM init + helpers
│  ├─ export/ stl.ts, threemf.ts
│  ├─ worker/ geometry.worker.ts, client.ts
│  ├─ store/ useBoxStore.ts (zustand + history)
│  ├─ ui/
│  │  ├─ panel/ Section.tsx, NumberField.tsx, DimensionsSection.tsx,
│  │  │        WallHeightsSection.tsx, HeightChart.tsx, RimSection.tsx,
│  │  │        DividersSection.tsx, DividerMap.tsx, PrinterSection.tsx
│  │  ├─ viewer/ Viewport.tsx, BoxMesh.tsx, Bed.tsx, SectionPlane.tsx, DimLabels.tsx
│  │  └─ Toolbar.tsx, StatusBar.tsx, ExportMenu.tsx
│  └─ styles.css
└─ tests/
   ├─ geometry/*.test.ts
   └─ e2e/*.spec.ts
```

---

## 9. Phased delivery

### Phase 0 — Scaffold (½ day)
- Vite + React + TS + Tailwind, ESLint/Prettier, Vitest, Playwright.
- Load manifold-3d in a worker; render a test cube in r3f.
- ✅ Done when: the dev server shows a cube rendered from worker-generated geometry.

### Phase 1 — Core box, uniform height (1–2 days)
- Schema + derive; `path.ts`, sweep `shell.ts` with a **flat** rim, `floor.ts`, union.
- Panel: dimensions, wall/floor thickness, corner radius, single height.
- STL export.
- ✅ Done when: the exported STL opens in a slicer as a single watertight body with correct dimensions (±0.01 mm).

### Phase 2 — Independent wall heights (2 days) ⭐
- `heights.ts`: flat/slope/auto, corner transitions, breakpoint-aware sampling.
- Wall-height section + unrolled chart with drag handles + presets.
- ✅ Done when: the reference-image box can be recreated (front 40, back 90, sides auto) and is still manifold. Tests cover all transition modes.

### Phase 3 — Dividers (2 days)
- Count + positions modes; follow/fixed/percent heights; X/Y crossings; divider-meets-corner-arc clipping.
- Top-down drag editor.
- ✅ Done when: a 3×2 grid of follow-mode dividers in a sloped box unions cleanly; section view shows the fused joins.

### Phase 4 — Polish & print helpers (2 days)
- Rim styles: rounded, chamfer, bead. Bottom chamfer.
- 3MF export, stats (volume/grams), warnings, bed-size check, section view, dimension labels, edge lines.
- Undo/redo, autosave, share URL, JSON save/load, presets.
- ✅ Done when: all export formats import into PrusaSlicer/Orca/Bambu Studio without repair prompts.

### Phase 5 — Stretch features (later, pick as needed)
- **Lid** (friction-fit or slide-in) with a clearance parameter
- **Stacking lip** / nesting
- **Gridfinity** base option (42 mm grid, auto-size dimensions to units)
- **Removable dividers**: wall slots + separate divider parts with clearance, exported as multi-object 3MF
- **Finger scoops** (curved floor-to-front-wall fillet per compartment, great for small parts)
- **Label slot / embossed text** on a wall (Manifold + font outlines via opentype.js)
- **Inner floor fillet**, rounded divider tops
- Per-compartment floor height
- Wall cut-outs (finger notch in the front wall, honeycomb pattern)
- PWA/offline install

---

## 10. Testing strategy

**Geometry unit tests (Vitest, run in Node with manifold-3d):**
- **Manifoldness:** every preset and a randomised param fuzz (≈200 seeds within schema bounds) must yield `status == NoError` and genus 0 after floor union (box = sphere-topology solid with a cavity opening at top).
- **Bounding box** equals the expected outer dims and max height (tolerance 1e-3, accounting for bead overhang).
- **Height sampling:** raycast down at points along the outer perimeter; the hit z equals `h(s)` (minus the rim profile offset).
- **Volume sanity:** for a flat box, volume ≈ analytic formula for a rounded-rect shell + floor (within 0.5% given arc tessellation).
- **Clamping:** radius > half width, thickness > half width, and negative values are all clamped, with warnings emitted rather than throws.
- **Exporters:** STL triangle count and byte length; 3MF zip contains the required parts and parses as XML.

**E2E (Playwright):**
- Load the app → change width → the status bar dims update.
- Apply the "Scoop front" preset → export STL → the file downloads and is non-empty.
- A share URL round-trips the exact params.

**Manual print checklist:** print a 40×40 test box with sloped sides plus 1 divider. Check that the walls fuse, the rim bead prints without supports, and the dimensions fit (calipers).

---

## 11. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Sweep mesh self-intersects at tight corners (`r < t`) or very steep slopes | Inner path collapses to the sharp corner; clamp the rim size to ≤ t/2 for rounded and ≤ t for bead; fuzz tests catch regressions |
| Booleans of near-coplanar faces (divider touching the wall exactly) | Always overlap by 0.01–0.2 mm into the parent solid; never butt surfaces |
| `auto` walls with no defined neighbours | Resolve with a fallback + warning; the UI disables "Auto" when it would be ill-posed |
| WASM load time / size (~1 MB) | Load in the worker in parallel with the UI; show a skeleton viewport |
| Bead rim overhang hard to print | Cap the bead overhang angle; warn if > 45° outward; offer "rounded" as the safe default |
| Slider drags causing rebuild storms | Debounce, stale-result drop, preview-quality tessellation |

---

## 12. Open decisions (defaults chosen; change if you prefer)

1. **Dimension default:** *outer* dimensions (what fits in a drawer). An inner toggle is available.
2. **Default rim:** *rounded*. Bead available.
3. **Corner transition default:** *smooth*. It matches the reference image's clean sloped rim.
4. **Hosting:** static site (GitHub Pages / Cloudflare Pages). No accounts or backend in v1.
5. **Dividers v1 are fused** (single-piece print). Removable slotted dividers go in Phase 5.
