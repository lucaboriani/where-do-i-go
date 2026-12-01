# Studio header, and deleting trips and entries — design

Approved by the owner 2026-12-01.

## Intent

The owner could not remove a trip (the `acp-check` trip of the ESS manual check) without leaving
the app. Add delete for trips and entries, and tidy the studio chrome into a fixed header.

## Goals

1. **Studio header**, pinned to the top. Left: site title, with `Signed in as <webId>` beneath
   (owner only). Right: Sign out.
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

- Pinned to the top while scrolling (`sticky top-0` — no guessed content offset), full width,
  theme tokens.
- `Signed in as …` shows **for the owner only** (it is the e2e owner/not-owner discriminator,
  `e2e/media-pipeline-helpers.ts`); Sign out shows for owner and not-owner. Restoring and
  signed-out show the title only. Wording unchanged.
- Long WebIDs truncate; must pass `studio-responsive.spec.ts` at phone width.

### Dialog — `ConfirmDialog`

- Native `<dialog>` opened with `showModal()`.
- **Centred** in the viewport and a **semi-transparent `::backdrop`** (owner requirement).
- Cancel is focused first; Esc cancels; Delete is the destructive action.
- Trip dialog states the entry count ("Delete 'X', its 2 entries and their photos?").

### Pod — `lib/pod/delete.ts` (studio-only, fenced like `write.ts`)

- **Media is content-addressed and shared** (`lib/media/upload.ts`: one hash folder per image,
  reused across entries and trip covers). Owner decision 2026-12-01 (option A): before deleting
  any photo, scan every trip cover and entry photo in the Pod, excluding what is being deleted,
  and keep any media still referenced. If the scan cannot read something, keep all candidate
  media (fail closed) and say so.
- `deleteEntry`: remove its row from `entries.ttl` → revalidate → unused media → the entry.
- `deleteTrip`: remove its `dy:trip` row from `diary.ttl` → delete `entries.ttl` → revalidate →
  each entry (unused media, then the entry) → `entries/`, `track.geojson`, the cover if unused →
  `trip.ttl` → the trip container → revalidate diary, trip and every entry tag.
- Hide-first ordering, with a revalidate right after hiding: a delete that stops part-way
  leaves something unlisted on the Pod *and* in the public cache, never a listed thing that 404s.
- Every document DELETE carries `If-Match` (from the read, or a `HEAD` just before); only
  containers go unconditional (non-empty ones refuse with 409). **404 counts as done**, so
  re-running after a failure resumes.
- Returns a report: done, or the first failure. Never throws to the UI.
- Clears any local draft of a deleted entry.
- Unreadable ("skipped") trips get no Delete button — out of scope.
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
