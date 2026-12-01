# Studio header, and deleting trips and entries — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pinned studio header (title + owner's "Signed in as" left, Sign out right), and confirm-guarded delete for trips (cascading) and entries, never breaking shared photos.

**Architecture:** Guarded `DELETE` primitives in `lib/pod/write.ts`; a studio-only `lib/pod/delete.ts` that scans media references and sequences hide-first deletes; a native-`<dialog>` `ConfirmDialog`; a `StudioHeader`; delete buttons on the existing list rows.

**Tech Stack:** Next 16 App Router, React 19, Tailwind v4 tokens, Vitest + recording fake fetch, Community Solid Server integration, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-studio-header-and-delete-design.md`

## Global Constraints

- Node v22.x (`nvm use`; check `node -v`) before every command.
- TDD: `test-specialist` writes the failing test first; `solid-specialist` implements `lib/pod/**`; `nextjs-specialist` implements components; `fullstack-solid-reviewer` reviews.
- No new dependencies. Dialog is the native `<dialog>` + `showModal()` — not `components/ui/dialog.tsx`, not Radix.
- Dialog is **centred** in the viewport with a **semi-transparent `::backdrop`**.
- No arbitrary Tailwind values outside `components/ui/**`; theme tokens only (`bg`, `surface`, `hairline`, `text`, `muted-foreground`, `destructive`).
- `lib/pod/delete.ts` is studio-only, fenced in `eslint.config.mjs` exactly as `lib/pod/write.ts`.
- No predicate literals outside `lib/vocab.ts`; no new `dy:` terms; no container-layout change.
- **Every document DELETE carries `If-Match`** (ETag from a read, or from a `HEAD` immediately before). Only containers are deleted unconditionally. A read that yields no ETag stops the run — never a blind DELETE. **404 counts as done.**
- **Never delete media still referenced** by any trip cover or entry photo outside what is being deleted. Scan incomplete → keep all candidate media.
- Copy (exact): row button `Delete`; dialog buttons `Cancel` / `Delete`; trip prompt ``Delete "${name}", its ${n} ${n === 1 ? "entry" : "entries"} and their photos?``; entry prompt ``Delete "${title}" and its photos?``; failure ``Delete stopped at ${step}: ${describe(error)}. Run it again to finish.``; media kept ``Deleted. Some photos were kept because part of your Pod could not be read.``; header line ``Signed in as ${webId}.`` (owner only).
- Comments ≤3 lines; reasoning in the folder's `notes.md`.
- The diff touches the e2e-gated paths, so `env -u CLAUDECODE -u AI_AGENT E2E_PORT=3007 npm run test:e2e` is part of done.

## Review Focus

1. **A photo shared with another entry or a trip cover** — deleting one owner of it must leave the media intact. Tests in Tasks 2, 3 and the integration test.
2. **Re-running a delete that stopped half-way** — completed steps answer 404 and count as done. Tests in Tasks 1–3.
3. **A photo URL outside `travel/media/<hash>/`** (foreign, `..`, `%2e%2e`, query/fragment) — never DELETEd. Test in Task 2.
4. **Esc, Cancel, double-click** — never call delete twice or at all; Chrome closing without `cancel` still resets state. Tests in Tasks 4 and 6.
5. **Phone width** — header truncates a long WebID, Sign out keeps a 44px target, no horizontal scroll. Test in Task 7.

---

### Task 1: DELETE primitives

**Files:** Modify `lib/pod/write.ts` (after `putGuarded`); Test `lib/pod/write.test.ts`

**Interfaces — Produces:**
```ts
export function deleteGuarded(fetch: PodFetch, url: string, etag: string | null): Promise<Result<null>>;
/** HEAD for the current ETag, then deleteGuarded with it. HEAD 404 → ok; HEAD with no ETag → err. */
export function deleteCurrent(fetch: PodFetch, url: string): Promise<Result<null>>;
```
`etag: null` is for containers only (one comment line says so).

- [ ] **Step 1: Failing tests**, `describe("deleteGuarded")` / `describe("deleteCurrent")`: method `DELETE`; `if-match` sent iff etag is a string; 200/204/404 → ok; 409/412 → `{kind:"http", status, url}`; rejecting fetch → `kind:"network"`. `deleteCurrent`: HEAD then DELETE with HEAD's ETag; HEAD 404 → ok with no DELETE sent; HEAD 200 without ETag → err `kind:"shape"` and no DELETE sent.
- [ ] **Step 2: Run** `npx vitest run lib/pod/write.test.ts` — FAIL (not exported).
- [ ] **Step 3: Implement**, mirroring `putGuarded`'s error handling.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(pod): deleteGuarded and deleteCurrent — If-Match, 404 is done`.

### Task 2: Media scan and `deleteEntry`

**Files:** Create `lib/pod/delete.ts`, `lib/pod/delete.test.ts`. Modify `eslint.config.mjs` (add `**/lib/pod/delete`, `**/lib/pod/delete.*` to the studio-only group at the `lib/pod/write` lines, and to its message); `test/guardrails.test.ts` (mirror the existing save-entry row set at ~L724: all three public paths, a relative specifier, and the `.ts` spelling); `lib/pod/notes.md` (`#deleting`).

**Interfaces:**
- Consumes: Task 1; `readEntryWithEtag`, `readTripWithEtag`, `readTripIndexWithEtag`, `entryUrl`, `tripUrl`, `tripIndexUrl`, `entriesContainerUrl` (`lib/pod/read`); `listContainer`, `putGuarded` (`lib/pod/write`); the trips container as `new URL("travel/trips/", root)` with the trailing-slash rule (do NOT import `lib/studio` — it depends on `lib/pod`, not the reverse); `rowOfIndexEntry`, `computeIndexFromRows`, `serialiseIndex` (`lib/pod/index-model`); `mediaContainer` (`lib/media/upload` — or copy its root rule if importing it drags worker code; say which); `TAGS`.
- Produces:
```ts
export type DeleteStep = "diary" | "index" | "scan" | "media" | "entry" | "entries" | "trip" | "revalidate";
export type DeleteReport =
  | { failed: null; deletedEntries: string[]; mediaKept: boolean }
  | { failed: { step: DeleteStep; url: string; error: PodError } };
type DeleteBase = {
  fetch: PodFetch;
  podRoot: string;
  tripSlug: string;
  revalidate: (tags: string[]) => void | Promise<void>;
  now?: () => Date; // index stamp; serialised `+00:00` like save-entry.ts
};
export type DeleteEntryOptions = DeleteBase & { entrySlug: string };
export function deleteEntry(opts: DeleteEntryOptions): Promise<DeleteReport>;
/** Media container URLs referenced by any trip cover or entry photo, skipping the
 *  given document URLs. `complete: false` if any read other than 404 failed.
 *  Reads concurrently in batches of 12, as `rebuildIndex` does. */
export function mediaInUse(fetch: PodFetch, podRoot: string, skip: ReadonlySet<string>):
  Promise<{ inUse: Set<string>; complete: boolean }>;
/** `<root>travel/media/<hash>/` for a well-formed media file URL, else null. */
export function mediaContainerOf(podRoot: string, fileUrl: string): string | null;
```

`mediaContainerOf`: parse with `new URL(fileUrl)`; reject query/fragment; compare `href` against the media root built with a guaranteed trailing slash (as `mediaContainer` does); require exactly `<root><segment>/<file>` with no further `/`.

`deleteEntry` order:
1. **entry read**: `readEntryWithEtag`. 404 → treat entry and media as gone (still do step 2). `http`/`network` failure → stop `entry`. Only parse/shape/schemaVersion/datatype/slug-mismatch failures make the entry **unreadable**: skip step 4 with `mediaKept = true`, and in step 5 use `deleteCurrent(entryUrl)`. Read ok but `etag === null` → stop `entry`, `kind:"shape"`.
2. **index**: read `entries.ttl`; 404 → skip. If a row has `slug === entrySlug`, rewrite without it (`computeIndexFromRows` + `serialiseIndex(indexUrl, \`${tripUrl}#it\`, …, stamp)` + `putGuarded` with the read ETag; no ETag → stop `index`). No row → no write.
3. **revalidate** `[TAGS.trip(tripSlug), TAGS.entry(tripSlug, entrySlug)]`; a throw here is ignored (the final one reports).
4. **media**: candidates = `mediaContainerOf` of each photo's `contentUrl`/`thumbnailUrl` (non-null, deduped). `mediaInUse(skip = {entry URL})`. Scan incomplete → keep all, `mediaKept = true`. Else for each unused candidate: `listContainer` it (404 → gone), `deleteCurrent` **every child** (an unused container may hold stray derivatives of another encoder, e.g. `web.jpg` beside `web.webp`), then `deleteGuarded(container, null)`.
5. **entry**: `deleteGuarded(entryUrl, etag)` (or `deleteCurrent` when unreadable).
6. **revalidate** same tags; a throw → stop `revalidate`.

- [ ] **Step 1: Failing tests** against an in-memory recording fake (URL → {body, etag}; `ldp:contains` listings; records method, url, headers):
  - published entry, 2 unshared photos: order is index PUT (`if-match`), then HEAD+DELETE web, thumb, container ×2, then entry DELETE `if-match: <etag>`; index graph lacks the row (`test/graph.ts`); `{ failed: null, deletedEntries: [entryUrl], mediaKept: false }`; revalidate called twice.
  - **RF1:** photo also used by an entry in another trip, and one used as another trip's `coverImage` → neither container DELETEd.
  - **RF1:** another entry's read fails with 500 → no media DELETEd, entry still DELETEd, `mediaKept: true`.
  - **RF3:** `mediaContainerOf` table: foreign host, `…/travel/media/` itself, `…/travel/media/../trips/x/trip.ttl`, `…/travel/media/%2e%2e/x`, `?q`, `#f`, `…/media/a/b/c.webp` → null; `…/travel/media/abc/web.webp` → `…/travel/media/abc/`; a podRoot without trailing slash gives the same result.
  - an unused media container holding a stray third file (`web.jpg`) → all three files and the container DELETEd.
  - malformed entry (parse error) → index row removed, no media DELETEd, entry DELETEd via HEAD+If-Match, `mediaKept: true`.
  - draft entry (no row): no PUT to `entries.ttl`.
  - **RF2:** second run after success → `{ failed: null }`, no PUT, no DELETE beyond 404s.
  - entry ETag null → `failed.step "entry"`, no DELETE.
  - entry DELETE 412 → `failed.step "entry"`.
- [ ] **Step 2: Run** `npx vitest run lib/pod/delete.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement**; fence; `notes.md#deleting`.
- [ ] **Step 4: Run** the file, `npx vitest run test/guardrails.test.ts`, `npm run lint` — PASS.
- [ ] **Step 5: Commit** `feat(pod): deleteEntry — unlist, revalidate, unused media, then the entry`.

### Task 3: `deleteTrip`, integration proof, data-model §10

**Files:** Modify `lib/pod/delete.ts`, `lib/pod/delete.test.ts`, `lib/pod/notes.md`. Create `test/integration/pod-delete.integration.test.ts`. Modify `CLAUDE.md` (name the fourth integration file in the "file names are the durable form" paragraph; add `lib/pod/delete.ts` to the path-scoped e2e list); `docs/data-model.md` (§10 `### Deleting`: both orders, 404-is-done, `If-Match` everywhere but containers, the media path guard and the reference scan; a §14 change-log row).

**Interfaces — Produces:**
```ts
export type DeleteTripOptions = DeleteBase;
export function deleteTrip(opts: DeleteTripOptions): Promise<DeleteReport>;
```

Order:
1. **trip read** `readTripWithEtag`: 404 → gone; other failure → stop `trip`; null ETag → stop `trip`.
2. **diary**: `readDiaryWithEtag`; if it lists `${tripUrl}#it` (whatever the status), `removeTripFromDiary`. Diary 404 → skip. Failure → stop `diary`.
3. **index**: `deleteCurrent(entries.ttl)`; failure → stop `index`.
4. **revalidate** `[TAGS.diary, TAGS.trip(slug)]`, throw ignored.
5. **scan**: list `entries/` (404 → none); read each `.ttl` child (collect URLs, photos, ETags; `http`/`network` failure → stop `entries`; only parse/shape/schemaVersion/datatype/slug-mismatch make a child unreadable — deleted later via `deleteCurrent`, forcing `mediaKept = true`). Candidates = every entry photo + trip `coverImage`. `mediaInUse(skip = this trip's trip.ttl + every entry URL)`; incomplete → keep all.
6. **entries**: per entry, its unused media (whole containers, as in Task 2) then `deleteGuarded(entryUrl, etag)`; failure → stop `entry`.
7. `deleteGuarded(entries/, null)`, `deleteCurrent(track.geojson)`, cover media if unused, `deleteGuarded(trip.ttl, etag)`, `deleteGuarded(trips/<slug>/, null)`; failure → stop `trip`.
8. **revalidate** `[TAGS.diary, TAGS.trip(slug), ...entries.map(e => TAGS.entry(slug, e))]` in batches of ≤20; a throw → stop `revalidate`.
Returns `deletedEntries` = every entry URL deleted.

- [ ] **Step 1: Failing unit tests**, `describe("deleteTrip")`:
  - published trip with cover, one published + one draft entry, each with a photo: diary PUT (graph loses the `dy:trip` triple), `entries.ttl` DELETE, then media + entries, then `entries/`, `track.geojson`, cover media, `trip.ttl` (`if-match`), container — in that order; `deletedEntries` has both URLs.
  - draft trip still listed in the diary (stale row) → row removed.
  - **RF1:** the cover photo is also an entry photo in another trip → kept.
  - trip with 25 entries → final revalidate is two calls (20 + rest).
  - `entries/` 404 → completes. **RF2:** run twice → second `{ failed: null }`.
  - an entry DELETE 412 → `failed.step "entry"`, `trip.ttl` never DELETEd, `entries.ttl` already gone.
  - trip read 500 → `failed.step "trip"`, nothing written.
  - one entry malformed → trip still fully deleted, `mediaKept: true`.
- [ ] **Step 2: Failing integration test** `pod-delete.integration.test.ts` (self-provisioning like `pod-authoring.integration.test.ts`; skips with no Pod on :3001). Photos are **unique random bytes per run**. Case 1: published trip, two entries sharing one photo, `deleteEntry` on one → shared media still 200 for the owner, other entry still in `entries.ttl`. Case 2: `deleteTrip` → owner GET on `trip.ttl`, `trips/<slug>/`, both entries, the media files and container → 404; `readDiary` no longer lists it.
- [ ] **Step 3: Run** `npm run pod:dev &`, then `npx vitest run lib/pod/delete.test.ts test/integration/pod-delete.integration.test.ts` — FAIL, integration **ran** (not skipped).
- [ ] **Step 4: Implement**; §10 + §14; CLAUDE.md lines.
- [ ] **Step 5: Run** the same plus `npm run validate:fixtures` — PASS, integration not skipped.
- [ ] **Step 6: Commit** `feat(pod): deleteTrip — hide first, keep shared media; data-model §10`.

### Task 4: `ConfirmDialog`

**Files:** Create `components/studio/confirm-dialog/{confirm-dialog.tsx,index.ts,confirm-dialog.test.tsx,notes.md}`

**Interfaces — Produces:**
```ts
export interface ConfirmDialogProps {
  open: boolean;
  message: string;
  confirmLabel: string; // "Delete"
  onConfirm: () => void;
  onCancel: () => void;
}
export default function ConfirmDialog(props: ConfirmDialogProps): JSX.Element;
```
Behaviour: effect calls `showModal()` then `cancelRef.current.focus()` when `open` becomes true, `close()` when false. Cancel button is first in DOM. Both `cancel` and `close` events call `onCancel` when `open` is still true (Chrome's close-watcher may skip `cancel`), at most once per opening (a ref guard: Esc fires `cancel` then `close` before the parent re-renders). Styling: `m-auto` (preflight zeroes dialog margin), `max-w-sm border border-hairline bg-surface p-6 text-text`, `backdrop:bg-bg/70`; confirm button uses `destructive`. Callers render it outside any `<p>`.

- [ ] **Step 1: Failing tests.** jsdom 30 has no `showModal`/`close`: stub both on `HTMLDialogElement.prototype` in the test file (`close` dispatches `close`). Cases: open → `showModal` once, message visible, Cancel focused; Cancel → `onCancel` only; Delete → `onConfirm` only; dispatch `cancel` → `onCancel`; dispatch `close` while open → `onCancel` (**RF4**); dispatch `cancel` then `close` → `onCancel` exactly once; open→false → `close` called.
- [ ] **Step 2: Run** `npx vitest run components/studio/confirm-dialog` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `npm run lint`.
- [ ] **Step 5: Commit** `feat(studio): ConfirmDialog on the native <dialog>`.

### Task 5: `StudioHeader` and shell wiring

**Files:** Create `components/studio/studio-header/{studio-header.tsx,index.ts,studio-header.test.tsx,notes.md}`. Modify `components/studio/studio-shell/studio-shell.tsx` and its tests; `components/studio/studio-shell/notes.md#the-signed-in-as-line-is-load-bearing` (it now lives in the header, still owner-only); `app/(studio)/studio.css` (tap-target selectors `main …` → `:is(main, header) …`) and `app/(studio)/notes.md#touch-tap-targets`.

**Interfaces — Produces:**
```ts
export interface StudioHeaderProps {
  title: string;              // `${siteName} — studio`
  ownerWebId: string | null;  // shown as "Signed in as …" only when non-null (owner view)
  canSignOut: boolean;        // owner or not-owner
  onSignOut: () => void;
}
```
Header: `<header>` `sticky top-0 z-10 border-b border-hairline bg-bg`; inner `mx-auto flex max-w-2xl items-center justify-between gap-4 px-4 py-3 sm:px-8`; left column `min-w-0`: `<h1>` title, `<p className="truncate text-muted-foreground">`. Shell: header rendered above `<main>`; the `<h1>` and owner `Signed in as`/`Sign out` leave `Body`; the not-owner paragraphs stay but its Sign out moves to the header.

- [ ] **Step 1: Failing tests:** header shows title always; `ownerWebId` set → exact `Signed in as <id>.`; `canSignOut` → Sign out calls `onSignOut`; false → no button. Shell: owner → one `Signed in as` and one Sign out, both inside `banner`; not-owner → Sign out in `banner`, **no** `Signed in as` line; restoring/signed-out → title, no Sign out.
- [ ] **Step 2: Run** `npx vitest run components/studio/studio-header components/studio/studio-shell` — FAIL.
- [ ] **Step 3: Implement**; update moved queries in shell tests.
- [ ] **Step 4: Run** — PASS; `npm run lint && npm run typecheck`.
- [ ] **Step 5: Commit** `feat(studio): pinned header with sign-in line and sign out`.

### Task 6: Delete buttons on trip and entry rows

**Files:** Modify `components/studio/trips-list/trips-list.tsx` (+ test, `notes.md`), `components/studio/entries-list/entries-list.tsx` (+ test, `notes.md`).

**Interfaces — Consumes:** `deleteTrip`, `deleteEntry`, `DeleteReport` (Tasks 2–3); `ConfirmDialog` (Task 4); `revalidatePublicSite`; `clearDraft(localStorage, { webId, scope })` (`lib/studio/drafts`); `describe` (`lib/pod/result`).

Each readable row gets `Delete` beside Publish (skipped trips get none). Click → `ConfirmDialog` (outside the row's `<p>`) with the exact prompt (`row.entryCount` counts drafts). Confirm → button disabled, run the delete. Success → slug into a local `deleted` set, row hidden; `clearDraft` for each `deletedEntries` URL (try/catch for blocked storage; `webId` from `session.info.webId`); if `mediaKept`, show the media-kept copy. Failure → `role="alert"` failure copy; row stays.

- [ ] **Step 1: Failing tests** (mock `@/lib/pod/delete`): exact prompts (`its 2 entries`, `its 1 entry`, entry prompt); Cancel → not called; Confirm → called once with `{ podRoot, tripSlug[, entrySlug] }`, row gone; second click while pending impossible (disabled, **RF4**); failure → alert with step, row stays; success → `clearDraft` per `deletedEntries`; `mediaKept: true` → kept copy shown.
- [ ] **Step 2: Run** `npx vitest run components/studio/trips-list components/studio/entries-list` — FAIL.
- [ ] **Step 3: Implement** (extract a `DeleteAction` per list to stay under the render tendency).
- [ ] **Step 4: Run** — PASS; `npm run lint`.
- [ ] **Step 5: Commit** `feat(studio): delete trips and entries from their rows`.

### Task 7: End-to-end proof and the full gate

**Files:** Create `e2e/studio-delete.spec.ts`. Modify `e2e/studio-responsive.spec.ts` (measure controls in `:is(main, header)`); `docs/testing-gates.md` (name `studio-delete.spec.ts` and the new `lib/pod/delete.ts` path).

- [ ] **Step 1: Write** `studio-delete.spec.ts` (sign in via `e2e/sign-in.ts`, as `studio-authoring.spec.ts`):
  - header: create enough content (or set a tall viewport content) that `scrollY > 0` after scrolling, then `banner` top is 0.
  - create a trip with one entry; trip row `Delete`: dialog box centre within 2px of viewport centre; `getComputedStyle(dialog, "::backdrop").backgroundColor` alpha strictly in (0, 1); `Cancel` is `document.activeElement`.
  - Esc → dialog closed, row remains; Delete again → Delete → row gone; anonymous `fetch` of `trip.ttl` → 404; reload → not listed.
  - **RF5:** at 360px, set the header line's text to a 120-char WebID, then `document.documentElement.scrollWidth <= 360`; Sign out height ≥ 44 under `hasTouch`.
- [ ] **Step 2: Prove it can fail**: remove `backdrop:bg-bg/70` once, run `env -u CLAUDECODE -u AI_AGENT E2E_PORT=3007 npx playwright test e2e/studio-delete.spec.ts`, see the alpha assertion fail; restore; run — PASS.
- [ ] **Step 3: Full definition of done** on Node 22 with `npm run pod:dev &`: `npm test` (integration ran, `pod-delete` included), `lint`, `typecheck`, `validate:fixtures`, `check:vocab`, `check:commands`, `check:structure`, `build`, `size:public` (unchanged), `format:check`, `env -u CLAUDECODE -u AI_AGENT E2E_PORT=3007 npm run test:e2e`.
- [ ] **Step 4: Commit** `test(e2e): delete flow, centred dialog with backdrop, pinned header`.

## Accepted, not fixed

`proxy.ts` fails open when the diary lists no trips: deleting the *last* published trip and stopping before the final revalidate leaves its cached entry pages served until expiry. The post-hide revalidate narrows the window.

## After merge (owner)

Add a DELETE pass to the manual ESS check: `If-Match` on DELETE, ACR cleanup and 409 on a non-empty container are unverified on ACP.
