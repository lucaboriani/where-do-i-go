# e2e — notes

## The three HEIC fixtures

`test/fixtures/heic/` cannot be built the way every JPEG fixture here is —
`canvas.toBlob` has no HEIC encoder, so there is no in-browser way to mint one.
All three are real, committed HEIC files, made from `.mockups/img/IMG_1875.jpg`
(a real device photo, itself gitignored) with `sips` (format conversion, macOS
built-in) and the `exiftool` binary vendored inside the npm package
`exiftool-vendored.pl` (no system install; `npx exiftool-vendored` pulls it).
Verified against this repo's own `exifreader` and against `libheif-js`
1.19.8 — the library the spike (`spike-heic-decode`, commit `7e32bbb`) proved
decodes in the pipeline worker — before being committed.

- **`plain.heic`** — `sips -s format heic` on the JPEG at its native
  1800x1350, no further edits. Carries the source's own `DateTimeOriginal`
  (`2026:03:20 13:49:21`) and no GPS. Decodes at 1800x1350 in `libheif-js`.
- **`orientation-6.heic`** — the JPEG downsized to 320x240 landscape
  (`sips -Z 320`), converted, then `exiftool -overwrite_original
  "-Orientation#=6"`. `sips` and `exiftool` both still report the RAW pixels
  as 320x240 after the edit — confirmed the tag alone changed, not the
  pixels — and `libheif-js.HeifDecoder().decode()` on the exact bytes returns
  `get_width() === 320, get_height() === 240` regardless of the tag. That is
  the correctness gap this fixture exists to catch: `HeifImage` does not
  auto-rotate the way `createImageBitmap(file, {imageOrientation:
  "from-image"})` does, so a HEIC branch that trusts libheif's own
  width/height ships this photo sideways.
- **`gps-datetime.heic`** — the same 320x240 base, then `exiftool
  -GPSLatitude=-33.8581 -GPSLatitudeRef=S -GPSLongitude=151.2100
  -GPSLongitudeRef=E -DateTimeOriginal="2026:05:12 09:15:33"`. The coordinate
  is Bondi Beach, the same point `media-pipeline.spec.ts`'s smaller-than-target
  case already uses — far enough from §7.6's Milan home region (`45.4655,
  9.1866`) in both axes that "outside the home region" needs no geodesy here
  either.

All three were read back with this repo's own `exifreader` (`Orientation`,
`gps.Latitude/Longitude`, `exif.DateTimeOriginal.description` all matched
exactly what was written) before being committed, so a fixture that failed to
take an edit would have been caught here rather than shipped as a silent no-op.

## The three mutation controls

`docs/superpowers/specs/2026-09-13-map-timeline-stage-4a-design.md:119-123` requires the browser
case to prove both the marker's class **and** the leg's feature state, and to prove the route half
without a pointer; §1 requires the other direction too, hovering a marker to light the row.
`e2e/trip-timeline.spec.ts` is three tests for those three reasons.

**The seed now carries a real second entry, and its entry resource.** The §7.4 fixture's
`entries.ttl` names `<#e-2026-03-31-nara>` in `dy:entry` but never describes it —
`lib/pod/read.ts` correctly drops an undescribed link (`lib/pod/read.test.ts`'s "skips a dy:entry
link the document does not describe"), so the seeded trip used to have exactly one placed entry
and zero legs (`lib/map/legs.ts`'s `buildLegs` starts at `placed.slice(1)`).
`scripts/seed-dev-pod.ts` now gives that second entry the fields it needs — `dy:slug`,
`dy:lat`/`dy:long`, `dy:precisionMeters`, `dy:sortOrder 2` — **in the seed, not in
`docs/data-model.md`**, which stays the normative, unmodified fixture `validate:fixtures` parses.
It also PUTs `entries/2026-03-31-nara.ttl`, the resource that index entry points at: without it
the build prerendered a "Not found" page for a slug the timeline links to. The file name is the
slug because `assertEntrySlug` rejects a mismatch. This is the same shape as the `2026-secret`
trip below it: real edits to the extracted fixture text before the `PUT`.

**Mutation control 1, measured 2026-09-13 — `promoteId`, and a false pass caught along the way.**
The first version of this assertion called `map.getFeatureState({ source: "trip-legs", id })`
directly and compared the result. Removing `promoteId: "toSlug"` from
`hooks/map/use-map-layers.ts`'s `trip-legs` source did **not** turn it red — `getFeatureState` is a
plain key-value store keyed by whatever id you pass it, set and read back regardless of whether
any real feature carries that id, so the assertion was proving the hook calls the API, not that
the API's effect reaches the painted geometry. Fixed by querying the actually-rendered feature
instead — `map.queryRenderedFeatures(undefined, { layers: ["trip-route-line"] })[0].state`, which
MapLibre computes from whatever id the renderer actually assigned. With `promoteId` removed this
returned `{}` (20 s timeout, doc'd below); restoring it returned `{ active: true }` immediately.

**Mutation control 2, measured 2026-09-13 — the route.** Making `useHighlightState` ignore its
`routeSlug` argument (returning the pointer-or-null base regardless) turned the second test red:
the marker never gained `ring-2` because nothing during a bare `page.goto` with no prior hover ever
raises a highlight. Restoring the route fallback returned it to green. This is what makes the test
a genuine isolation of the route path rather than a hover-then-navigate sequence that could pass
on stale pointer state alone.

**Mutation control 3, measured 2026-09-13 — the map → timeline direction.** Deleting the two
`element.addEventListener` lines in `hooks/map/use-map-markers.ts` turned the third test red at
`expect(naraRow).toHaveAttribute("data-active", "true")` (5 s timeout, the row never gained the
attribute); restoring them returned it to green in 1.6 s. This is the control that matters most
of the three, because the listener is the whole feature: the row's own styling is driven by
`activeSlug` alone and would keep passing the timeline → map test with no map listener anywhere.

## The map handle attached for e2e

See `components/public/trip-map/notes.md#the-map-handle-attached-for-e2e` — the `__map` property
`TripMap` stamps onto its own container node is what the first test above queries
`queryRenderedFeatures` through, and why it exists at all rather than reading the canvas.

## the eleven map-sheet controls

`e2e/map-sheet.spec.ts` is four cases, and every one of them passed the first time it was run —
which is what stage 4b's spec §11 says to distrust, since tasks 4–7 had already landed. Each
mutation below was applied on 2026-09-14, the spec run, the named case watched go red, and the
mutation reverted with `git checkout --`. The two that killed nothing on their first attempt are
recorded here as findings, because they are what made two of the cases real.

| # | Mutation | Case it kills | The failure |
|---|---|---|---|
| 1 | `app/globals.css`: `.trip-sheet { pointer-events: auto }` | 2 and 3 | `Expected "2026-03-31-nara" / Received undefined`; then `locator.click` times out, the sheet intercepting |
| 2 | `use-map-markers.ts`: delete `event.stopPropagation()` | 2 and 3 | both at the `data-active` line that follows the cursor leaving — `Expected: "true" / Received: ""`, `unexpected value "null"` |
| 3 | `map-sheet.tsx`: the ref on `.trip-sheet-spacer-peek` | 1 | `Expected: 240 / Received: 576` |
| 4 | `app/globals.css`: delete `scroll-margin-top` | 1 | `Expected: 64 / Received: 0` |
| 5 | `layout.tsx`: the map pane inside `<MapSheet>` | 4 (and 1, 3) | `contained: true`; 1 and 3 die on a canvas that intercepts the handle |
| 6 | `map-sheet.tsx`: the reveal effect keyed on `source === "pin"` | 2 | `Expected: >= 240 / Received: 0` |
| 7 | `use-map-markers.ts`: delete `map.on("click", deselect)` | 3 | `not.toHaveAttribute` → `Received: "true"` |
| 8 | `app/globals.css`: delete the desktop `.trip-sheet` block | 4 | `Expected: "static" / Received: "fixed"` |
| 9 | `app/globals.css`: delete `position: sticky` from the desktop pane | 4 | `Expected: "sticky" / Received: "fixed"` |
| 10 | `trip-map.tsx`: a `matchMedia` width branch keying the container | 4 | the canvas never comes back after the resize; the identity line times out |
| 11 | `map-sheet.tsx`: `cycle()` calls `unpin()` | 3 | `unexpected value "null"` at the re-assertion between the handle click and the map tap |

**Control 2 left case 2 green, and the case was the thing wrong.** With `stopPropagation` gone the
tap pins and the map's own click handler clears it in the same gesture — and the row stayed
`data-active` anyway, because Chrome's emulated `mouseenter` fires BEFORE `click`, so the hover
was holding the highlight up on its own. The case was asserting the pointer, not the pin. It now
moves the cursor off the marker first, which is the only state in which `data-active` can have
come from the pin.

**And the pin is not batched away, which is the other thing control 2 measures.** Re-run on
2026-09-14 against the final spec, it kills BOTH cases at that `data-active` line — case 2 after
its `>= 240` assertion has already **passed**. So the tap's `pin` and the map handler's `unpin` do
not collapse into a single commit: React renders the pin, the reveal effect runs on it and scrolls
the sheet, and only then does the unpin land. Worth knowing before reasoning about this pair from
the code — the failure a reader expects here is a sheet that never moved, and that is not what the
browser does.

**The mechanism, read from source rather than measured here** — the timing above is the
measurement; this is only the explanation for it. The marker's own handler and the map's are two
separate listener invocations of ONE DOM dispatch (`maplibre-gl` binds `click` on
`getCanvasContainer()` in `HandlerManager`, above the marker elements), and the HTML spec runs a
microtask checkpoint after each listener returns — which is where React's `scheduleMicrotask`
commits the pin. So the reveal effect runs between the two listeners, not after both.

**Control 6 then left it green too, for the opposite reason.** That `mouse.move` supplies the very
`mouseleave` the stage's defect needed to open the sheet late: keyed on the derived `source`, the
effect reads `"map"` on the tap that pinned and fires only once the pointer leaves. So the sheet
assertion runs FIRST, with the cursor still on the marker, and the row assertion after the move.
The order is the control — swap the two lines and control 6 passes again.

**Control 11 exists because case 3 had one positive assertion and one negative with a handle click
between them.** That is the shape this repository keeps finding: make the sheet's own cycle clear
the pin — plausible product behaviour, and no other case notices — and case 3 would have gone green
with map-background clearing entirely broken. It now re-asserts `data-active` AFTER the cycle and
before the tap, so the pin is proven live at the moment the tap happens; control 11 is the mutation
that would have slipped through and now does not, killing case 3 at that line and nothing else.

**Control 5 does not move either computed `position`, which the brief expected it to.** Nesting
the pane inside the sheet leaves `.trip-map-pane` matching the same class selector, so it is still
`sticky` and the sheet is still `static`; only `sheet.contains(pane)` sees it. That containment
assertion is case 4's real content and the positions are the decoration, not the other way round.

**One assertion in the file has no control: the canvas identity in case 1.** Nothing re-renders
while the sheet scrolls — `cycle()` sets no React state — so no edit short of adding a remount path
can make that `===` fail, and control 10 (which does add one) leaves case 1 green because the width
never changes there. It is kept because spec §11 asks for it by name, as a tripwire for a remount
path that does not exist today. Case 4's identity assertion is the one with teeth, and control 10
is why.

**What the desktop case cannot assert: that sticky actually sticks.** With the seeded trip the
document does not scroll at any desktop height — measured at 1280×800 and 1280×420, both
`scrollHeight === innerHeight`, because the sheet body's content is 284px and the map pane's
`100dvh` sets the grid row. So `position: sticky` is asserted as a computed value and the
`align-self: start` trap beside it in `app/globals.css` — a stretched grid item cannot stick — is
covered by no case here. The brief's `page.mouse.wheel(0, 400)` was dropped rather than kept as a
scroll that scrolls nothing.

## the strip of map is a detent not a pin

Spec §5 promises an 8dvh strip of map at full, and §5 leans on it: the background tap that clears a
pin needs something to land on. **That strip is there at the full DETENT and not after a pin.**
`targetForRow` aims at `rowTop − handleHeight`, which for the seeded trip's second entry is past
the end of the scroller, so the sheet rests at its maximum — measured `scrollTop` 640 of a 640
maximum, sheet body top rect 0, no map on screen at all. `document.elementFromPoint(20, 20)` there
returns `.trip-sheet-handle`, so a "tap the map" at that corner cycles the snap points instead.

The same holds whenever the revealed row is far enough down, which §2 already accepted for the
scroll position; what it did not say is that the affordance §5 names goes with it. So the third
case cycles the handle back to peek before tapping the corner, and asserts `elementFromPoint` is
the canvas before it clicks — otherwise a tap that lands on the sheet reports as a pin that would
not clear. Recorded, not fixed: no production code was changed for this task.

**And that wait is polled as the exact end, 640, not as `>= 240`.** The loose form flaked once in
five runs on a loaded machine, and the failure was `Expected: 0 / Received: 576` at the line AFTER
it: a `>= 240` poll is satisfied mid-flight by a smooth scroll, so `cycle()` then read a moving
`scrollTop`, saw a value below `full`, and cycled to full instead of peek. Polling the scroller's
maximum can only be satisfied once the scroll has stopped, which is what makes the handle click
deterministic. Case 2 keeps `>= 240` on purpose — there the assertion IS "it moved", and nothing
after it depends on where it came to rest.

## the seeded pod does not follow the seeder

`requireSeededPod` is a RESOURCE check, not a version check: it GETs `travel/diary.ttl` and returns
early on 200. So a pod seeded by an older `scripts/seed-dev-pod.ts` keeps its old contents forever,
and every spec then runs against data the seeder no longer produces. Stage 5's second published trip
is the first change where that matters — a browser case looking for two markers would fail against a
one-trip pod that the setup reported as ready.

**Changing the seeder therefore means retiring the pod**, and `rm -rf .pod-data/e2e` ON ITS OWN DOES
NOT DO IT. Measured on 2026-09-14: with the directory gone, re-running the seeder as
`SEED_NAME=e2e` answered `POST /.account/account/<id>/pod/ -> 400`. Community Solid Server keeps the
pod registration, the owner link and the `e2e@localhost.test` password account in
`.pod-data/.internal/accounts/`, which a directory delete does not touch, so the name stays taken.
Any of these works:

- `E2E_SEED_NAME=e2e-<something> npm run test:e2e` — the one that needs no server restart. Pod name
  and account email both derive from `SEED_NAME` in `e2e/environment.ts`, so they stay in step.
- Stop the server, `rm -rf .pod-data`, start it again, re-seed. Clears every local pod, including
  whichever one `.env.local` points at; all of it is disposable by design.
- **Unsupported**, relying on CSS 7.2's undocumented storage layout: stop the server, delete
  `.pod-data/e2e` and every file `grep -rl <accountId> .pod-data/.internal` lists (data, indexes,
  cookies; the id is the file name `grep -rl e2e@localhost.test .pod-data/.internal` prints,
  minus its trailing `$.json`),
  restart, and `globalSetup` reseeds. The only option that recovers the default name and keeps every
  other pod.

`globalSetup` already fails loudly with both suggestions when the seed 400s, so this is a cost, not
a trap that hides. What would remove the cost is a seed fingerprint in the pod compared against the
seeder — not written, and it would be the third thing the harness asserts about a pod it did not
build.

## the whole-viewport query lies on a globe

`queryRenderedFeatures(undefined, { layers })` — the form `e2e/trip-timeline.spec.ts` uses on the
trip page, and the form this task's brief carried — **does not answer truthfully under the globe
projection.** Measured 2026-09-14 at the whole-world camera these cases now pin (centre 0,0, zoom
0.65; the numbers were first taken at maplibre's own default, 0.6438, and did not move):

| query | answer |
|---|---|
| `queryRenderedFeatures(undefined, …)` | `["2026-japan"]` |
| at `map.project([134.8414, 33.6526])` — japan's own centre | `[]` |
| at `map.project([-73.0119, -49.9141])` — patagonia's own centre | `["2025-patagonia"]` |

Both halves of that first answer are wrong, and in opposite directions: japan is on the FAR SIDE of
the sphere and is the one feature the viewport query returns, while patagonia, the circle actually
on screen, is missing from it. The point queries are right on both counts. So every query in
`diary-globe.spec.ts` is a point query at a trip's own coordinate — which is the stronger assertion
anyway: it says WHERE a circle is painted, not merely that some circle was.

**The point must be a `[x, y]` tuple; `{ x, y }` is not a `PointLike` and fails quietly.** It is a
type error (`npm run typecheck` names it) and, worse, it runs: under control 2 below, with the
object form, the corner-of-the-ocean poll in the background-click case read `features: 1` and
turned that case red for a reason that had nothing to do with the mutation. With `[x, y]` the same
corner reads 0. A half-checked spec would have carried a query that answers about nothing.

**Two trips a hemisphere apart cannot both be on screen**, so "one marker per published trip" is
two assertions at two cameras, with `spinTo` — `map.jumpTo` — turning the globe between them. A
drag would be the reader's gesture, but MapLibre's `MapEventHandler.click` returns early past a 3px
tolerance, so a pan is not a click and the spin is not what these cases are about.

## the far side is the projection assertion

The case named "hides the trip on the far side, which mercator does not" is the one that catches a
silent fall-back to mercator — the failure design spec §11 named and, until 2026-09-14, nothing
saw. It is two assertions **at one camera**: patagonia's own coordinate paints
`["2025-patagonia"]`, and japan's paints `[]`. The pairing is the whole design. Under mercator the
first still holds and the second fails; under a map that never drew, the first fails. A bare
absence assertion would have passed in both worlds and in a third where the page 404ed.

**The camera is pinned, not inherited** — `jumpTo({ center: [0, 0], zoom: 0.65 })` before either
assertion. **Both margins are great-circle degrees from that centre, not longitude deltas**, and
the limb they are measured against is the ~84.5° perspective cap, not 90°: japan is 125.9° away
(`cos d = cos lat · cos Δlon`, so its 134.8° of longitude is not the distance), some 41° behind the
limb, and patagonia 79.2°, about **5°** inside it. Five degrees is all the headroom the allow-half
has — a trip moved toward the limb spends it. Both margins were previously whatever maplibre's
default camera happened to give, which is margin nobody chose; the four cases that came before this
one now pin it too.

**What it depends on, precisely, because this is the sentence a future owner will use to delete
it**: maplibre's spherical transform hiding the far hemisphere, and the 1280×800 viewport this file
already pins. NOT the style URL — an earlier draft of this note said so and was wrong.
`MAP_STYLE_URL` is unset in `.env.local`, `.env.example` and `e2e/environment.ts`'s `appEnv`, so
the style is `buildBasemapStyle()` in this repository, and it declares no `center` and no `zoom`.
The 0.6438 measured before the camera was pinned is maplibre's own default fitted to the pane —
`log2(800 / 512)` — and maplibre 6 does not `jumpTo` from TileJSON.

**What it still does not prove: that a sphere was painted.** It asserts the TRANSFORM is spherical.
A globe whose fragment shader drew nothing would pass it, and so would a canvas painted black. §11
is amended to say narrowed rather than closed.

## the eight diary-globe controls

`e2e/diary-globe.spec.ts` is six cases. Every one of them passed the first time it ran — tasks 1–7
had already landed — which is what this project says to distrust. Each mutation below was applied
on 2026-09-14, the spec run, the named case watched go red, and the mutation reverted with
`git checkout --`; all eight were re-measured against the final six-case file rather than carried
over from the first round. The pod was `e2e-globe`, because `.pod-data/e2e` was then gone but its
account was not. On 2026-11-18 that stale pod was retired and the `e2e` name reused — see
[the seeded pod does not follow the seeder](#the-seeded-pod-does-not-follow-the-seeder).

| # | Mutation | Cases it kills | The failure |
|---|---|---|---|
| 1 | `use-map-trips.ts`: delete `promoteId: "slug"` | 5 | `Expected [{ active: true }] / Received [{}]` |
| 2 | `use-map-trips.ts`: drop the `flyTo` from `select` | 3, 4 | `Expected { lat: -50, lng: -73 } / Received { lat: 0, lng: 0 }`, both at the camera poll |
| 3 | `diary-map.tsx`: `PROJECTION` for `GLOBE_PROJECTION` | 2 | `Expected [] / Received ["2026-japan"]` — japan painted through the planet |
| 4 | `page.tsx`: `published.value.slice(0, 1)` | 1, 2, 3, 4, 5, 6 | `Expected ["2025-patagonia"] / Received []`; case 6 on the link, `element(s) not found` |
| 5 | `seed-dev-pod.ts`: patagonia `dy:status dy:Draft` | 1, 2, 3, 4, 5, 6 | identical to 4, on a pod freshly seeded as `e2e-globe-draft2` |
| 6 | `use-map-trips.ts`: delete `map.on("click", background)` | 4 | `not.toHaveAttribute` → `unexpected value "true"`, 44 polls |
| 7 | `lib/pod/cached.ts`: drop `status === "published"` | 6 | `a[href="/trips/2026-secret"]` — `Expected 0 / Received 1` |
| 8 | `diary-map.tsx`: delete `onSelect: pin` | 3, 4 | `Expected "true" / Received ""` on `<li class="rounded-sm p-2" data-slug="2025-patagonia">` |

**Control 8 exists because the pin half of case 3 had no control of its own.** Control 2 kills that
case at the camera poll two lines earlier and aborts it, so nothing was proving the row assertion
could fail — and a row lit by a stale hover would have satisfied it. With the click's `pin` gone
and the camera flight untouched, the case reaches the row assertion and finds `data-active` absent
with the cursor at (5, 5), which is the state only a pin can produce.

**Control 2 kills case 4 as well, and that is by design.** Case 4 now waits for the flight to land
before it reads the corner, so that a marker crossing the corner mid-flight cannot fail it for an
unrelated reason. The suite runs with `retries: 0`; a poll that can be satisfied mid-animation is
the flake this file has already recorded once, under the map-sheet controls.

**A draft cannot reach the globe at all, which is why case 6 asserts the list.** `2026-secret` has
a `trip.ttl` and no `entries.ttl`, so `getTripIndex` fails, `center` is `undefined`, and
`buildTripPoints` drops it — a draft that slipped the publication boundary would arrive as a ROW
and never as a circle. Control 7 is what proves case 6 has teeth, and it is the only control that
does: it leaves the five map cases green and puts the draft's link on the page, exactly the shape
§1's "drafts appearing anywhere" names. Case 6 asserts both published links visible in the same
test, because an absence assertion on a page that rendered nothing passes while proving nothing —
and control 4 is what proves THAT half.

**Controls 4 and 5 kill the same six cases, and both are kept.** 4 is the page's own filtering; 5
is the pod the suite runs against. A fixture and a page that disagree is the failure `e2e` has
already had once — a pod seeded by an older seeder, reported ready, one trip short.

## the studio-responsive control

`e2e/studio-responsive.spec.ts` passed the first time it ran, because `app/(studio)/studio.css`
landed with it. Measured on 2026-11-18: with `import "./studio.css"` deleted from
`app/(studio)/layout.tsx`, all six screens went red with 74 tap-target findings and no overflow
ones. Sign-in had 1, trips list 12, new trip 9, trip editor 14, blank entry 18 and entry editor 20
(the trips-list count grows with the authoring spec's leftover trips).
Links measured 19px tall, selects 39, inputs and buttons 34–42. The import was restored and
`git diff` on the layout was empty.

The iOS focus-zoom check (a field under 16px) passed against the unchanged studio, so no real
control is under 16px. A planted `text-sm` on the trip description `<textarea>` turned it red on
both trip screens with `<textarea> "Description" 14px`. The plant was reverted and `git diff` was
empty.

## detection-head-is-fulfilled

`collectUploads` fulfils the derivative PUTs, so the document never exists on the Pod. Since
`putDerivative` calls `setInheritedPublicRead`, whose `detectMechanism` HEADs that document, an
unfulfilled HEAD reaches the real Pod as a 404 and the slot fails. The HEAD is answered 200 with
`Link: rel="acl"` naming `travel/.acl`, the one ACL the seeder writes (media/ has none), which is read for real: WAC evidence,
so the grant is a no-op. Only URLs already collected are answered; any other HEAD is forwarded.
