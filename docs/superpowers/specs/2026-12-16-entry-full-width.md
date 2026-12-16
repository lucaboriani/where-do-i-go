# Entry pages full width, map minimised — spec (2026-12-16)

Owner request during the live check: an entry page should read as a full-width diary page, not a
sheet beside the map.

## Desktop (≥48rem)

- On `trips/[slug]/[entry]` the entry content takes the full width; the map pane is
  **minimised by default**.
- A **map button** toggles the map open; closing it minimises again. Shown, the map takes a
  **right-hand column** (24rem, full viewport height, fixed so it stays wholly in view at any
  scroll) and the entry narrows to the left column; the map never overlaps the entry (owner
  decision, 2026-12-16 — it replaced a floating bottom-right mini-map). Bleed figures stay
  within the entry column.
- The button sits bottom-right while minimised and at the top of the map column while shown,
  so it covers neither entry content nor the map's attribution.
- The MapLibre instance is **never unmounted** (CLAUDE.md map rules, decisions §28): minimising
  hides/resizes the pane, it does not remove it. MapLibre's `ResizeObserver` resizes the
  canvas, and the camera refits the trip bbox whenever the container's size changes
  (`hooks/map/notes.md#why-the-camera-refits-on-resize`). Arriving from the trip page
  minimises; entry → entry keeps the reader's choice.
- The trip page (`trips/[slug]`) is unchanged: map beside the sheet as today.
- The OpenStreetMap attribution stays on the map whenever it is visible.

## Phones (<48rem)

Unchanged for now.

## Decisions to record

Amend decisions §28 ("the map is above the page content on every entry route") — it stays
mounted, but on entry routes it is minimised by default behind a button.
