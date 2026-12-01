/** Deleting from the Pod. STUDIO ONLY, fenced like write.ts. Hide first, then
 *  unused media, then the document; 404 is done, so a re-run resumes.
 *  ./notes.md#deleting */
import { computeIndexFromRows, rowOfIndexEntry, serialiseIndex } from "./index-model";
import {
  entryUrl,
  readEntryWithEtag,
  readTrip,
  readTripIndexWithEtag,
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

class Stop {
  constructor(
    public step: DeleteStep,
    public url: string,
    public error: PodError,
  ) {}
}
const CONCURRENCY = 12;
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
  const trips = take(await listContainer(fetch, new URL("travel/trips/", withSlash(podRoot)).href));
  const tripDirs = (trips ?? []).filter((u) => u.endsWith("/"));
  const listings = await inBatches(tripDirs, async (dir) => {
    if (!skip.has(`${dir}trip.ttl`))
      use([take(await readTrip(`${dir}trip.ttl`, { fetch }))?.coverImage]);
    return take(await listContainer(fetch, `${dir}entries/`)) ?? [];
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

/** Returns whether any candidate was kept because the scan was incomplete. */
async function deleteUnusedMedia(fetch: PodFetch, podRoot: string, urls: string[], skip: string[]) {
  const candidates = new Set(
    urls.map((u) => mediaContainerOf(podRoot, u)).filter((c) => c !== null),
  );
  if (candidates.size === 0) return false;
  const scan = await mediaInUse(fetch, podRoot, new Set(skip));
  if (!scan.complete) return true;
  for (const c of candidates) if (!scan.inUse.has(c)) await deleteMediaContainer(fetch, c);
  return false;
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
  const body = await serialiseIndex(indexUrl, tripIri, computeIndexFromRows(kept), stamp);
  const written = await putGuarded(opts.fetch, indexUrl, body, { etag });
  if (!written.ok) throw new Stop("index", indexUrl, written.error);
}

/** The entry and its ETag; `null` entry when gone or unreadable (then `etag` is null). */
async function readForDelete(fetch: PodFetch, url: string) {
  const read = await readEntryWithEtag(url, { fetch });
  if (read.ok) {
    if (read.value.etag === null)
      throw new Stop("entry", url, { kind: "shape", url, issues: ["no ETag"] });
    return { entry: read.value.entry, etag: read.value.etag, unreadable: false };
  }
  if (read.error.kind === "network" || (read.error.kind === "http" && !isGone(read.error))) {
    throw new Stop("entry", url, read.error);
  }
  return { entry: null, etag: null, unreadable: !isGone(read.error) };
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
    const mediaKept =
      unreadable || (await deleteUnusedMedia(opts.fetch, opts.podRoot, urls, [url]));
    const removed = etag
      ? await deleteGuarded(opts.fetch, url, etag)
      : await deleteCurrent(opts.fetch, url);
    if (!removed.ok) throw new Stop("entry", url, removed.error);
    await revalidateOrStop(opts, tags, url);
    return { failed: null, deletedEntries: [url], mediaKept };
  } catch (cause) {
    if (cause instanceof Stop)
      return { failed: { step: cause.step, url: cause.url, error: cause.error } };
    const message = cause instanceof Error ? cause.message : String(cause);
    return { failed: { step: "entry", url, error: { kind: "network", url, message } } };
  }
}
