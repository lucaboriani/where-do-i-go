import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw";
import { NS } from "@/lib/vocab";

/** The in-memory Pod behind the delete tests; shared by delete.test.ts and delete.prune.test.ts. */


const doc = readFileSync("docs/data-model.md", "utf8");
const blocks = [...doc.matchAll(/```turtle\n([\s\S]*?)```/g)].map((m) => m[1]);
export const DIARY = blocks[0];
export const TRIP = blocks[1];
export const ENTRY = blocks[2];
export const INDEX = blocks[3];
if (!DIARY?.includes("dy:Diary") || !TRIP?.includes("dy:Trip") || !ENTRY?.includes("dy:Entry") || !INDEX?.includes("dy:TripIndex")) {
  throw new Error("docs/data-model.md §7 blocks not found at the expected index");
}

/** Fails if the anchor is absent, so a drifted fixture cannot pass unmodified. */
export function mutate(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw new Error(`fixture anchor did not match: ${from}`);
  return source.replaceAll(from, to);
}
export const tail = (source: string, anchor: string) => {
  const at = source.indexOf(anchor);
  if (at < 0) throw new Error(`fixture anchor did not match: ${anchor}`);
  return source.slice(at);
};

export const PHOTO = tail(ENTRY, "<#section-2-photo-1>\n    a schema:ImageObject");
export const ROW = tail(INDEX, "<#e-2026-03-29-arrival>\n");

/** The §7.3 entry, re-slugged, with one photo per media hash given. */
export function entryTtl(slug: string, hashes: string[], opts: { draft?: boolean } = {}): string {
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
export const tripTtl = (slug: string, coverHash: string) =>
  mutate(mutate(TRIP, '"2026-japan"', `"${slug}"`), "6f2a1c8e", coverHash);

/** The §7.4 index with a second, fully described row for the nara entry. */
export const NARA_ROW = mutate(
  mutate(mutate(ROW, "2026-03-29-arrival", "2026-03-31-nara"), "First night in Shinjuku", "Deer"),
  "6f2a1c8e",
  "d00d0001",
);
export const INDEX_TWO_ROWS = `${INDEX}\n${NARA_ROW}`;

/* ------------------------------------------------------------------ the Pod */

export const POD = "https://pod.test.example/";
export const TRIP_SLUG = "2026-japan";
export const ENTRY_SLUG = "2026-03-29-arrival";
export const TRIP_DIR = `${POD}travel/trips/${TRIP_SLUG}/`;
export const INDEX_URL = `${TRIP_DIR}entries.ttl`;
export const ENTRY_URL = `${TRIP_DIR}entries/${ENTRY_SLUG}.ttl`;
export const NARA_URL = `${TRIP_DIR}entries/2026-03-31-nara.ttl`;
export const MEDIA = `${POD}travel/media/`;
export const A = "6f2a1c8e"; // the deleted entry's first photo
export const B = "9b3d0e11"; // its second
export const NOW = new Date("2026-12-01T10:00:00Z");

export type Logged = { method: string; url: string; headers: Record<string, string>; status: number };
export type PodOptions = { fail?: Record<string, number | "network">; noEtag?: string[] };

export function fakePod(initial: Record<string, string>, options: PodOptions = {}) {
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
export function world(extra: Record<string, string> = {}): Record<string, string> {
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
