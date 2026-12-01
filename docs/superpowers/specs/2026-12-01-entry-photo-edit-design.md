# Remove and reorder an entry's photos — design

Approved by the owner 2026-12-01.

## Intent

Once an entry exists, the owner cannot take a photo off it or change the order of a section's two
photos. Add both, in the entry editor.

## Goals

1. **Remove photo** on each attached (`ready`) or `failed` photo row.
2. **Move left / Move right** on a section's photos when it has two; the edge move is disabled.
3. After a fully successful save, delete the Pod files of removed photos (and of removed sections'
   photos) **that nothing else references**.
4. A `Trips` link to `/studio` in the studio header (owner request, same branch).

## Non-goals

Moving photos between sections; drag and drop; cleaning up photos picked and abandoned without a
save (unchanged).

## Approaches

- **Within a section (chosen, owner)** vs across sections — sections already reorder and hold ≤2.
- **Delete files after save (chosen)** vs immediately on Remove — Remove stays undoable by not
  saving, and the saved entry no longer references the file when the scan runs.

## Design

- **Reducer** (`components/studio/entry-editor/state`): `slot-removed {sectionId, key}` and
  `slot-moved {sectionId, key, dir: "left" | "right"}`. Removing a `ready` slot appends its
  `contentUrl`/`thumbnailUrl` to a new state field `removedPhotoUrls: string[]`. A slot that is
  `decoding`/`uploading` cannot be removed (button disabled; reducer ignores it).
- **Coordinates/time** a removed photo filled in stay; their author credit is left as is.
- **UI** (`photo-fields`): per row `Remove photo`, and when the section has two slots
  `Move photo left` / `Move photo right`. Labels carry the file name for accessibility.
- **Cleanup** (`lib/pod/delete.ts`): `pruneUnusedMedia(fetch, podRoot, urls)` reuses the existing
  scan and container delete — fail closed, `If-Match` on files. `useEntrySave` calls it only after the
  whole save succeeds (a stale index row may still point at the old thumbnail otherwise), with `removedPhotoUrls`, then removes exactly the pruned URLs from the list. Photo controls are disabled while saving.
  A prune failure never fails the save; it shows in the visible status: `Saved. Some removed photos could not be cleaned from your Pod.`
- Order on the public page follows `Section.photos` order; nothing in the data model changes.

## Left to the builder

Exact button styling (existing `BUTTON` token class); where the prune note sits in the save
announcement.
