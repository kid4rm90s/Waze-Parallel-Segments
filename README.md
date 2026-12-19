# Waze Parallel Segments

A Tampermonkey userscript for the [Waze Map Editor](https://www.waze.com/editor) that:

- **Splits** two-way road segments into parallel one-way carriageways, and
- **Adjusts** existing one-way segments to be parallel to a user-drawn guide line.

Supports both **left-hand traffic (LHT)** and **right-hand traffic (RHT)** countries with automatic side detection.

## Features

### Split two-way roads

- **Split two-way roads** — Converts a two-way segment into two parallel one-way segments.
- **Configurable gap distance** — Choose from 5 to 45 meters between the parallel carriageways.
- **Multi-segment chaining** — Select multiple connected segments to split an entire road in one operation. Segments are automatically ordered from end to end.
- **Lane count awareness** — Only splits segments with equal (or zero) defined lanes on both sides.

### Make it parallel

- **Guide-line driven alignment** — Select two or more one-way segments, draw a guide line on the map, and the segments are reshaped to become parallel to it at the specified distance.
- **Arc-length curve following** — Nodes are placed by arc length along the guide with mitered inside corners and rounded outside arcs, keeping segments smooth and evenly spaced around bends.
- **Automatic side assignment** — Segments are placed on the correct side of the guide line; independent chains on the same side are spread outward into a parallel pair.
- **Turn-state preservation** — Snapshots and restores existing allowed and forbidden turns at every affected node rather than blindly enabling all turns.
- **Cancellable drawing** — Pressing Escape while drawing the guide line silently cancels the operation.

### Shared

- **Scripts sidebar tab (`PS🛣️`)** — Collapsible panel following WME light and dark themes, with a live two-way synced gap distance selector (5–45 m), inline keyboard shortcut recorder, and quick usage guide.
- **Smart keyboard shortcut** — Single context-aware shortcut that automatically runs *Split* (drivable two-way segments with equal lanes) or *Make it parallel* (2+ drivable one-way segments). Record keys inline in the sidebar tab (Backspace/Delete clears, Esc cancels) or configure it in WME's native Keyboard Shortcuts modal — both stay synced.
- **Traffic side auto-detection** — Automatically detects whether the country uses LHT or RHT via `Segments.getAddress()` with `Countries.getTopCountry()` fallback. Carriageways are placed on the correct physical side of the road.
- **Non-drivable road exclusion** — Automatically skips non-drivable segments (`isDrivable === false`) and excluded types (walking trail, walkway, pedestrian boardwalk, ferry, stairway, railroad, runway/taxiway).
- **Automatic rollback on error** — If an operation fails partway through, its mutations are undone automatically.
- **Script update monitoring** — Checks for new versions on GreasyFork.

## Installation

1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Install the script from [GreasyFork](https://greasyfork.org/en/scripts/491466-waze-parallel-segments).
3. The script will automatically load when you open the [Waze Map Editor](https://www.waze.com/editor).

## Usage

### Single Segment
1. Select a two-way road segment in the WME.
2. The **"Distance between the two parallel segments"** dropdown and **"Split the segments"** button appear in the segment edit panel (the gap distance can also be changed in the **PS🛣️** Scripts sidebar tab — both stay synced).
3. Choose the desired gap distance and click **"Split the segments"** (or press your configured smart keyboard shortcut).

### Multiple Segments (Chain)
1. Select multiple connected two-way segments **sequentially** (from one end of the road to the other).
2. Click **"Split the segments"** (or press the smart keyboard shortcut). A confirmation dialog will remind you to verify the result after splitting.
3. Click **"Continue"** to proceed. The script will automatically order the segments, split each one, and connect the resulting parallel carriageways with junction nodes.

> ⚠️ **Always verify the results** after a multi-segment split — especially turn restrictions at the newly created junction nodes.

![Split Segments in Parallel demo(https://youtube.com/watch?v=wJGkW6JCBzg)](https://youtube.com/watch?v=wJGkW6JCBzg)

### Make It Parallel
1. Select **two or more one-way segments** (e.g. the two carriageways of a divided road you want to realign).
2. Click **"Make it parallel"** in the segment edit panel (or press your configured smart keyboard shortcut).
3. **Draw a guide line** on the map. It must extend at least **5 m** past both ends of the selected segments.
4. Confirm in the dialog by clicking **"Continue"**.
5. The segments are reshaped to become parallel to the guide line at the chosen gap distance. Press **Escape** while drawing to cancel.

> 💡 **Tip:** Draw the guide line between the two sides without crossing them — the script figures out which side each segment is on and spreads independent chains outward as a parallel pair.

![Make it parallel demo](WazeParallelSegmentsmakeparallel-ezgif.com-optimize.gif)

## How It Works

1. **Select a segment** — When you select a two-way road in the editor, the script shows a distance picker plus **"Split the segments"** and **"Make it parallel"** buttons in the side panel (buttons appear based on the selection type).
2. **Detect driving side** — The script automatically figures out whether the country drives on the left (LHT) or right (RHT), so the new carriageways are placed on the correct side of the road.
3. **Split the road in half** — The selected segment is cut at its midpoint, creating two shorter segments.
4. **Offset each half** — Each half is shifted sideways (perpendicular to the road) to create two parallel lines. The direction of the shift depends on the driving side:
   - **LHT countries**: left half shifts left, right half shifts right.
   - **RHT countries**: the sides are swapped so carriageways are on the correct physical sides.
5. **Apply the new geometry** — The two new segments get their updated shapes.
6. **Set direction** — Both segments are set to **one-way** (A→B), so traffic flows in opposite directions on each carriageway.
7. **Enable turns** — Turns are activated at all junction nodes so traffic can enter and exit the new roads.
8. **Connect multiple segments** — If you selected more than one connected segment, the script computes the true intersection of the offset carriageways at each interior junction (or the perpendicular foot on straight-through joins), aligns endpoints and dead-end nodes, and connects each carriageway pair via `sdk.DataModel.Segments.connectSegments()`.

### Make It Parallel

1. **Draw a guide line** — After clicking **"Make it parallel"** (or triggering the shortcut), the script uses `sdk.Map.drawLine()` to let you draw a reference line on the map.
2. **Validate** — The line is de-duplicated, simplified, and checked to ensure it extends at least 5 m past both ends of the selected segments.
3. **Detect sides** — Each segment's side (left/right of the guide line) is determined from its midpoint.
4. **Group into chains** — Independent chains of connected segments are detected. If exactly two chains exist on the same side, the closer one is flipped so they spread outward as a parallel pair.
5. **Make chains consistent** — Mixed-side segments within a chain are forced to the chain's majority side to avoid cross-side node collapse.
6. **Slice & offset** — Nodes are positioned by arc length along the guide, with mitered concave corners and rounded convex arcs, and segment endpoints are reconciled with their node positions (aborting cleanly if a segment would collapse).
7. **Snapshot turns, move nodes & update geometry** — Existing turn states (allowed and forbidden) are snapshotted, junction nodes are moved (`Nodes.moveNode`), segment geometries are updated (`Segments.updateSegment`), and the snapshotted turn states are restored. The operation supports full undo and rolls back automatically on failure.

## Technical Details

- **API**: 100% pure async [WME SDK](https://www.waze.com/editor/sdk) (`mode: 'async'`), including native `Segments.connectSegments` and `Nodes.moveNode` — no legacy `Waze/Action/*` or `W.model` calls.
- **Dependencies**: [Turf.js](https://turfjs.org/) (WGS84 geometry & offsets), `WazeToastr` (alerts & update monitor), and `WME Key Codes` (shortcut normalization & sync).

## Changelog Highlights

| Version | Changes |
|---------|---------|
| 2026.12.19.03 | Fixed multi-segment split save error (Descartes code 705) by moving existing dead-end nodes before `Segments.connectSegments()`, added post-connect edge-to-node verification, and gated all `console.log` output behind `DEBUG`. |
| 2026.12.01.02 | Added **PS🛣️** Scripts sidebar tab, live two-way gap distance sync, quick usage guide, and context-aware smart keyboard shortcut with inline recorder and WME Keyboard Shortcuts sync. |
| 2026.12.01.01 | Migrated to official async WME SDK (`mode: 'async'`) and native `Segments.connectSegments` (100% pure SDK — removed legacy `AddNode` and `wme-sdk-plus`). |
| 2026.09.24–25 | Arc-length Make-it-parallel placement with rounded convex / mitered concave corners, turn-state preservation, automatic rollback on error, and true-intersection interior junction placement for multi-segment splits. |
| 2026.08.04.01 | Continued "Make it parallel" refinements — stable chain-side handling, no segment shortening, aligned junction nodes across lanes. |
| 2026.07.26.02 | **Added "Make it parallel" feature** — select one-way segments, draw a guide line, and they become parallel at the specified distance. |
| 2026.07.27.01–11 | Series of "Make it parallel" fixes: kinking on curves, cross-side distortion, overlap on same-side chains, chain-side swapping, per-side projection ranges, and cross-side node alignment. |
| 2026.06.29.01 | Fixed lane count detection; segments with equal defined lanes on both sides can now be split. |
| 2026.03.31.01 | Fixed broken country detection for segment-address-based lookup; uses `sdk.Countries.getTopCountry()` as primary method. |
| 2026.03.30.08 | Fixed RHT detection caching bug that caused RHT countries to be treated as LHT after editing in an LHT country. |
| 2026.03.30.07 | Added LHT/RHT traffic side detection; bearing offsets swapped for RHT countries. |
| 2026.03.30.01 | Full migration from legacy WME API + OpenLayers to WME SDK + Turf.js. |
| Earlier | Original implementation by J0N4S13 using legacy WME API and OpenLayers. |

## Author

- **kid4rm90s & Copilot** — WME SDK migration and ongoing development.
- **J0N4S13** ([jonathanserrario@gmail.com](mailto:jonathanserrario@gmail.com)) — Original author.

## License

[MIT License](LICENSE)
