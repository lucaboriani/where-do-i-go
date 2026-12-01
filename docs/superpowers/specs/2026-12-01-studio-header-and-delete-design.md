# Studio header, and deleting trips and entries — design

Approved by the owner 2026-12-01.

## Intent

The owner could not remove a trip (the `acp-check` trip of the ESS manual check) without leaving
the app. Add delete for trips and entries, and tidy the studio chrome into a fixed header.

## Goals

1. **Studio header**, fixed to the top. Left: site title, with `Signed in as <webId>` beneath.
   Right: Sign out.
2. **Delete a trip** from its row in the trips list, after a confirm dialog. Cascades: every entry,
   their photos, the index, the trip, its container.
3. **Delete an entry** from its row in the entries list, same dialog.

## Non-goals

Delete inside the editors; undo or a trash; bulk delete.

## Anti-goals

- A delete that leaves a public link to nothing, or a photo publicly readable after its entry is
  gone.
- A custom or Radix dialog. The owner asked for the native element.

## Approaches

- **Trip with entries: cascade (chosen)** vs refuse-until-empty. Cascade matches the cleanup use
  case; the dialog names the entry count so it is not a slip.
- **Dialog: native `<dialog>` + `showModal()` (chosen, owner's call)** vs `components/ui/dialog.tsx`
  (Radix). Native gives focus trap, Esc and top layer for free, with no dependency.

## Design

### Header — `components/studio/studio-header/`

- Fixed top, full width, theme tokens. Content below gets top padding so nothing hides under it.
- Shown in both signed-in states (owner, not-owner); restoring and signed-out show the title only.
- The `Signed in as …` line moves here unchanged in wording — `e2e/solid-login.spec.ts` asserts it.
- Long WebIDs truncate; must pass `studio-responsive.spec.ts` at phone width.

### Dialog — `ConfirmDialog`

- Native `<dialog>` opened with `showModal()`.
- **Centred** in the viewport and a **semi-transparent `::backdrop`** (owner requirement).
- Cancel is focused first; Esc cancels; Delete is the destructive action.
- Trip dialog states the entry count ("Delete 'X', its 2 entries and their photos?").

### Pod — `lib/pod/delete.ts` (studio-only, fenced like `write.ts`)

- `deleteEntry`: if published, remove it from `entries.ttl` first (recompute count/bbox as the
  index writer does); then DELETE the entry resource; then each photo's media container
  (`web.*`, `thumb.*`, the container).
- `deleteTrip`: if published, remove its `dy:trip` row from `diary.ttl` first; then `deleteEntry`
  for each entry enumerated from `entries/`; then `entries/`, `entries.ttl`, `track.geojson` if
  present, `trip.ttl`, and the trip container.
- Hide-first ordering: a delete that stops part-way leaves something unlisted, never a listed
  thing that 404s.
- `If-Match` with the read ETag where one was read. **404 counts as done**, so re-running after a
  failure resumes.
- Returns a report: done, or the first failure plus what remains. Never throws to the UI.
- Revalidates the public site on completion; clears any local draft of a deleted entry.
- Access resources (WAC `.acl`, ACP ACR) are auxiliary and go with their resource; no
  `access.ts` change expected — verify on CSS integration.

### Studio UI

- Delete button on each trip row and entry row; disabled while pending.
- Success: the list reloads. Failure: a message naming what was left behind.

### Docs

`docs/data-model.md` §10 gains a "Deleting" subsection: the order above and why.

## Left to the builder

File split inside `delete.ts`; how the lists reload; jsdom has no reliable `showModal`, so the
dialog's tests need a stub or e2e coverage — pick the cheaper honest one.
