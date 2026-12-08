# Boxsmith

**Design a box in your browser. Print it in an afternoon.**

Boxsmith is a parametric box generator for 3D printing. Change a number, watch the box update, export a watertight STL or 3MF. It runs locally in your browser by default (no account required). Signing in is optional for saving projects to your account and creating read-only `/s/<id>` share links; when signed in, Boxsmith stores only your account credentials/session and your saved project JSON, and lets you export all your projects as a `.zip` or delete your account and cloud projects at any time.

## Why Boxsmith

Most box generators give you a rectangle with a height. Boxsmith lets every wall have its own.

- **Scoop-front trays.** Tall back, short front, sides that slope between them. Drag a handle on the height chart, or pick a preset.
- **Dividers that follow the walls.** Add them by count or drag them into place on a top-down map. Their tops follow the sloping wall line, or sit at a fixed height or a percentage of it. Click a piece of a divider to remove it and merge the compartments either side (like colspan / rowspan in a table), or double-click a compartment to split just that one.
- **Lids that actually fit.** Friction-fit or hinged (the hinge pivots on a piece of filament, so there's no printed pin). Add snap latches or magnet pockets. The lid prints upside-down beside the box, so no supports are needed.
- **Stackable boxes.** A tongue-and-groove lip keeps identical boxes lined up, and lids fit those too.
- **Rims that look finished.** Flat, rounded, chamfered or a rolled bead, plus a bottom chamfer to hide elephant's foot.
- **Print-aware.** Boxsmith warns you about thin walls, oversized footprints and parts that won't fit your bed, and shows the material estimate.

## Features at a glance

| | |
|---|---|
| Walls | Flat, sloped or auto-blended heights per wall; linear, smooth or stepped corners |
| Dividers | Count or drag-to-place, follow / fixed / percent height, merged compartments and partial dividers |
| Lids | Friction or hinged, snap latches, magnets, stacking-lip grooves |
| Rims | Flat, rounded, chamfer, bead, stacking lip (lip height and the recess underneath can be set separately) |
| Export | Binary STL, or 3MF with box and lid as separate objects, centred on your bed. The 3MF also carries the design settings, so Open can rebuild the box from it |
| Open in slicer | Optional "Open in Bambu Studio" split button, with OrcaSlicer and PrusaSlicer in the dropdown. Uploads a copy for 5 minutes via [`worker-share/`](worker-share/README.md); hidden unless configured |
| Workflow | Multi-box projects (per-box undo history, quantities), undo/redo, local autosave, optional cloud accounts (save/load, My projects manager, `.zip` export-all, account deletion), read-only `/s/<id>` share links alongside `#P=` links, save/load project JSON, reopen a 3MF exported from Boxsmith, design presets |
| Viewer | Orbit, section cut, wireframe, dimension labels (lid height and total height with the lid; a Detailed toggle adds wall heights, compartment widths, divider height, wall and floor thickness), lid open-angle slider |

## Getting started

You need Node.js 20 or newer.

```sh
git clone https://github.com/kreatiff/boxsmith.git
cd boxsmith
npm install
npm run dev
```

Then open the address Vite prints.

```sh
npm test          # geometry test suite
npm run build     # typecheck and production build in dist/
```

## How it works

The wall is built by sweeping a 2D cross-section around the box outline with a variable height, rather than cutting a block with planes. That keeps sloped walls, rounded corners and rim shapes simple and robust. The floor, dividers, lid and hinge are then fused with [manifold-3d](https://github.com/elalish/manifold), which guarantees closed, slicer-friendly meshes. The geometry runs in a Web Worker, so dragging a slider never freezes the page.

Built with React, TypeScript, Vite, three.js (via react-three-fiber), Zustand and Zod. `PLAN.md` has the original design notes.

## Tips for good prints

- Use a wall thickness that's a multiple of your nozzle width (1.6 mm is four lines with a 0.4 mm nozzle).
- Print hinged boxes with three or more perimeters; the pin hole runs sideways.
- For a hinged lid, cut the filament to the length Boxsmith suggests and push it in from the left.
- Tune the lid's rib clearance for your printer. 0.2 mm suits most.

## Status

Boxsmith is young and the geometry is tested in software, but not every combination has been printed yet. If a design prints badly, a bug report with the saved JSON (Save in the toolbar) is the most useful thing you can send.
