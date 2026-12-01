/** Deleting from the Pod. STUDIO ONLY, fenced like write.ts. Hide first, then
 *  unused media, then the document; 404 is done, so a re-run resumes.
 *  ./notes.md#deleting */
import { readDiaryWithEtag, removeTripFromDiary } from "./diary";
import { computeIndexFromRows, rowOfIndexEntry, serialiseIndex } from "./index-model";
import {
  diaryUrl,
  entriesContainerUrl,
  entryUrl,
  readEntryWithEtag,
  readTrip,
  readTripIndexWithEtag,
  readTripWithEtag,
  tripIndexUrl,
  tripUrl,
} from "./read";
import type { PodError, Result } from "./result";
import { TAGS } from "./tags";
import { deleteCurrent, deleteGuarded, listContainer, putGuarded } from "./write";
import type { PodFetch } from "./rdf";
import type { Entry } from "./schema";

export type DeleteStep =
  "diary" | "index" | "scan" | "media" | "entry" | "entries" | "trip" | "revalidate";
export type DeleteReport =
  | { failed: null; deletedEntries: string[]; mediaKept: boolean }
  | { failed: { step: DeleteStep; url: string; error: PodError } };
type DeleteBase = {
  fetch: PodFetch;
  podRoot: string;
  tripSlug: string;
  revalidate: (tags: string[]) => void | Promise<void>;
  now?: () => Date;
};
export type DeleteEntryOptions = DeleteBase & { entrySlug: string };
export type DeleteTripOptions = DeleteBase;

class Stop {
  constructor(
    public step: DeleteStep,
    public url: string,
    public error: PodError,
  ) {}
}
const CONCURRENCY = 12;
const TAG_BATCH = 20;
const isGone = (e: PodError) => e.kind === "http" && e.status === 404;
const withSlash = (root: string) => (root.endsWith("/") ? root : `${root}/`);
// Same rule as mediaContainer in lib/media/upload.ts; not imported, so this module
// does not pull access.ts and the media targets in. Keep the two in step.
const mediaRoot = (podRoot: string) => new URL("travel/media/", withSlash(podRoot)).href;

/** `<root>travel/media/<hash>/` for a well-formed media file URL, else null. */
export function mediaContainerOf(podRoot: string, fileUrl: string): string | null {
  if (/[?#]/.test(fileUrl)) return null;
  let href: string;
  try {
    href = new URL(fileUrl).href;
  } catch {
    return null;
  }
  const root = mediaRoot(podRoot);
  if (!href.startsWith(root)) return null;
  const match = /^([^/]+)\/[^/]+$/.exec(href.slice(root.length));
  return match ? `${root}${match[1]}/` : null;
}

async function inBatches<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    out.push(...(await Promise.all(items.slice(i, i + CONCURRENCY).map(fn))));
  }
  return out;
}

const photoUrlsOf = (entry: Entry) =>
  entry.sections.flatMap((s) => s.photos).flatMap((p) => [p.contentUrl, p.thumbnailUrl ?? ""]);

/** Media container URLs referenced by any trip cover or entry photo, skipping the
 *  given document URLs. `complete: false` if any read other than 404 failed.
 *  Reads concurrently in batches of 12, as `rebuildIndex` does. */
export async function mediaInUse(
  fetch: PodFetch,
  podRoot: string,
  skip: ReadonlySet<string>,
): Promise<{ inUse: Set<string>; complete: boolean }> {
  const inUse = new Set<string>();
  let complete = true;
  const take = <T>(r: Result<T>): T | null => {
    if (!r.ok && !isGone(r.error)) complete = false;
    return r.ok ? r.value : null;
  };
  const use = (urls: (string | undefined)[]) => {
    for (const u of urls) {
      const container = u ? mediaContainerOf(podRoot, u) : null;
      if (container) inUse.add(container);
    }
  };
  const root = withSlash(podRoot);
  const tripsRoot = new URL("travel/trips/", root).href;
  const trips = take(await listContainer(fetch, tripsRoot)) ?? [];
  const slugs = trips
    .filter((u) => u.startsWith(tripsRoot) && /^[^/]+\/$/.test(u.slice(tripsRoot.length)))
    .map((u) => decodeURIComponent(u.slice(tripsRoot.length, -1)));
  const listings = await inBatches(slugs, async (slug) => {
    const trip = tripUrl(root, slug);
    if (!skip.has(trip)) use([take(await readTrip(trip, { fetch }))?.coverImage]);
    return take(await listContainer(fetch, entriesContainerUrl(root, slug))) ?? [];
  });
  const entries = listings.flat().filter((u) => u.endsWith(".ttl") && !skip.has(u));
  await inBatches(entries, async (url) => {
    const entry = take(await readEntryWithEtag(url, { fetch }))?.entry;
    if (entry) use(photoUrlsOf(entry));
  });
  return { inUse, complete };
}

/** Empty an unused media container of every child — strays included — then it. */
async function deleteMediaContainer(fetch: PodFetch, container: string): Promise<void> {
  const listed = await listContainer(fetch, container);
  if (!listed.ok && isGone(listed.error)) return;
  if (!listed.ok) throw new Stop("media", container, listed.error);
  for (const child of listed.value) {
    const gone = await deleteCurrent(fetch, child);
    if (!gone.ok) throw new Stop("media", child, gone.error);
  }
  const removed = await deleteGuarded(fetch, container, null);
  if (!removed.ok) throw new Stop("media", container, removed.error);
}

const containersOf = (podRoot: string, urls: string[]) =>
  new Set(urls.map((u) => mediaContainerOf(podRoot, u)).filter((c) => c !== null));

/** The candidates' containers nothing outside `skip` uses; null if the scan was incomplete. */
async function unusedMedia(fetch: PodFetch, podRoot: string, urls: string[], skip: string[]) {
  const candidates = containersOf(podRoot, urls);
  if (candidates.size === 0) return new Set<string>();
  const scan = await mediaInUse(fetch, podRoot, new Set(skip));
  return scan.complete ? new Set([...candidates].filter((c) => !scan.inUse.has(c))) : null;
}

async function deleteMediaOf(
  fetch: PodFetch,
  podRoot: string,
  urls: string[],
  unused: Set<string>,
) {
  for (const c of containersOf(podRoot, urls))
    if (unused.has(c)) await deleteMediaContainer(fetch, c);
}

/** Delete the media containers of `urls` that no trip cover or entry photo uses.
 *  Incomplete scan: nothing deleted, `kept`. Never throws. ./notes.md#deleting */
export async function pruneUnusedMedia(
  fetch: PodFetch,
  podRoot: string,
  urls: readonly string[],
): Promise<{ ok: true; deleted: string[]; kept: boolean } | { ok: false; error: PodError }> {
  try {
    const list = [...urls];
    const unused = await unusedMedia(fetch, podRoot, list, []);
    if (unused === null) return { ok: true, deleted: [], kept: true };
    await deleteMediaOf(fetch, podRoot, list, unused);
    return { ok: true, deleted: [...unused], kept: false };
  } catch (cause) {
    if (cause instanceof Stop) return { ok: false, error: cause.error };
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, error: { kind: "network", url: podRoot, message } };
  }
}

/** Remove the entry's row from `entries.ttl`. No index, or no row: no write. */
async function unlistEntry(opts: DeleteEntryOptions, url: string): Promise<void> {
  const indexUrl = tripIndexUrl(opts.podRoot, opts.tripSlug);
  const read = await readTripIndexWithEtag(indexUrl, { fetch: opts.fetch });
  if (!read.ok && isGone(read.error)) return;
  if (!read.ok) throw new Stop("index", indexUrl, read.error);
  const rows = read.value.index.entries.map(rowOfIndexEntry);
  const kept = rows.filter((r) => r.slug !== opts.entrySlug && r.entryResource !== `${url}#it`);
  if (kept.length === rows.length) return;
  const { etag } = read.value;
  if (!etag)
    throw new Stop("index", indexUrl, { kind: "shape", url: indexUrl, issues: ["no ETag"] });
  const stamp = (opts.now ?? (() => new Date()))().toISOString().replace("Z", "+00:00");
  const tripIri = `${tripUrl(opts.podRoot, opts.tripSlug)}#it`;
  const body = await serialiseIndex(indexUrl, tripIri, computeIndexFromRows(kept), stamp).catch(
    (cause: unknown) => {
      const issues = [cause instanceof Error ? cause.message : String(cause)];
      throw new Stop("index", indexUrl, { kind: "shape", url: indexUrl, issues });
    },
  );
  const written = await putGuarded(opts.fetch, indexUrl, body, { etag });
  if (!written.ok) throw new Stop("index", indexUrl, written.error);
}

/** The entry and its ETag; `null` entry when gone or unreadable (then `etag` is null). */
async function readForDelete(fetch: PodFetch, url: string, step: DeleteStep = "entry") {
  const read = await readEntryWithEtag(url, { fetch });
  if (read.ok) {
    if (read.value.etag === null)
      throw new Stop(step, url, { kind: "shape", url, issues: ["no ETag"] });
    return { entry: read.value.entry, etag: read.value.etag, unreadable: false };
  }
  if (read.error.kind === "network" || (read.error.kind === "http" && !isGone(read.error))) {
    throw new Stop(step, url, read.error);
  }
  return { entry: null, etag: null, unreadable: !isGone(read.error) };
}

/** Under the read's ETag, or HEAD + If-Match when there was none to read. */
async function removeDoc(fetch: PodFetch, url: string, etag: string | null, step: DeleteStep) {
  const removed = etag ? await deleteGuarded(fetch, url, etag) : await deleteCurrent(fetch, url);
  if (!removed.ok) throw new Stop(step, url, removed.error);
}

async function revalidateOrStop(opts: DeleteBase, tags: string[], url: string): Promise<void> {
  try {
    await opts.revalidate(tags);
  } catch (cause) {
    const message = `revalidation hook failed: ${cause instanceof Error ? cause.message : String(cause)}`;
    throw new Stop("revalidate", url, { kind: "network", url, message });
  }
}

export async function deleteEntry(opts: DeleteEntryOptions): Promise<DeleteReport> {
  const url = entryUrl(opts.podRoot, opts.tripSlug, opts.entrySlug);
  const tags = [TAGS.trip(opts.tripSlug), TAGS.entry(opts.tripSlug, opts.entrySlug)];
  try {
    const { entry, etag, unreadable } = await readForDelete(opts.fetch, url);
    await unlistEntry(opts, url);
    await revalidateOrStop(opts, tags, url).catch(() => undefined);
    const urls = entry ? photoUrlsOf(entry) : [];
    const unused = await unusedMedia(opts.fetch, opts.podRoot, urls, [url]);
    await deleteMediaOf(opts.fetch, opts.podRoot, urls, unused ?? new Set());
    await removeDoc(opts.fetch, url, etag, "entry");
    await revalidateOrStop(opts, tags, url);
    return { failed: null, deletedEntries: [url], mediaKept: unreadable || unused === null };
  } catch (cause) {
    return failedAt(cause, "entry", url);
  }
}

/** A Stop as its report; anything else, unexpected, as a network failure at `step`. */
function failedAt(cause: unknown, step: DeleteStep, url: string): DeleteReport {
  if (cause instanceof Stop)
    return { failed: { step: cause.step, url: cause.url, error: cause.error } };
  const message = cause instanceof Error ? cause.message : String(cause);
  return { failed: { step, url, error: { kind: "network", url, message } } };
}

/** The trip's cover and ETag. Gone: nothing to read, the rest still runs (a resume). */
async function readTripForDelete(fetch: PodFetch, url: string) {
  const read = await readTripWithEtag(url, { fetch });
  if (!read.ok && isGone(read.error)) return { cover: undefined, etag: null };
  if (!read.ok) throw new Stop("trip", url, read.error);
  if (!read.value.etag) throw new Stop("trip", url, { kind: "shape", url, issues: ["no ETag"] });
  return { cover: read.value.trip.coverImage, etag: read.value.etag };
}

/** Drop the trip's `dy:trip` row from the diary, whatever its status. No diary: no write. */
async function unlistTrip(fetch: PodFetch, podRoot: string, tripIri: string): Promise<void> {
  const url = diaryUrl(podRoot);
  const read = await readDiaryWithEtag(podRoot, { fetch });
  if (!read.ok && isGone(read.error)) return;
  if (!read.ok) throw new Stop("diary", url, read.error);
  if (!read.value.diary.trips.includes(tripIri)) return;
  const removed = await removeTripFromDiary({ fetch, podRoot, tripIri });
  if (!removed.ok) throw new Stop("diary", url, removed.error);
}

/** Every entry document under `entries/`, read for its photos and ETag. Gone ones drop out. */
async function scanEntries(fetch: PodFetch, dir: string) {
  const listed = await listContainer(fetch, dir);
  if (!listed.ok && isGone(listed.error)) return [];
  if (!listed.ok) throw new Stop("entries", dir, listed.error);
  const urls = listed.value.filter((u) => u.startsWith(dir) && u.endsWith(".ttl"));
  const read = await inBatches(urls, async (url) => ({
    url,
    slug: decodeURIComponent(url.slice(dir.length, -".ttl".length)),
    ...(await readForDelete(fetch, url, "entries")),
  }));
  return read.filter((e) => e.entry !== null || e.unreadable);
}

async function revalidateInBatches(opts: DeleteBase, tags: string[], url: string) {
  for (let i = 0; i < tags.length; i += TAG_BATCH) {
    await revalidateOrStop(opts, tags.slice(i, i + TAG_BATCH), url);
  }
}

export async function deleteTrip(opts: DeleteTripOptions): Promise<DeleteReport> {
  const { fetch, podRoot, tripSlug } = opts;
  const trip = tripUrl(podRoot, tripSlug);
  const dir = entriesContainerUrl(podRoot, tripSlug);
  const tags = [TAGS.diary, TAGS.trip(tripSlug)];
  try {
    const { cover, etag } = await readTripForDelete(fetch, trip);
    await unlistTrip(fetch, podRoot, `${trip}#it`);
    await removeDoc(fetch, tripIndexUrl(podRoot, tripSlug), null, "index");
    await revalidateOrStop(opts, tags, trip).catch(() => undefined);
    const entries = await scanEntries(fetch, dir);
    const photos = (e: (typeof entries)[number]) => (e.entry ? photoUrlsOf(e.entry) : []);
    const skip = [trip, ...entries.map((e) => e.url)];
    const unused = await unusedMedia(
      fetch,
      podRoot,
      [...entries.flatMap(photos), cover ?? ""],
      skip,
    );
    for (const e of entries) {
      await deleteMediaOf(fetch, podRoot, photos(e), unused ?? new Set());
      await removeDoc(fetch, e.url, e.etag, "entry");
    }
    await removeTripShell(fetch, podRoot, { trip, dir, etag, cover, unused });
    await revalidateInBatches(
      opts,
      [...tags, ...entries.map((e) => TAGS.entry(tripSlug, e.slug))],
      trip,
    );
    const mediaKept = unused === null || entries.some((e) => e.unreadable);
    return { failed: null, deletedEntries: entries.map((e) => e.url), mediaKept };
  } catch (cause) {
    return failedAt(cause, "trip", trip);
  }
}

type Shell = {
  trip: string;
  dir: string;
  etag: string | null;
  cover?: string;
  unused: Set<string> | null;
};

/** `entries/`, the track, the cover if unused, `trip.ttl`, then the trip container. */
async function removeTripShell(fetch: PodFetch, podRoot: string, s: Shell): Promise<void> {
  const container = new URL("./", s.trip).href;
  const gone = await deleteGuarded(fetch, s.dir, null);
  if (!gone.ok) throw new Stop("trip", s.dir, gone.error);
  await removeDoc(fetch, new URL("track.geojson", container).href, null, "trip");
  await deleteMediaOf(fetch, podRoot, s.cover ? [s.cover] : [], s.unused ?? new Set());
  await removeDoc(fetch, s.trip, s.etag, "trip");
  const shell = await deleteGuarded(fetch, container, null);
  if (!shell.ok) throw new Stop("trip", container, shell.error);
}
