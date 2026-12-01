# Remove and reorder an entry's photos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove a photo from a section, swap a section's two photos, and delete removed photos' Pod files after a successful save when nothing else uses them.

**Architecture:** Two reducer actions plus a `removedPhotoUrls` state field; three buttons per photo row in `photo-fields`; a `pruneUnusedMedia` export in `lib/pod/delete.ts` called by `useEntrySave` after the entry write.

**Tech Stack:** React 19 reducer, Vitest + Testing Library, MSW fake Pod, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-entry-photo-edit-design.md`

## Global Constraints

- Node v22.x before every command (`export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"`).
- TDD split: `test-specialist` writes failing tests and commits them; `nextjs-specialist` (components/hooks) or `solid-specialist` (`lib/pod`) makes them pass.
- No data-model change; `Section.photos` order is the display order.
- Copy (exact): buttons ``Remove photo ${name}``, ``Move photo ${name} left``, ``Move photo ${name} right`` (accessible names; visible text may be `Remove`, `←`, `→` only if the accessible name is the full string — prefer visible full words `Remove` / `Move left` / `Move right` with `aria-label` carrying the name); prune failure note `Saved. Some removed photos could not be cleaned from your Pod.`
- A `decoding`/`uploading` slot cannot be removed or moved (buttons disabled, reducer no-op).
- Prune never fails the save, never runs if the entry write failed, deletes only media no trip cover or entry photo references (existing `mediaInUse`, fail closed), `If-Match` on files.
- Comments ≤3 lines; reasoning in the folder's `notes.md`. Theme tokens only; reuse `BUTTON`.
- e2e gate applies (`components/studio/**`, `hooks/studio/**`, `lib/pod/delete.ts`). The owner's `npm run dev` on :3000 holds `.next/dev/lock`: run e2e on an rsync copy in the session scratchpad (`rsync -a --delete --exclude node_modules --exclude .next --exclude .git --exclude .superpowers ./ <scratchpad>/`), never kill their server. `npm run build` must use the local Pod: prefix `POD_ROOT=http://localhost:3001/... OWNER_WEBID=...` as the e2e env does, never `.env.local`'s real Pod.

## Review Focus

1. **Remove the photo that filled in place/time** — place and time stay. Test in Task 1.
2. **Remove then re-pick the same image before saving** — content-addressed URL is referenced by the saved entry, so prune keeps it. Test in Task 2.
3. **Save fails** — no prune, `removedPhotoUrls` kept for the next save. Test in Task 3.
4. **Remove while another slot is uploading** — the uploading slot's later `slot-settled` still lands in the right section. Test in Task 1.
5. **Draft restore** — `removedPhotoUrls` is not part of the draft; a restored draft starts with `[]`. Test in Task 1.

---

### Task 1: Reducer actions and photo-row buttons

**Files:** Modify `components/studio/entry-editor/state/actions.ts`, `entry-form-reducer.ts` (+ test), `hooks/studio/use-entry-form.ts` (+ test), `components/studio/entry-editor/fields/photo-fields/photo-fields.tsx` (+ notes), `fields/sections-field/sections-field.tsx`, `components/studio/entry-editor/entry-editor.tsx`; test `components/studio/entry-editor/entry-editor.photos.test.tsx`.

**Interfaces — Produces:**
```ts
// actions.ts
| { kind: "slot-removed"; sectionId: string; key: string }
| { kind: "slot-moved"; sectionId: string; key: string; dir: "left" | "right" }
| { kind: "removed-photos-cleared" }
// EntryFormState gains
removedPhotoUrls: string[]; // contentUrl + thumbnailUrl of removed ready slots, in order
// useEntryForm gains
removePhoto(sectionId: string, key: string): void;
movePhoto(sectionId: string, key: string, dir: "left" | "right"): void;
clearRemovedPhotos(): void;
// PhotoFieldsProps / SectionsFieldProps gain
onRemove: (key: string) => void;                       // PhotoFields
onMove: (key: string, dir: "left" | "right") => void;  // PhotoFields
onRemovePhoto / onMovePhoto(sectionId, key[, dir])     // SectionsField
```

- [ ] **Step 1: Failing tests.** Reducer: removing a ready slot drops it and appends its two URLs (thumbnail only if present); removing a failed slot drops it, appends nothing; removing/moving a `decoding`/`uploading` slot is a no-op; move left/right swaps, edge move no-op; a later `slot-settled` for another key in the same section still settles after a removal (**RF4**); removing the photo that authored lat/long or the time leaves those values and credits unchanged (**RF1**); `restore` sets `removedPhotoUrls: []` (**RF5**); `removed-photos-cleared` empties it. Component (`entry-editor.photos.test.tsx`): a ready row shows `Remove photo <name>`; with two ready photos `Move photo <name> left/right` exist, first's left and second's right disabled; uploading row's buttons disabled; clicking Remove drops the thumbnail; clicking Move right on the first swaps the thumbnails' order.
- [ ] **Step 2: Run** `npx vitest run components/studio/entry-editor hooks/studio/use-entry-form` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run lint && npm run typecheck && npm run check:structure`.
- [ ] **Step 5: Commit** `feat(studio): remove and reorder a section's photos`.

### Task 2: `pruneUnusedMedia`

**Files:** Modify `lib/pod/delete.ts`, `lib/pod/delete.test.ts` (or a sibling `delete.prune.test.ts` if near the bound), `lib/pod/notes.md#deleting`.

**Interfaces — Produces:**
```ts
export function pruneUnusedMedia(fetch: PodFetch, podRoot: string, urls: readonly string[]):
  Promise<{ ok: true; deleted: string[]; kept: boolean } | { ok: false; error: PodError }>;
```
Reuses `mediaContainerOf` → candidates (deduped, invalid skipped), the existing scan with an empty skip list, and the existing container delete. `kept: true` when the scan is incomplete (nothing deleted). Never throws.

- [ ] **Step 1: Failing tests:** unused container → its files (HEAD + `If-Match`) and container DELETEd, `deleted` lists it; a container still referenced by any entry or trip cover — including the just-saved entry (**RF2**) — is kept; incomplete scan → nothing deleted, `kept: true`; foreign/invalid URLs ignored; a file DELETE 412 → `ok: false`.
- [ ] **Step 2: Run** the test file — FAIL.
- [ ] **Step 3: Implement** by exporting a thin wrapper over the existing internals (no duplicated logic).
- [ ] **Step 4: Run** — PASS; lint, typecheck.
- [ ] **Step 5: Commit** `feat(pod): pruneUnusedMedia for removed photos`.

### Task 3: Prune after save

**Files:** Modify `hooks/studio/use-entry-save.ts` (+ test, notes), `components/studio/entry-editor/entry-editor.tsx`.

**Interfaces — Consumes:** Task 1's `values.removedPhotoUrls`, `clearRemovedPhotos`; Task 2's `pruneUnusedMedia`. **Produces:** `EntrySaveSeed` gains `podRoot: string` and `onPruned: () => void`.

After `report.completed.includes("entry")`, if `values.removedPhotoUrls.length > 0`: call `pruneUnusedMedia(session.fetch, podRoot, values.removedPhotoUrls)`; on `ok` → `onPruned()`; on `!ok` or `kept` → keep the list and append the prune note to the announcement's `detail`. The prune is awaited and the outcome is set once, after it (one announcement).

- [ ] **Step 1: Failing tests** (mock `@/lib/pod/delete`): successful save with removed URLs → prune called once with them, `onPruned` called; save whose entry step failed → prune not called, list kept (**RF3**); prune `{ok:false}` → save outcome still ok-toned with the exact note, `onPruned` not called; no removed URLs → prune not called.
- [ ] **Step 2: Run** `npx vitest run hooks/studio/use-entry-save components/studio/entry-editor` — FAIL.
- [ ] **Step 3: Implement**; editor passes `podRoot` and `form.clearRemovedPhotos`.
- [ ] **Step 4: Run** — PASS; lint, typecheck.
- [ ] **Step 5: Commit** `feat(studio): delete removed photos' files after save`.

### Task 4: e2e and the gate

**Files:** Modify `e2e/media-pipeline.spec.ts` or create `e2e/entry-photo-edit.spec.ts` (reuse `e2e/media-pipeline-helpers.ts`).

- [ ] **Step 1:** e2e: upload two photos to a section, save; Move right on the first → thumbnails swap; save; reload → order persisted. Remove one, save; reload → one photo; owner fetch of the removed photo's `web.*` → 404, the kept one → 200.
- [ ] **Step 2:** prove it can bite — revert the prune call once, see the 404 assertion fail; restore.
- [ ] **Step 3:** full gate on Node 22 with the local Pod: `npm test` (integration ran), `lint`, `typecheck`, `validate:fixtures`, `check:vocab`, `check:commands`, `check:structure`, `format:check`, `build` (local Pod env, not `.env.local`), `size:public`, and the full `test:e2e` on the rsync copy.
- [ ] **Step 4: Commit** `test(e2e): remove and reorder an entry's photos`.
