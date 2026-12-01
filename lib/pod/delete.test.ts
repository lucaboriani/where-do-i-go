import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw";
import { triples } from "@/test/graph";
import { DCTERMS, DY, NS, XSD } from "@/lib/vocab";
import { TAGS } from "@/lib/pod/tags";
import type { PodError } from "@/lib/pod/result";

/**
 * lib/pod/delete.ts at the HTTP boundary: an in-memory Pod over MSW that
 * lists containers from what it holds, enforces If-Match, refuses to delete a
 * non-empty container (409, as CSS does) and records every request in order.
 */

/* ------------------------------------------------------- normative fixtures */

const doc = readFileSync("docs/data-model.md", "utf8");
const blocks = [...doc.matchAll(/```turtle\n([\s\S]*?)```/g)].map((m) => m[1]);
const DIARY = blocks[0];
const TRIP = blocks[1];
const ENTRY = blocks[2];
const INDEX = blocks[3];
if (!DIARY?.includes("dy:Diary") || !TRIP?.includes("dy:Trip") || !ENTRY?.includes("dy:Entry") || !INDEX?.includes("dy:TripIndex")) {
  throw new Error("docs/data-model.md §7 blocks not found at the expected index");
}

/** Fails if the anchor is absent, so a drifted fixture cannot pass unmodified. */
function mutate(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw new Error(`fixture anchor did not match: ${from}`);
  return source.replaceAll(from, to);
}
const tail = (source: string, anchor: string) => {
  const at = source.indexOf(anchor);
  if (at < 0) throw new Error(`fixture anchor did not match: ${anchor}`);
  return source.slice(at);
};

const PHOTO = tail(ENTRY, "<#section-2-photo-1>\n    a schema:ImageObject");
const ROW = tail(INDEX, "<#e-2026-03-29-arrival>\n");

/** The §7.3 entry, re-slugged, with one photo per media hash given. */
function entryTtl(slug: string, hashes: string[], opts: { draft?: boolean } = {}): string {
  let t = mutate(ENTRY, '"2026-03-29-arrival"', `"${slug}"`);
  if (opts.draft) t = mutate(t, "dy:status            dy:Published", "dy:status            dy:Draft");
  t = mutate(t, "6f2a1c8e", hashes[0]);
  const ids = hashes.map((_, i) => `<#section-2-photo-${i + 1}>`);
  t = mutate(t, "schema:image <#section-2-photo-1> .", `schema:image ${ids.join(", ")} .`);
  for (const [i, hash] of hashes.entries()) {
    if (i === 0) continue;
    let p = mutate(PHOTO, "section-2-photo-1", `section-2-photo-${i + 1}`);
    p = mutate(mutate(p, "6f2a1c8e", hash), "dy:sortOrder          1", `dy:sortOrder          ${i + 1}`);
    t += `\n${p}`;
  }
  return t;
}

/** The §7.2 trip, re-slugged, its cover pointing at the given media hash. */
const tripTtl = (slug: string, coverHash: string) =>
  mutate(mutate(TRIP, '"2026-japan"', `"${slug}"`), "6f2a1c8e", coverHash);

/** The §7.4 index with a second, fully described row for the nara entry. */
const NARA_ROW = mutate(
  mutate(mutate(ROW, "2026-03-29-arrival", "2026-03-31-nara"), "First night in Shinjuku", "Deer"),
  "6f2a1c8e",
  "d00d0001",
);
const INDEX_TWO_ROWS = `${INDEX}\n${NARA_ROW}`;

/* ------------------------------------------------------------------ the Pod */

const POD = "https://pod.test.example/";
const TRIP_SLUG = "2026-japan";
const ENTRY_SLUG = "2026-03-29-arrival";
const TRIP_DIR = `${POD}travel/trips/${TRIP_SLUG}/`;
const INDEX_URL = `${TRIP_DIR}entries.ttl`;
const ENTRY_URL = `${TRIP_DIR}entries/${ENTRY_SLUG}.ttl`;
const NARA_URL = `${TRIP_DIR}entries/2026-03-31-nara.ttl`;
const MEDIA = `${POD}travel/media/`;
const A = "6f2a1c8e"; // the deleted entry's first photo
const B = "9b3d0e11"; // its second
const NOW = new Date("2026-12-01T10:00:00Z");

type Logged = { method: string; url: string; headers: Record<string, string>; status: number };
type PodOptions = { fail?: Record<string, number | "network">; noEtag?: string[] };

function fakePod(initial: Record<string, string>, options: PodOptions = {}) {
  const docs = new Map<string, { body: string; etag: string }>();
  const containers = new Set<string>();
  const log: Logged[] = [];
  let version = 0;
  const seed = (url: string, body: string) => {
    docs.set(url, { body, etag: `"v${++version}"` });
    for (let i = url.indexOf("/", POD.length); i >= 0; i = url.indexOf("/", i + 1)) {
      containers.add(url.slice(0, i + 1));
    }
  };
  for (const [url, body] of Object.entries(initial)) seed(url, body);

  const children = (c: string) =>
    [...docs.keys(), ...containers].filter((u) => u !== c && u.startsWith(c) && !u.slice(c.length, -1).includes("/"));
  const listing = (c: string) => `@prefix ldp: <${NS.ldp}> .
<> a ldp:BasicContainer, ldp:Container${children(c).length ? ` ;\n  ldp:contains ${children(c).map((u) => `<${u.slice(c.length)}>`).join(", ")}` : ""} .
`;
  const headersFor = (url: string, etag: string): Record<string, string> =>
    options.noEtag?.includes(url) ? { "content-type": "text/turtle" } : { "content-type": "text/turtle", etag };

  const answer = (request: Request): Response => {
    const { method, url } = request;
    const failure = options.fail?.[`${method} ${url}`];
    if (failure === "network") return HttpResponse.error();
    if (failure !== undefined) return new HttpResponse(null, { status: failure });
    const held = docs.get(url);
    const ifMatch = request.headers.get("if-match");
    if (url.endsWith("/")) {
      if (!containers.has(url)) return new HttpResponse(null, { status: 404 });
      if (method === "GET") return HttpResponse.text(listing(url), { headers: { "content-type": "text/turtle" } });
      if (method === "DELETE") {
        if (children(url).length) return new HttpResponse(null, { status: 409 });
        containers.delete(url);
        return new HttpResponse(null, { status: 204 });
      }
      return new HttpResponse(null, { status: 405 });
    }
    if (method === "PUT") {
      if (ifMatch !== null && held?.etag !== ifMatch) return new HttpResponse(null, { status: 412 });
      return new HttpResponse(null, { status: 205 });
    }
    if (!held) return new HttpResponse(null, { status: 404 });
    if (method === "GET") return HttpResponse.text(held.body, { headers: headersFor(url, held.etag) });
    if (method === "HEAD") return new HttpResponse(null, { headers: headersFor(url, held.etag) });
    if (method === "DELETE") {
      if (ifMatch !== null && held.etag !== ifMatch) return new HttpResponse(null, { status: 412 });
      docs.delete(url);
      return new HttpResponse(null, { status: 204 });
    }
    return new HttpResponse(null, { status: 405 });
  };

  const puts = new Map<string, string>();
  const handle = async ({ request }: { request: Request }) => {
    const body = request.method === "PUT" ? await request.clone().text() : "";
    const response = answer(request);
    if (request.method === "PUT" && response.status === 205) seed(request.url, body);
    log.push({
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      status: response.status,
    });
    if (request.method === "PUT") puts.set(request.url, body);
    return response;
  };
  server.use(http.all(`${POD}*`, handle));

  const revalidated: string[][] = [];
  const revalidate = (tags: string[]) => {
    revalidated.push(tags);
    log.push({ method: "REVALIDATE", url: tags.join(" "), headers: {}, status: 0 });
  };
  return {
    log,
    revalidated,
    revalidate,
    puts,
    has: (url: string) => docs.has(url) || containers.has(url),
    etagOf: (url: string) => docs.get(url)?.etag,
    mutations: () => log.filter((r) => r.method !== "GET"),
    deletes: () => log.filter((r) => r.method === "DELETE"),
    mediaDeletes: () => log.filter((r) => r.method === "DELETE" && r.url.startsWith(MEDIA)),
  };
}

/** The default Pod: one trip, the entry being deleted (photos A and B), its
 *  sibling nara (its own photo), and the trip cover in a third container. */
function world(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [`${TRIP_DIR}trip.ttl`]: tripTtl(TRIP_SLUG, "c0ffee00"),
    [INDEX_URL]: INDEX_TWO_ROWS,
    [ENTRY_URL]: entryTtl(ENTRY_SLUG, [A, B]),
    [NARA_URL]: entryTtl("2026-03-31-nara", ["d00d0001"]),
    [`${MEDIA}${A}/web.webp`]: "a-web",
    [`${MEDIA}${A}/thumb.webp`]: "a-thumb",
    [`${MEDIA}${B}/web.webp`]: "b-web",
    [`${MEDIA}${B}/thumb.webp`]: "b-thumb",
    [`${MEDIA}c0ffee00/web.webp`]: "cover",
    [`${MEDIA}d00d0001/web.webp`]: "nara-web",
    [`${MEDIA}d00d0001/thumb.webp`]: "nara-thumb",
    ...extra,
  };
}

/* ----------------------------------------------------------- the interface */

type DeleteStep = "diary" | "index" | "scan" | "media" | "entry" | "entries" | "trip" | "revalidate";
type DeleteReport =
  | { failed: null; deletedEntries: string[]; mediaKept: boolean }
  | { failed: { step: DeleteStep; url: string; error: PodError } };
type Mod = {
  deleteEntry: (opts: {
    fetch: typeof globalThis.fetch;
    podRoot: string;
    tripSlug: string;
    entrySlug: string;
    revalidate: (tags: string[]) => void | Promise<void>;
    now?: () => Date;
  }) => Promise<DeleteReport>;
  deleteTrip: (opts: {
    fetch: typeof globalThis.fetch;
    podRoot: string;
    tripSlug: string;
    revalidate: (tags: string[]) => void | Promise<void>;
    now?: () => Date;
  }) => Promise<DeleteReport>;
  mediaContainerOf: (podRoot: string, fileUrl: string) => string | null;
};
/** Dynamic, so a missing module fails each test on its own terms. */
const load = async () => (await import("@/lib/pod/delete")) as unknown as Mod;

const podFetch: typeof globalThis.fetch = (...args) => globalThis.fetch(...args);
const TAGS_SENT = [TAGS.trip(TRIP_SLUG), TAGS.entry(TRIP_SLUG, ENTRY_SLUG)];

async function run(pod: ReturnType<typeof fakePod>, revalidate = pod.revalidate) {
  const { deleteEntry } = await load();
  return deleteEntry({
    fetch: podFetch,
    podRoot: POD,
    tripSlug: TRIP_SLUG,
    entrySlug: ENTRY_SLUG,
    revalidate,
    now: () => NOW,
  });
}

/** Every document DELETE carries If-Match; only containers go unconditionally. */
function expectNoBlindDocumentDelete(pod: ReturnType<typeof fakePod>) {
  for (const d of pod.deletes()) {
    if (!d.url.endsWith("/")) expect(d.headers["if-match"], d.url).toBeTruthy();
  }
}

/** The media container's files: each HEAD then DELETE with that ETag, then
 *  the container itself, unconditionally, after all of them. */
function expectContainerEmptiedThenDeleted(pod: ReturnType<typeof fakePod>, files: string[], etags: string[]) {
  const at = (method: string, url: string) => pod.log.findIndex((r) => r.method === method && r.url === url);
  const container = files[0].slice(0, files[0].lastIndexOf("/") + 1);
  const containerDelete = at("DELETE", container);
  expect(containerDelete, container).toBeGreaterThan(-1);
  expect(pod.log[containerDelete].headers["if-match"]).toBeUndefined();
  for (const [i, file] of files.entries()) {
    const del = at("DELETE", file);
    expect(del, file).toBeGreaterThan(-1);
    expect(at("HEAD", file)).toBeLessThan(del);
    expect(pod.log[del].headers["if-match"]).toBe(etags[i]);
    expect(del).toBeLessThan(containerDelete);
  }
  expect(pod.has(container)).toBe(false);
}

/* ---------------------------------------------------------- mediaContainerOf */

describe("mediaContainerOf", () => {
  const ROOT = "https://pod.test.example/alice/";
  const M = `${ROOT}travel/media/`;
  it.each([
    ["a foreign host", "https://evil.example/alice/travel/media/abc/web.webp"],
    ["the media root itself", M],
    ["a media container, no file", `${M}abc/`],
    ["a dot-dot escape", `${M}../trips/x/trip.ttl`],
    ["an encoded dot-dot escape", `${M}%2e%2e/x`],
    ["a query", `${M}abc/web.webp?q`],
    ["a fragment", `${M}abc/web.webp#f`],
    ["a nested path", `${M}a/b/c.webp`],
    ["not a URL", "not a url"],
  ])("rejects %s", async (_label, url) => {
    const { mediaContainerOf } = await load();
    expect(mediaContainerOf(ROOT, url)).toBeNull();
  });

  it("maps a media file to its container, with or without the root's trailing slash", async () => {
    const { mediaContainerOf } = await load();
    expect(mediaContainerOf(ROOT, `${M}abc/web.webp`)).toBe(`${M}abc/`);
    expect(mediaContainerOf(ROOT.slice(0, -1), `${M}abc/web.webp`)).toBe(`${M}abc/`);
  });
});

/* --------------------------------------------------------------- deleteEntry */

describe("deleteEntry", () => {
  it("unlists, revalidates, deletes unused media, then the entry — in that order", async () => {
    const pod = fakePod(world());
    const indexEtag = pod.etagOf(INDEX_URL);
    const entryEtag = pod.etagOf(ENTRY_URL);
    const fileEtags = [A, B].map((h) => [pod.etagOf(`${MEDIA}${h}/web.webp`), pod.etagOf(`${MEDIA}${h}/thumb.webp`)]);

    const report = await run(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [ENTRY_URL], mediaKept: false });
    const m = pod.mutations();
    expect(m[0]).toMatchObject({ method: "PUT", url: INDEX_URL });
    expect(m[0].headers["if-match"]).toBe(indexEtag);
    expect(m[1]).toMatchObject({ method: "REVALIDATE", url: TAGS_SENT.join(" ") });
    expect(m.at(-2)).toMatchObject({ method: "DELETE", url: ENTRY_URL });
    expect(m.at(-2)?.headers["if-match"]).toBe(entryEtag);
    expect(m.at(-1)).toMatchObject({ method: "REVALIDATE", url: TAGS_SENT.join(" ") });
    expect(pod.revalidated).toEqual([TAGS_SENT, TAGS_SENT]);

    for (const [i, h] of [A, B].entries()) {
      expectContainerEmptiedThenDeleted(pod, [`${MEDIA}${h}/web.webp`, `${MEDIA}${h}/thumb.webp`], fileEtags[i] as string[]);
    }
    // Media nobody else used went; media others use did not.
    expect(pod.mediaDeletes().map((d) => d.url).filter((u) => !u.includes(A) && !u.includes(B))).toEqual([]);
    expect(pod.has(`${MEDIA}c0ffee00/web.webp`)).toBe(true);
    expect(pod.has(`${MEDIA}d00d0001/web.webp`)).toBe(true);
    expect(pod.has(ENTRY_URL)).toBe(false);
    expectNoBlindDocumentDelete(pod);

    // The index graph: the row gone, the survivor intact, the stamp from `now`.
    const before = triples(INDEX_TWO_ROWS, INDEX_URL);
    const after = triples(pod.puts.get(INDEX_URL) ?? "", INDEX_URL);
    const row = `N|${INDEX_URL}#e-${ENTRY_SLUG}`;
    expect([...after].filter((t) => t.includes(row) || t.includes(`${ENTRY_URL}#it`))).toEqual([]);
    const nara = [...before].filter((t) => t.startsWith(`N|${INDEX_URL}#e-2026-03-31-nara `));
    expect(nara.length).toBeGreaterThan(5);
    for (const t of nara) expect(after).toContain(t);
    expect(after).toContain(`N|${INDEX_URL}#it N|${DY.entryCount} L|1|${XSD.integer}|`);
    const stamp = `N|${INDEX_URL}#it N|${DCTERMS.modified} L|`;
    const modified = [...after].filter((t) => t.startsWith(stamp)).map((t) => t.slice(stamp.length).split("|"));
    expect(modified).toHaveLength(1);
    expect(modified[0][1]).toBe(XSD.dateTime);
    expect(modified[0][0]).toMatch(/\+00:00$/);
    expect(Date.parse(modified[0][0])).toBe(NOW.getTime());
  });

  it("keeps media another trip's entry, or another trip's cover, still uses (RF1)", async () => {
    const other = `${POD}travel/trips/2025-patagonia/`;
    const pod = fakePod(
      world({
        [`${other}trip.ttl`]: tripTtl("2025-patagonia", B),
        [`${other}entries/2025-11-02-ushuaia.ttl`]: entryTtl("2025-11-02-ushuaia", [A]),
      }),
    );

    const report = await run(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [ENTRY_URL], mediaKept: false });
    expect(pod.mediaDeletes()).toEqual([]);
    for (const h of [A, B]) expect(pod.has(`${MEDIA}${h}/web.webp`)).toBe(true);
    expect(pod.has(ENTRY_URL)).toBe(false);
  });

  it("keeps every candidate when any other read fails, and says so (RF1)", async () => {
    const pod = fakePod(world(), { fail: { [`GET ${NARA_URL}`]: 500 } });

    const report = await run(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [ENTRY_URL], mediaKept: true });
    expect(pod.log.some((r) => r.method === "GET" && r.url === NARA_URL && r.status === 500)).toBe(true);
    expect(pod.mediaDeletes()).toEqual([]);
    expect(pod.has(ENTRY_URL)).toBe(false);
    expect(pod.puts.has(INDEX_URL)).toBe(true);
    expectNoBlindDocumentDelete(pod);
  });

  it("empties an unused media container of stray files too, then deletes it", async () => {
    const pod = fakePod(world({ [`${MEDIA}${B}/web.jpg`]: "b-web-jpeg" }));
    const files = ["web.webp", "thumb.webp", "web.jpg"].map((f) => `${MEDIA}${B}/${f}`);
    const etags = files.map((f) => pod.etagOf(f) as string);

    const report = await run(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [ENTRY_URL], mediaKept: false });
    expectContainerEmptiedThenDeleted(pod, files, etags);
    for (const f of files) expect(pod.has(f)).toBe(false);
  });

  it("still unlists and deletes a malformed entry, via HEAD + If-Match, keeping media", async () => {
    const pod = fakePod(world({ [ENTRY_URL]: "@prefix this is not turtle <<<" }));

    const report = await run(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [ENTRY_URL], mediaKept: true });
    expect(pod.puts.has(INDEX_URL)).toBe(true);
    expect([...triples(pod.puts.get(INDEX_URL) ?? "", INDEX_URL)].some((t) => t.includes(`#e-${ENTRY_SLUG}`))).toBe(false);
    expect(pod.mediaDeletes()).toEqual([]);
    const head = pod.log.findIndex((r) => r.method === "HEAD" && r.url === ENTRY_URL);
    const del = pod.log.findIndex((r) => r.method === "DELETE" && r.url === ENTRY_URL);
    expect(head).toBeGreaterThan(-1);
    expect(head).toBeLessThan(del);
    expect(pod.log[del].headers["if-match"]).toBeTruthy();
    expect(pod.has(ENTRY_URL)).toBe(false);
  });

  it("writes no index for a draft that has no row", async () => {
    const draftSlug = "2026-04-02-draft";
    const draftUrl = `${TRIP_DIR}entries/${draftSlug}.ttl`;
    const pod = fakePod(world({ [draftUrl]: entryTtl(draftSlug, [B], { draft: true }) }));
    const { deleteEntry } = await load();

    const report = await deleteEntry({
      fetch: podFetch,
      podRoot: POD,
      tripSlug: TRIP_SLUG,
      entrySlug: draftSlug,
      revalidate: pod.revalidate,
      now: () => NOW,
    });

    expect(report).toEqual({ failed: null, deletedEntries: [draftUrl], mediaKept: false });
    expect(pod.log.filter((r) => r.method === "PUT")).toEqual([]);
    expect(pod.has(draftUrl)).toBe(false);
    expect(pod.has(INDEX_URL)).toBe(true);
  });

  it("is idempotent: a second run succeeds and changes nothing (RF2)", async () => {
    const pod = fakePod(world());
    expect((await run(pod)).failed).toBeNull();
    const firstRun = pod.log.length;

    const again = await run(pod);

    expect(again.failed).toBeNull();
    const second = pod.log.slice(firstRun);
    expect(second.filter((r) => r.method === "PUT")).toEqual([]);
    const deletes = second.filter((r) => r.method === "DELETE");
    expect(deletes.filter((r) => r.status !== 404)).toEqual([]);
  });

  it("stops at entry, deleting nothing, when the entry read yields no ETag", async () => {
    const pod = fakePod(world(), { noEtag: [ENTRY_URL] });

    const report = await run(pod);

    expect(report.failed).toMatchObject({ step: "entry", url: ENTRY_URL, error: { kind: "shape", url: ENTRY_URL } });
    expect(pod.deletes()).toEqual([]);
    expect(pod.log.filter((r) => r.method === "PUT")).toEqual([]);
    expect(pod.has(ENTRY_URL)).toBe(true);
  });

  it("stops at entry when its DELETE fails the precondition", async () => {
    const pod = fakePod(world(), { fail: { [`DELETE ${ENTRY_URL}`]: 412 } });

    const report = await run(pod);

    expect(report.failed).toEqual({
      step: "entry",
      url: ENTRY_URL,
      error: { kind: "http", url: ENTRY_URL, status: 412 },
    });
    expect(pod.has(ENTRY_URL)).toBe(true);
  });

  it("ignores a throwing first revalidate but reports the final one", async () => {
    const pod = fakePod(world());
    let calls = 0;
    const report = await run(pod, () => {
      calls++;
      throw new Error("revalidate down");
    });

    expect(calls).toBe(2);
    expect(report.failed).toMatchObject({ step: "revalidate" });
    expect(pod.has(ENTRY_URL)).toBe(false);
  });
});

/* ------------------------------------------------- deleteEntry: stop paths */

describe("deleteEntry stops honestly, naming the step", () => {
  const expectUntouched = (pod: ReturnType<typeof fakePod>) => {
    expect(pod.has(ENTRY_URL)).toBe(true);
    expect(pod.deletes().filter((d) => d.url === ENTRY_URL)).toEqual([]);
  };

  it.each([
    ["a network failure", "network" as const, { kind: "network", url: ENTRY_URL }],
    ["a 500", 500, { kind: "http", url: ENTRY_URL, status: 500 }],
  ])("entry read %s -> step entry, nothing written", async (_label, failure, error) => {
    const pod = fakePod(world(), { fail: { [`GET ${ENTRY_URL}`]: failure } });

    const report = await run(pod);

    expect(report.failed).toMatchObject({ step: "entry", url: ENTRY_URL, error });
    expect(pod.log.filter((r) => r.method === "PUT" || r.method === "DELETE")).toEqual([]);
    expectUntouched(pod);
  });

  it("index read with no ETag -> step index, no PUT, nothing deleted", async () => {
    const pod = fakePod(world(), { noEtag: [INDEX_URL] });

    const report = await run(pod);

    expect(report.failed).toMatchObject({ step: "index", url: INDEX_URL, error: { kind: "shape", url: INDEX_URL } });
    expect(pod.log.filter((r) => r.method === "PUT")).toEqual([]);
    expect(pod.deletes()).toEqual([]);
    expectUntouched(pod);
  });

  it("index PUT 412 -> step index, nothing deleted", async () => {
    const pod = fakePod(world(), { fail: { [`PUT ${INDEX_URL}`]: 412 } });

    const report = await run(pod);

    expect(report.failed).toEqual({ step: "index", url: INDEX_URL, error: { kind: "http", url: INDEX_URL, status: 412 } });
    expect(pod.deletes()).toEqual([]);
    expectUntouched(pod);
  });

  it("a media file DELETE failing -> step media, the entry still present", async () => {
    const file = `${MEDIA}${A}/web.webp`;
    const pod = fakePod(world(), { fail: { [`DELETE ${file}`]: 500 } });

    const report = await run(pod);

    expect(report.failed).toEqual({ step: "media", url: file, error: { kind: "http", url: file, status: 500 } });
    expect(pod.has(file)).toBe(true);
    expect(pod.has(`${MEDIA}${A}/`)).toBe(true);
    expectUntouched(pod);
  });
});

/* ---------------------------------------------------------------- deleteTrip */

const DIARY_URL = `${POD}travel/diary.ttl`;
const TRIP_URL = `${TRIP_DIR}trip.ttl`;
const TRIP_IRI = `${TRIP_URL}#it`;
const TRACK_URL = `${TRIP_DIR}track.geojson`;
const ENTRIES_DIR = `${TRIP_DIR}entries/`;
const DRAFT_SLUG = "2026-04-02-draft";
const DRAFT_URL = `${ENTRIES_DIR}${DRAFT_SLUG}.ttl`;
const COVER = "c0ffee00";
const PATAGONIA_IRI = `${POD}travel/trips/2025-patagonia/trip.ttl#it`;

/** A published trip with a cover, a track, its index, a published entry
 *  (photo A) and a draft entry (photo B); the diary lists it and patagonia. */
function tripWorld(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [DIARY_URL]: DIARY,
    [TRIP_URL]: tripTtl(TRIP_SLUG, COVER),
    [TRACK_URL]: '{"type":"FeatureCollection","features":[]}',
    [INDEX_URL]: INDEX,
    [ENTRY_URL]: entryTtl(ENTRY_SLUG, [A]),
    [DRAFT_URL]: entryTtl(DRAFT_SLUG, [B], { draft: true }),
    [`${MEDIA}${A}/web.webp`]: "a-web",
    [`${MEDIA}${A}/thumb.webp`]: "a-thumb",
    [`${MEDIA}${B}/web.webp`]: "b-web",
    [`${MEDIA}${B}/thumb.webp`]: "b-thumb",
    [`${MEDIA}${COVER}/web.webp`]: "cover",
    ...extra,
  };
}

async function runTrip(pod: ReturnType<typeof fakePod>, revalidate = pod.revalidate) {
  const { deleteTrip } = await load();
  return deleteTrip({ fetch: podFetch, podRoot: POD, tripSlug: TRIP_SLUG, revalidate, now: () => NOW });
}

const sorted = (xs: string[]) => [...xs].sort();
const diaryTriple = (iri: string) => `N|${POD}travel/diary.ttl#it N|${DY.trip} N|${iri}`;

/** Everything under the trip, and the trip, gone from the Pod. */
function expectTripGone(pod: ReturnType<typeof fakePod>, entries: string[]) {
  for (const url of [TRIP_URL, TRIP_DIR, INDEX_URL, TRACK_URL, ENTRIES_DIR, ...entries]) {
    expect(pod.has(url), url).toBe(false);
  }
}

describe("deleteTrip", () => {
  it("unlists, drops the index, revalidates, then entries+media, then the rest — in that order", async () => {
    const pod = fakePod(tripWorld());
    const diaryEtag = pod.etagOf(DIARY_URL);
    const tripEtag = pod.etagOf(TRIP_URL);
    const entryEtags = [pod.etagOf(ENTRY_URL), pod.etagOf(DRAFT_URL)];
    // The premise: the diary does list this trip, and patagonia beside it.
    expect(triples(DIARY, DIARY_URL)).toContain(diaryTriple(TRIP_IRI));

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    if (report.failed !== null) return;
    expect(sorted(report.deletedEntries)).toEqual(sorted([ENTRY_URL, DRAFT_URL]));
    expect(report.mediaKept).toBe(false);

    const at = (method: string, url: string) => pod.log.findIndex((r) => r.method === method && r.url === url);
    const diaryPut = at("PUT", DIARY_URL);
    expect(diaryPut).toBeGreaterThan(-1);
    expect(pod.log[diaryPut].headers["if-match"]).toBe(diaryEtag);
    const after = triples(pod.puts.get(DIARY_URL) ?? "", DIARY_URL);
    expect(after).not.toContain(diaryTriple(TRIP_IRI));
    expect(after).toContain(diaryTriple(PATAGONIA_IRI));

    const indexDelete = at("DELETE", INDEX_URL);
    expect(indexDelete).toBeGreaterThan(diaryPut);
    const firstRevalidate = pod.log.findIndex((r) => r.method === "REVALIDATE");
    expect(firstRevalidate).toBeGreaterThan(indexDelete);
    expect(pod.revalidated[0]).toEqual([TAGS.diary, TAGS.trip(TRIP_SLUG)]);

    // Each entry: its media emptied and gone before it, it under its read's ETag.
    for (const [i, [url, h]] of ([[ENTRY_URL, A], [DRAFT_URL, B]] as const).entries()) {
      const del = at("DELETE", url);
      expect(del, url).toBeGreaterThan(firstRevalidate);
      expect(pod.log[del].headers["if-match"]).toBe(entryEtags[i]);
      expect(at("DELETE", `${MEDIA}${h}/`)).toBeGreaterThan(firstRevalidate);
      expect(at("DELETE", `${MEDIA}${h}/`)).toBeLessThan(del);
      expect(pod.has(`${MEDIA}${h}/`)).toBe(false);
    }

    const tail = [
      at("DELETE", ENTRIES_DIR),
      at("DELETE", TRACK_URL),
      at("DELETE", `${MEDIA}${COVER}/`),
      at("DELETE", TRIP_URL),
      at("DELETE", TRIP_DIR),
    ];
    for (const i of tail) expect(i).toBeGreaterThan(Math.max(at("DELETE", ENTRY_URL), at("DELETE", DRAFT_URL)));
    expect(tail).toEqual([...tail].sort((x, y) => x - y));
    expect(pod.log[tail[3]].headers["if-match"]).toBe(tripEtag);
    expect(pod.log.at(-1)?.method).toBe("REVALIDATE");

    expect(pod.revalidated).toHaveLength(2);
    expect(sorted(pod.revalidated[1])).toEqual(
      sorted([TAGS.diary, TAGS.trip(TRIP_SLUG), TAGS.entry(TRIP_SLUG, ENTRY_SLUG), TAGS.entry(TRIP_SLUG, DRAFT_SLUG)]),
    );
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
    expect(pod.has(`${MEDIA}${COVER}/`)).toBe(false);
    expect(pod.has(DIARY_URL)).toBe(true);
    expectNoBlindDocumentDelete(pod);
  });

  it("removes a draft trip's stale diary row too", async () => {
    const draftTrip = mutate(tripTtl(TRIP_SLUG, COVER), "dy:status          dy:Published", "dy:status          dy:Draft");
    const pod = fakePod(tripWorld({ [TRIP_URL]: draftTrip }));

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    const after = triples(pod.puts.get(DIARY_URL) ?? "", DIARY_URL);
    expect(after).not.toContain(diaryTriple(TRIP_IRI));
    expect(after).toContain(diaryTriple(PATAGONIA_IRI));
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
  });

  it("writes no diary when the trip is not listed", async () => {
    const unlisted = mutate(DIARY, "<trips/2026-japan/trip.ttl#it> ,\n", "");
    const pod = fakePod(tripWorld({ [DIARY_URL]: unlisted }));

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    expect(pod.log.filter((r) => r.method === "PUT")).toEqual([]);
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
  });

  it("keeps the cover when another trip's entry uses it (RF1)", async () => {
    const other = `${POD}travel/trips/2025-patagonia/`;
    const pod = fakePod(
      tripWorld({
        [`${other}trip.ttl`]: tripTtl("2025-patagonia", "d00d0001"),
        [`${other}entries/2025-11-02-ushuaia.ttl`]: entryTtl("2025-11-02-ushuaia", [COVER]),
      }),
    );

    const report = await runTrip(pod);

    expect(report).toMatchObject({ failed: null, mediaKept: false });
    expect(pod.has(`${MEDIA}${COVER}/web.webp`)).toBe(true);
    expect(pod.mediaDeletes().filter((d) => d.url.includes(COVER))).toEqual([]);
    // The allow-case: unshared media did go.
    for (const h of [A, B]) expect(pod.has(`${MEDIA}${h}/`)).toBe(false);
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
  });

  it("revalidates 25 entries in batches of at most 20", async () => {
    const slugs = Array.from({ length: 25 }, (_, i) => `2026-04-01-e${String(i + 1).padStart(2, "0")}`);
    const many = Object.fromEntries(
      slugs.map((s, i) => [`${ENTRIES_DIR}${s}.ttl`, entryTtl(s, [`fa${String(i).padStart(6, "0")}`])]),
    );
    const base = tripWorld();
    delete base[ENTRY_URL];
    delete base[DRAFT_URL];
    const pod = fakePod({ ...base, ...many });

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    if (report.failed !== null) return;
    expect(report.deletedEntries).toHaveLength(25);
    const finals = pod.revalidated.slice(1);
    expect(finals.map((t) => t.length)).toEqual([20, 7]);
    expect(sorted(finals.flat())).toEqual(
      sorted([TAGS.diary, TAGS.trip(TRIP_SLUG), ...slugs.map((s) => TAGS.entry(TRIP_SLUG, s))]),
    );
    expectTripGone(pod, Object.keys(many));
  });

  it("completes when entries/ is already gone", async () => {
    const base = tripWorld();
    delete base[ENTRY_URL];
    delete base[DRAFT_URL];
    const pod = fakePod(base);
    expect(pod.has(ENTRIES_DIR)).toBe(false);

    const report = await runTrip(pod);

    expect(report).toEqual({ failed: null, deletedEntries: [], mediaKept: false });
    expectTripGone(pod, []);
  });

  it("completes when there is no diary at all, writing none", async () => {
    const base = tripWorld();
    delete base[DIARY_URL];
    const pod = fakePod(base);

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    expect(pod.log.filter((r) => r.method === "PUT")).toEqual([]);
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
  });

  it("is idempotent: a second run succeeds and changes nothing (RF2)", async () => {
    const pod = fakePod(tripWorld());
    expect((await runTrip(pod)).failed).toBeNull();
    const firstRun = pod.log.length;

    const again = await runTrip(pod);

    expect(again.failed).toBeNull();
    const second = pod.log.slice(firstRun);
    expect(second.filter((r) => r.method === "PUT")).toEqual([]);
    expect(second.filter((r) => r.method === "DELETE" && r.status !== 404)).toEqual([]);
  });

  it("stops at entry when an entry DELETE fails the precondition; the index is already gone", async () => {
    const pod = fakePod(tripWorld(), { fail: { [`DELETE ${ENTRY_URL}`]: 412 } });

    const report = await runTrip(pod);

    expect(report.failed).toEqual({ step: "entry", url: ENTRY_URL, error: { kind: "http", url: ENTRY_URL, status: 412 } });
    expect(pod.has(INDEX_URL)).toBe(false);
    expect(pod.deletes().filter((d) => d.url === TRIP_URL || d.url === TRIP_DIR)).toEqual([]);
    expect(pod.has(TRIP_URL)).toBe(true);
    expect(pod.has(ENTRY_URL)).toBe(true);
  });

  it.each([
    ["a 500", { fail: { [`GET ${TRIP_URL}`]: 500 } }, { kind: "http", url: TRIP_URL, status: 500 }],
    ["no ETag", { noEtag: [TRIP_URL] }, { kind: "shape", url: TRIP_URL }],
  ])("stops at trip on a trip read with %s, writing nothing", async (_label, options, error) => {
    const pod = fakePod(tripWorld(), options as PodOptions);

    const report = await runTrip(pod);

    expect(report.failed).toMatchObject({ step: "trip", url: TRIP_URL, error });
    expect(pod.log.filter((r) => ["PUT", "DELETE", "REVALIDATE"].includes(r.method))).toEqual([]);
    expect(pod.has(TRIP_URL)).toBe(true);
  });

  it("stops at diary when the diary write fails, deleting nothing", async () => {
    const pod = fakePod(tripWorld(), { fail: { [`PUT ${DIARY_URL}`]: 412 } });

    const report = await runTrip(pod);

    expect(report.failed).toMatchObject({ step: "diary", error: { kind: "http", status: 412 } });
    expect(pod.deletes()).toEqual([]);
  });

  it("stops at index when entries.ttl cannot be deleted, deleting no entry", async () => {
    const pod = fakePod(tripWorld(), { fail: { [`DELETE ${INDEX_URL}`]: 500 } });

    const report = await runTrip(pod);

    expect(report.failed).toMatchObject({ step: "index", url: INDEX_URL, error: { kind: "http", status: 500 } });
    expect(pod.deletes().filter((d) => d.url !== INDEX_URL)).toEqual([]);
  });

  it("stops at entries when an entry cannot be read for the scan, deleting no entry or media", async () => {
    const pod = fakePod(tripWorld(), { fail: { [`GET ${ENTRY_URL}`]: 500 } });

    const report = await runTrip(pod);

    expect(report.failed).toMatchObject({ step: "entries", url: ENTRY_URL, error: { kind: "http", status: 500 } });
    expect(pod.deletes().filter((d) => d.url.startsWith(ENTRIES_DIR) || d.url.startsWith(MEDIA))).toEqual([]);
    expect(pod.has(ENTRY_URL)).toBe(true);
    expect(pod.has(DRAFT_URL)).toBe(true);
  });

  it("still deletes the whole trip when one entry is malformed, and says media was kept", async () => {
    const pod = fakePod(tripWorld({ [DRAFT_URL]: "@prefix this is not turtle <<<" }));

    const report = await runTrip(pod);

    expect(report.failed).toBeNull();
    if (report.failed !== null) return;
    expect(sorted(report.deletedEntries)).toEqual(sorted([ENTRY_URL, DRAFT_URL]));
    expect(report.mediaKept).toBe(true);
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
    expectNoBlindDocumentDelete(pod);
  });

  it("ignores a throwing first revalidate but reports the final one", async () => {
    const pod = fakePod(tripWorld());
    let calls = 0;
    const report = await runTrip(pod, () => {
      calls++;
      throw new Error("revalidate down");
    });

    expect(calls).toBe(2);
    expect(report.failed).toMatchObject({ step: "revalidate" });
    expectTripGone(pod, [ENTRY_URL, DRAFT_URL]);
  });
});
