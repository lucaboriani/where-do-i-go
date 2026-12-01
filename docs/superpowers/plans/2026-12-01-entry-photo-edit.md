# Remove and reorder an entry's photos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove a photo from a section, swap a section's two photos, delete removed photos' Pod files after a fully successful save when nothing else uses them, and add a "Trips" link to the studio header.

**Architecture:** Reducer actions plus a `removedPhotoUrls` state field; buttons per photo row in `photo-fields`; a `pruneUnusedMedia` export in `lib/pod/delete.ts` called by `useEntrySave` after a fully successful save; a link in `StudioHeader`.

**Tech Stack:** React 19 reducer, Vitest + Testing Library, MSW fake Pod, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-entry-photo-edit-design.md`

## Global Constraints

- Node v22.x before every command (`export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"`).
- TDD split: `test-specialist` writes failing tests and commits them; `nextjs-specialist` (components/hooks) or `solid-specialist` (`lib/pod`) makes them pass.
- No data-model change; `Section.photos` order is the display order.
- Copy (exact). Buttons' accessible names: ``Remove photo ${name}``, ``Move photo ${name} left``, ``Move photo ${name} right``. **No `aria-label`** (photo-fields/notes.md forbids it): visible text `Remove` / `Move left` / `Move right` plus a visually hidden span (`sr-only`) carrying ` photo ${name}` so the accessible name is the full string. Prune failure note (shown in the visible status text, not `detail`): `Saved. Some removed photos could not be cleaned from your Pod.` Header link: `Trips`.
- Only `ready` and `failed` slots can be removed; only `ready` slots move, and only among `ready` slots ("two photos" means two `ready` slots). `decoding`/`uploading` → buttons disabled, reducer no-op.
- While saving (including the prune), photo remove/move buttons and the picker are disabled.
- Prune runs only when the save fully succeeded (`report.failed === undefined`), never fails the save, deletes only media no trip cover or entry photo references (existing scan, fail closed), `If-Match` on files.
- Comments ≤3 lines; reasoning in the folder's `notes.md`. Theme tokens only; reuse `BUTTON`. Test files ≤1000 code lines: new component cases go in a new sibling `entry-editor.photo-edit.test.tsx`.
- e2e gate applies. The owner's `npm run dev` on :3000 holds `.next/dev/lock`; never kill it. Run e2e on a copy: `rsync -a --delete --exclude node_modules --exclude .next --exclude .git --exclude .superpowers ./ <scratchpad>/` then, in the copy (its own real `node_modules` already exists there — rsync's excludes protect it; if missing, `cp -cR` it from the repo, never a symlink, which Turbopack rejects), `env -u CLAUDECODE -u AI_AGENT E2E_PORT=3007 npm run test:e2e`. `npm run build` must target the local Pod (override `POD_ROOT`/`OWNER_WEBID` as the e2e env does), never `.env.local`'s real Pod.

## Review Focus

1. **Remove the photo that filled in place/time** — place and time stay. Test in Task 1.
2. **Remove then re-pick the same image before saving** — the saved entry references it, so prune keeps it. Test in Task 2.
3. **Save partly fails** (access/index/revalidate) — no prune (the index may still reference the old thumbnail), list kept. Test in Task 3.
4. **Remove during a save** — buttons disabled while saving; a later save prunes it. Test in Task 3.
5. **Phone width** — a photo row with thumbnail, status and three buttons wraps, buttons keep 44px. Test in Task 4 via `studio-responsive.spec.ts`.

---

### Task 1: Reducer actions and photo-row buttons

**Files:** Modify `components/studio/entry-editor/state/actions.ts`, `entry-form-reducer.ts` (+ test); the `EntryFormState` literals in `apply-field-edit.test.ts`, `apply-photo-offer.test.ts`, `apply-restore.test.ts`, `entry-form-reducer.test.ts`; `initialEntryFormState`; `hooks/studio/use-entry-form.ts` (+ test); `components/studio/entry-editor/fields/photo-fields/photo-fields.tsx` (+ notes); `fields/sections-field/sections-field.tsx` and `sections-field.test.tsx` (tighten `/remove/i` → `/remove section/i`, `/move.*up|down/` → `/move section up/i` and `/move section down/i`); `components/studio/entry-editor/entry-editor.tsx`. Create `components/studio/entry-editor/entry-editor.photo-edit.test.tsx`. Update the "nineteen values" comments.

**Interfaces — Produces:**
```ts
// actions.ts
| { kind: "slot-removed"; sectionId: string; key: string }
| { kind: "slot-moved"; sectionId: string; key: string; dir: "left" | "right" }
| { kind: "removed-photos-pruned"; urls: readonly string[] } // removes exactly these
// EntryFormState gains
removedPhotoUrls: string[]; // contentUrl + thumbnailUrl of removed ready photos, in order
// useEntryForm gains
removePhoto(sectionId: string, key: string): void;
movePhoto(sectionId: string, key: string, dir: "left" | "right"): void;
prunedPhotos(urls: readonly string[]): void;
// PhotoFieldsProps gains: onRemove(key), onMove(key, dir), busy: boolean (saving)
// SectionsFieldProps gains: onRemovePhoto(sectionId, key), onMovePhoto(sectionId, key, dir), busy
```
`section-removed` also appends its `ready` photos' URLs to `removedPhotoUrls`. Remove and move call `markTouched` (arm autosave), like a field edit.

- [ ] **Step 1: Failing tests.** Reducer: remove a ready slot → dropped, its URLs appended (thumbnail only if present); remove a failed slot → dropped, nothing appended; remove/move `decoding`/`uploading` → no-op; move among ready slots only (`[ready A, failed, ready B]` move A right → `[B, failed, A]` order of ready photos swapped), edge no-op; `section-removed` appends its ready URLs; a later `slot-settled` for another key still lands after a removal; removing the photo that authored lat/long or time leaves values and credits (**RF1**); `restore` → `removedPhotoUrls: []`; `removed-photos-pruned` removes exactly the given URLs and keeps others. Component (new sibling file): ready row shows a button named `Remove photo <name>`; two ready photos → `Move photo <name> left/right`, first's left and second's right disabled; uploading row's buttons disabled; Remove drops the thumbnail; Move right on the first swaps thumbnail order; remove/move arm autosave.
- [ ] **Step 2: Run** `npx vitest run components/studio/entry-editor hooks/studio/use-entry-form` — FAIL for the new cases.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run lint && npm run typecheck && npm run check:structure`.
- [ ] **Step 5: Commit** `feat(studio): remove and reorder a section's photos`.

### Task 2: `pruneUnusedMedia`

**Files:** Modify `lib/pod/delete.ts`, `lib/pod/delete.test.ts` (or sibling `delete.prune.test.ts` if near the bound), `lib/pod/notes.md#deleting` (add: a section removal and an unsaved draft elsewhere can still reference a pruned file, as with `deleteEntry`).

**Interfaces — Produces:**
```ts
export function pruneUnusedMedia(fetch: PodFetch, podRoot: string, urls: readonly string[]):
  Promise<{ ok: true; deleted: string[]; kept: boolean } | { ok: false; error: PodError }>;
```
A thin wrapper over the existing internals (`mediaContainerOf`, the scan with an empty skip list, the container delete). `kept: true` when the scan is incomplete (nothing deleted). Never throws.

- [ ] **Step 1: Failing tests:** unused container → files (HEAD + `If-Match`) and container DELETEd, listed in `deleted`; a container referenced by any entry or trip cover, including the just-saved entry (**RF2**), kept; incomplete scan → nothing deleted, `kept: true`; foreign/invalid URLs ignored; a file DELETE 412 → `ok: false`.
- [ ] **Step 2: Run** the file — FAIL.
- [ ] **Step 3: Implement** (no duplicated logic).
- [ ] **Step 4: Run** — PASS; lint, typecheck.
- [ ] **Step 5: Commit** `feat(pod): pruneUnusedMedia for removed photos`.

### Task 3: Prune after a fully successful save

**Files:** Modify `hooks/studio/use-entry-save.ts` (+ test, notes), `components/studio/entry-editor/entry-editor.tsx` (+ the photo-edit test).

**Interfaces — Consumes:** Task 1's `values.removedPhotoUrls`, `prunedPhotos`, `busy`; Task 2's `pruneUnusedMedia`. **Produces:** `EntrySaveSeed` gains `podRoot: string` and `onPruned: (urls: readonly string[]) => void`.

Snapshot `values.removedPhotoUrls` when Save is pressed. When `report.failed === undefined` and the snapshot is non-empty: `await pruneUnusedMedia(session.fetch, podRoot, snapshot)`; on `ok && !kept` → `onPruned(snapshot)`; on `!ok` or `kept` → keep the list and set the outcome's visible text to the prune note. `saving` stays true until the prune finishes and is still reset in a `finally` on any throw; the outcome is set once.

- [ ] **Step 1: Failing tests** (mock `@/lib/pod/delete`): full success with removed URLs → prune once with the snapshot, `onPruned(snapshot)`; entry written but index step failed → no prune, list kept (**RF3**); prune `{ok:false}` → the note is visible on screen (component test, `getByText`), `onPruned` not called; `saving` true until the prune resolves and the photo buttons/picker are disabled meanwhile (**RF4**); no removed URLs → no prune.
- [ ] **Step 2: Run** `npx vitest run hooks/studio/use-entry-save components/studio/entry-editor` — FAIL.
- [ ] **Step 3: Implement**; editor passes `podRoot`, `form.prunedPhotos`, and `busy={saving}`.
- [ ] **Step 4: Run** — PASS; lint, typecheck.
- [ ] **Step 5: Commit** `feat(studio): delete removed photos' files after a successful save`.

### Task 4: Header "Trips" link

**Files:** Modify `components/studio/studio-header/studio-header.tsx` (+ test, notes).

A `next/link` to `/studio`, text `Trips`, styled like Sign out (`BUTTON`-equivalent classes already used there), placed in the right-hand group before Sign out, shown whenever someone is signed in (same condition as Sign out). `shrink-0 whitespace-nowrap`.

- [ ] **Step 1: Failing test:** inside `banner`, a link named `Trips` with `href="/studio"` when `canSignOut`; absent otherwise.
- [ ] **Step 2: Run** `npx vitest run components/studio/studio-header` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; lint.
- [ ] **Step 5: Commit** `feat(studio): Trips link in the header`.

### Task 5: e2e and the gate

**Files:** Create `e2e/entry-photo-edit.spec.ts` (reuse `e2e/media-pipeline-helpers.ts`); modify `e2e/studio-responsive.spec.ts` only if the new row needs a case.

- [ ] **Step 1:** e2e, with **unique image bytes and a unique trip/entry slug per run** (`runId = Date.now()`, as `studio-delete.spec.ts`), deleting the trip at the end: upload two photos to a section, save; Move right on the first → order swaps; save; reload → order persisted. Remove one, save; reload → one photo; owner fetch of the removed photo's `web.*` → 404, the kept one → 200. Header: `Trips` link navigates to `/studio` from an entry page. **RF5:** at 390px on the editor with two photos, no horizontal overflow and the photo buttons ≥44px (or confirm `studio-responsive.spec.ts` already measures them on a seeded entry with photos).
- [ ] **Step 2:** prove it bites — revert the prune call once, see the 404 assertion fail; restore.
- [ ] **Step 3:** full gate on Node 22 with the local Pod: `npm test` (integration ran), `lint`, `typecheck`, `validate:fixtures`, `check:vocab`, `check:commands`, `check:structure`, `format:check`, `build` (local Pod env), `size:public`, and the full `test:e2e` on the copy.
- [ ] **Step 4: Commit** `test(e2e): remove and reorder an entry's photos; header Trips link`.
