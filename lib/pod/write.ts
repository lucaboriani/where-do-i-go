/**
 * Authenticated Pod writes. STUDIO ONLY — never imported by app/(public);
 * enforced by no-restricted-imports. Writes go browser → Pod directly: no
 * server-side session, no service account, no route handler proxying a write,
 * so a full compromise of the hosting still cannot write a single entry.
 */
import { Parser } from "n3";
import { LDP } from "@/lib/vocab";
import { computeIndex, serialiseIndex } from "./index-model";
import { readEntry } from "./read";
import { err, ok, type Result } from "./result";
import type { PodFetch } from "./rdf";
import type { Entry } from "./schema";

/**
 * Every write carries a precondition: `If-None-Match: *` to create, `If-Match:
 * <etag>` to update. A BLIND PUT is how a phone tab left open for two days
 * silently reverts a week of edits (§10). Phase 0 confirmed both Community
 * Solid Server and Inrupt ESS honour these, rejecting a stale ETag with 412.
 */
export type Precondition = { create: true } | { etag: string };

export async function putGuarded(
  fetch: PodFetch,
  url: string,
  /**
   * Turtle, or binary. The media pipeline (phase 3) uploads image derivatives,
   * and they go through this function rather than a second hand-rolled PUT for
   * exactly the reason the precondition exists: a separate write path is a
   * blind write path waiting to happen.
   */
  body: string | Blob,
  precondition: Precondition,
  contentType = "text/turtle",
  /** Extra request headers — `Link: <ldp:BasicContainer>; rel="type"` when
   *  creating a container. Optional so that every guarded PUT in the project,
   *  container creation included, still goes through this one function: a
   *  second hand-rolled PUT elsewhere is a blind PUT waiting to happen. */
  extraHeaders?: Record<string, string>,
): Promise<Result<{ etag: string | null }>> {
  const headers: Record<string, string> = { ...extraHeaders, "content-type": contentType };
  if ("create" in precondition) headers["if-none-match"] = "*";
  else headers["if-match"] = precondition.etag;

  let res: Response;
  try {
    res = await fetch(url, { method: "PUT", headers, body });
  } catch (cause) {
    return err({
      kind: "network",
      url,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
  // 412 is the precondition doing its job: something changed underneath us.
  // Refetch and retry rather than forcing (§10).
  if (!res.ok) return err({ kind: "http", url, status: res.status });
  return ok({ etag: res.headers.get("etag") });
}

/** putGuarded, plus one HEAD when a successful PUT carried no ETag (ESS sends none).
 *  Documents only. ./notes.md#putdocument-recovers-the-etag-with-a-head */
export async function putDocument(
  fetch: PodFetch,
  url: string,
  body: string | Blob,
  precondition: Precondition,
  contentType = "text/turtle",
  extraHeaders?: Record<string, string>,
): Promise<Result<{ etag: string | null }>> {
  const put = await putGuarded(fetch, url, body, precondition, contentType, extraHeaders);
  if (!put.ok || put.value.etag) return put;
  try {
    const head = await fetch(url, {
      method: "HEAD",
      headers: { accept: "text/turtle" },
      cache: "no-store",
    });
    return ok({ etag: head.ok ? head.headers.get("etag") : null });
  } catch {
    return ok({ etag: null });
  }
}

/** `etag: null` is for containers only, which have no stable ETag to match. */
export async function deleteGuarded(
  fetch: PodFetch,
  url: string,
  etag: string | null,
): Promise<Result<null>> {
  const headers: Record<string, string> = {};
  if (typeof etag === "string") headers["if-match"] = etag;
  let res: Response;
  try {
    res = await fetch(url, { method: "DELETE", headers });
  } catch (cause) {
    return err({
      kind: "network",
      url,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
  // 404 is done: the goal is absence, so a retry after a half-finished delete succeeds.
  if (!res.ok && res.status !== 404) return err({ kind: "http", url, status: res.status });
  return ok(null);
}

/** HEAD for the current ETag, then deleteGuarded with it. HEAD 404 is done. */
export async function deleteCurrent(fetch: PodFetch, url: string): Promise<Result<null>> {
  let head: Response;
  try {
    head = await fetch(url, { method: "HEAD" });
  } catch (cause) {
    return err({
      kind: "network",
      url,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
  if (head.status === 404) return ok(null);
  if (!head.ok) return err({ kind: "http", url, status: head.status });
  const etag = head.headers.get("etag");
  if (!etag) return err({ kind: "shape", url, issues: ["HEAD returned no ETag"] });
  return deleteGuarded(fetch, url, etag);
}

/** Enumerate a container via ldp:contains. Authenticated, because the studio
 *  must see drafts — and because phase 0 showed a container listing can be
 *  closed to anonymous readers to stop draft slugs leaking. */
export async function listContainer(
  fetch: PodFetch,
  containerUrl: string,
): Promise<Result<string[]>> {
  let res: Response;
  try {
    res = await fetch(containerUrl, { headers: { accept: "text/turtle" } });
  } catch (cause) {
    return err({
      kind: "network",
      url: containerUrl,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
  if (!res.ok) return err({ kind: "http", url: containerUrl, status: res.status });
  try {
    const quads = new Parser({ baseIRI: containerUrl }).parse(await res.text());
    return ok(quads.filter((q) => q.predicate.value === LDP.contains).map((q) => q.object.value));
  } catch (cause) {
    return err({
      kind: "parse",
      url: containerUrl,
      message: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export type RebuildReport = {
  read: number;
  published: number;
  skipped: { url: string; reason: string }[];
  indexUrl: string;
};

/**
 * Regenerate a trip's index from the entries themselves: the recovery path for
 * every partial-write failure in §10, and the migration tool when
 * `dy:schemaVersion` increments. Deliberately tolerant.
 * ./notes.md#rebuildindex-is-the-recovery-path-and-it-is-deliberately-tolerant
 */
export async function rebuildIndex(opts: {
  fetch: PodFetch;
  tripIri: string;
  entriesContainer: string;
  indexUrl: string;
  now?: () => string;
}): Promise<Result<RebuildReport>> {
  const listed = await listContainer(opts.fetch, opts.entriesContainer);
  if (!listed.ok) return listed;

  const entries: Entry[] = [];
  const skipped: { url: string; reason: string }[] = [];

  // Concurrently, not in a loop. data-model.md §13 item 6 after phase 0: "200
  // sequential reads against a hosted Pod over real RTT … rebuildIndex must
  // read concurrently regardless." Phase 0 measured 0.6s at concurrency 12 vs
  // 1.1s serially on localhost, where RTT is zero — over a network the serial
  // version is 200 x RTT.
  const CONCURRENCY = 12;
  const urls = listed.value.filter((u) => u.endsWith(".ttl"));
  for (let i = 0; i < urls.length; i += CONCURRENCY) {
    const batch = await Promise.all(
      urls
        .slice(i, i + CONCURRENCY)
        .map(async (url) => [url, await readEntry(url, { fetch: opts.fetch })] as const),
    );
    for (const [url, r] of batch) {
      if (r.ok) entries.push(r.value);
      // One malformed entry is skipped and reported, never fatal: a single bad
      // resource must not make the whole trip unrecoverable.
      else skipped.push({ url, reason: r.error.kind });
    }
  }

  const computed = computeIndex(entries);
  const modified = (opts.now ?? (() => new Date().toISOString().replace("Z", "+00:00")))();
  const body = await serialiseIndex(opts.indexUrl, opts.tripIri, computed, modified);

  // Read the current index to obtain its ETag; absent means create.
  let etag: string | null = null;
  let exists = false;
  try {
    const head = await opts.fetch(opts.indexUrl, { method: "HEAD" });
    exists = head.ok;
    etag = head.headers.get("etag");
  } catch {
    exists = false;
  }

  const written = await putGuarded(
    opts.fetch,
    opts.indexUrl,
    body,
    exists && etag ? { etag } : { create: true },
  );
  if (!written.ok) return written;

  return ok({
    read: urls.length,
    published: computed.entryCount,
    skipped,
    indexUrl: opts.indexUrl,
  });
}
