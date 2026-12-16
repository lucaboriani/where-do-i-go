# components/public/trip-shell — notes

The shell `app/(public)/trips/[slug]/layout.tsx` renders: `.trip-map-pane` and
`<MapSheet>` as siblings (see that folder's `notes.md`), plus the entry-route map
toggle from `docs/superpowers/specs/2026-12-16-entry-full-width.md`.

## Minimising is CSS, never a conditional render

The toggle only flips `data-map` on `.trip-shell`. The `≥48rem` block in
`app/globals.css` fixes the pane as a right-hand column (24rem wide, full viewport
height) in both states and adds `visibility: hidden` when minimised; shown, the
sheet gets a 24rem right margin, so the map sits beside the entry and never over
it, and bleed figures stay inside the entry column. Fixed rather than `sticky`
because the shell is `display: block` on entry routes: nothing sits above it there
(the `@masthead` slot is null), so a fixed column behaves as a sticky one would and
stays wholly in the viewport at every scroll. The pane and the map inside it stay in the
tree at every state, so the one MapLibre instance survives trip → entry → show →
hide → trip (`CLAUDE.md` map rules, `docs/decisions.md` §28). Phones (`<48rem`)
ignore `data-map` and hide the button.

Why `visibility: hidden` and not `display: none`: a hidden box still intersects,
so the lazy mount builds the map on a direct load of an entry and the route's
marker is lit (`e2e/trip-timeline.spec.ts`). With `display: none` the map was
never created there and that spec failed (measured 2026-12-16).

The rule hides every descendant (`.trip-map-pane *`), not just the pane:
`visibility` is inherited, and MapLibre's compact attribution
(`.maplibregl-ctrl-attrib.maplibregl-compact-show`) sets `visibility: visible`
on itself, so it floated over the entry and took Tab focus while minimised. The
control stays in the DOM and shows whenever the map does.

The pane does change size, trip page ↔ entry route, and the camera follows it:
`hooks/map/use-map-instance.ts` refits the trip bbox whenever the container's
size changes (`hooks/map/notes.md#why-the-camera-refits-on-resize`). So the
minimised map is already fitted to the column before it is shown, and going
back to the trip refits the large pane. MapLibre's own `ResizeObserver`
(`trackResize`) keeps the canvas in step; `e2e/entry-full-width.spec.ts` asserts
both the canvas size and the marker positions.

## Minimised on arrival from the trip

The segment is tracked in state and compared during render (React's "adjust
state when a prop changes" pattern). Only trip → entry (`null` → a slug) resets
the toggle to minimised; entry → entry keeps whatever the reader chose. A
direct load of an entry starts minimised from the initial state.

## Focus leaves a hidden pane

A `visibility: hidden` pane cannot hold focus usefully. When the pane becomes
hidden (Hide, or trip → entry after a marker click) and focus is inside it,
focus moves to the toggle; focus anywhere else is left alone. On phones the
toggle is `display: none`, `focus()` is a no-op, and the pane is visible anyway.

## The toggle covers nothing

Minimised, the toggle is fixed bottom-right. Entry routes pad the sheet body and
set `scroll-padding-bottom` on the root (the desktop scroller) by the same 4.5rem,
so neither the end of the scroll nor `scrollIntoView` puts content under it.

Shown, it moves to the top of the map column. Bottom-right there would sit over
MapLibre's compact attribution (bottom-right, the only control); over the entry
it would cover content. `e2e/entry-full-width.spec.ts` checks both.
