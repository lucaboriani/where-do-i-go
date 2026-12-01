import { beforeAll, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "@/lib/vocab";
import { uploadPhoto } from "@/lib/media/upload";
import { ensurePodInitialised } from "@/lib/pod/bootstrap";
import { diaryUrl, entriesContainerUrl, entryUrl, readDiary, readTripIndex, tripIndexUrl, tripUrl } from "@/lib/pod/read";
import { describe as renderError, type PodError } from "@/lib/pod/result";
import { saveEntry } from "@/lib/pod/save-entry";
import { publishTrip, saveTrip } from "@/lib/pod/save-trip";
import type { Entry, Photo, Status, Trip } from "@/lib/pod/schema";

/** lib/pod/delete.ts against a real Community Solid Server: shared media
 *  survives an entry delete, a trip delete leaves nothing behind, and the
 *  access resources (WAC `.acl`) go with what they guard. Skips, not passes,
 *  with no Pod on :3001; self-provisions a fresh account, like the others. */

const BASE = process.env.TEST_POD ?? "http://localhost:3001";

async function json(url: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `CSS-Account-Token ${token}`;
  const r = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json() as Promise<Record<string, never>>;
}

let podUp = false;
let POD = "";
let webId = "";
let ownerFetch: typeof globalThis.fetch = globalThis.fetch;

beforeAll(async () => {
  try {
    podUp = (await fetch(`${BASE}/.account/`)).ok;
  } catch {
    podUp = false;
  }
  if (!podUp) return;

  const acct = await json(`${BASE}/.account/account/`, {});
  const token = acct.authorization as unknown as string;
  const controls = (await json(`${BASE}/.account/`, undefined, token)).controls as unknown as {
    password: { create: string };
    account: { pod: string; clientCredentials: string };
  };
  const name = `delete-${Date.now()}`;
  await json(controls.password.create, { email: `${name}@localhost.test`, password: "throwaway" }, token);
  const pod = (await json(controls.account.pod, { name }, token)) as unknown as { pod: string };
  POD = pod.pod;
  webId = `${POD}profile/card#me`;

  const cc = (await json(controls.account.clientCredentials, { name, webId }, token)) as unknown as {
    id: string;
    secret: string;
  };
  const { Session } = await import("@inrupt/solid-client-authn-node");
  const session = new Session();
  await session.login({ clientId: cc.id, clientSecret: cc.secret, oidcIssuer: BASE });
  ownerFetch = session.fetch;
}, 60_000);

/* ------------------------------------------------------------------ the module */

type DeleteReport =
  | { failed: null; deletedEntries: string[]; mediaKept: boolean }
  | { failed: { step: string; url: string; error: PodError } };
type DeleteOpts = {
  fetch: typeof globalThis.fetch;
  podRoot: string;
  tripSlug: string;
  revalidate: (tags: string[]) => void | Promise<void>;
};
type Mod = {
  deleteEntry: (opts: DeleteOpts & { entrySlug: string }) => Promise<DeleteReport>;
  deleteTrip: (opts: DeleteOpts) => Promise<DeleteReport>;
};
/** Dynamic, so a missing export fails the test rather than the typecheck. */
const load = async () => (await import("@/lib/pod/delete")) as unknown as Mod;

const failure = (r: DeleteReport) => (r.failed ? `${r.failed.step}: ${renderError(r.failed.error)}` : "");

/* ----------------------------------------------------------------- the fixture */

const NOW = "2026-12-01T10:00:00+00:00";

/** Unique random bytes per run, so the content-addressed media path is fresh
 *  and no earlier run's container can make "kept" or "gone" true by accident. */
const randomBytes = () => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(64)));

async function upload(): Promise<{ photo: Photo; bytes: Uint8Array<ArrayBuffer> }> {
  const bytes = randomBytes();
  const blob = (b: Uint8Array<ArrayBuffer>) => new Blob([b], { type: "image/webp" });
  const made = await uploadPhoto({
    fetch: ownerFetch,
    podRoot: POD,
    webId,
    source: randomBytes().buffer,
    derivatives: { web: { blob: blob(bytes), width: 8, height: 8 }, thumb: { blob: blob(randomBytes()) } },
  });
  if (!made.ok) throw new Error(`upload: ${renderError(made.error)}`);
  return { photo: made.value, bytes };
}

async function currentEtag(url: string): Promise<string> {
  const res = await ownerFetch(url, { method: "HEAD" });
  const etag = res.headers.get("etag");
  if (!res.ok || !etag) throw new Error(`${url}: HEAD ${res.status}, etag ${etag}`);
  return etag;
}

/** A published trip, optionally with a cover. */
async function publishedTrip(slug: string, coverImage?: string): Promise<Trip> {
  const init = await ensurePodInitialised({ fetch: ownerFetch, podRoot: POD, webId, now: () => NOW });
  if (!init.ok) throw new Error(`init: ${renderError(init.error)}`);
  const trip: Trip = {
    iri: `${tripUrl(POD, slug)}#it`,
    slug,
    status: "draft",
    schemaVersion: SCHEMA_VERSION,
    name: { value: `Delete ${slug}`, language: "en" },
    tags: [],
    ...(coverImage ? { coverImage } : {}),
  };
  const saved = await saveTrip({ fetch: ownerFetch, trip, podRoot: POD, webId, now: () => NOW });
  if (saved.failed) throw new Error(`saveTrip: ${renderError(saved.failed.error)}`);
  const etag = await currentEtag(tripUrl(POD, slug));
  const pub = await publishTrip({ fetch: ownerFetch, trip, podRoot: POD, etag, webId, now: () => NOW });
  if (pub.failed) throw new Error(`publishTrip: ${renderError(pub.failed.error)}`);
  return { ...trip, status: "published" };
}

async function addEntry(trip: Trip, slug: string, status: Status, photos: Photo[]): Promise<string> {
  const url = entryUrl(POD, trip.slug, slug);
  const entry: Entry = {
    iri: `${url}#it`,
    slug,
    status,
    schemaVersion: SCHEMA_VERSION,
    headline: { value: `Entry ${slug}`, language: "en" },
    sections: [{ sortOrder: 1, photos }],
    tags: [],
  };
  const saved = await saveEntry({
    fetch: ownerFetch,
    entry,
    precondition: { create: true },
    indexUrl: tripIndexUrl(POD, trip.slug),
    tripIri: trip.iri,
    tripSlug: trip.slug,
    tripStatus: trip.status,
    revalidate: () => {},
    webId,
    now: () => NOW,
  });
  if (saved.failed) throw new Error(`saveEntry: ${renderError(saved.failed.error)}`);
  return url;
}

const ownerStatus = async (url: string) => (await ownerFetch(url, { method: "GET" })).status;

/** The WAC `.acl` the server names for a resource, if it currently exists. */
async function existingAcl(url: string): Promise<string | null> {
  const res = await ownerFetch(url, { method: "HEAD" });
  const link = res.headers.get("link") ?? "";
  const m = /<([^>]+)>\s*;\s*rel="acl"/.exec(link);
  if (!m) return null;
  const acl = new URL(m[1], url).href;
  return (await ownerStatus(acl)) === 200 ? acl : null;
}

/* ------------------------------------------------------------------ the tests */

describe("deleteEntry on CSS", () => {
  it("deletes one entry and its .acl, keeping a photo the sibling still shows", async (ctx) => {
    if (!podUp) ctx.skip(`no Pod on ${BASE} — start one with \`npm run pod:dev\``);
    const { deleteEntry } = await load();

    const trip = await publishedTrip("2026-delete-shared");
    const shared = await upload();
    const gone = await addEntry(trip, "2026-05-01-gone", "published", [shared.photo]);
    await addEntry(trip, "2026-05-02-kept", "published", [shared.photo]);
    // The premise: the published entry has its own ACL, so "its .acl is 404" below is not vacuous.
    const goneAcl = await existingAcl(gone);
    expect(goneAcl, "published entry has no .acl before the delete").not.toBeNull();

    const report = await deleteEntry({
      fetch: ownerFetch,
      podRoot: POD,
      tripSlug: trip.slug,
      entrySlug: "2026-05-01-gone",
      revalidate: () => {},
    });

    expect(report.failed, failure(report)).toBeNull();
    expect(await ownerStatus(gone)).toBe(404);
    expect(await ownerStatus(goneAcl as string)).toBe(404);

    // Shared media kept: 200 AND the very bytes uploaded.
    const media = await ownerFetch(shared.photo.contentUrl);
    expect(media.status).toBe(200);
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(shared.bytes);

    const index = await readTripIndex(tripIndexUrl(POD, trip.slug), { fetch: ownerFetch });
    expect(index.ok, index.ok ? "" : renderError(index.error)).toBe(true);
    if (index.ok) expect(index.value.entries.map((e) => e.slug)).toEqual(["2026-05-02-kept"]);
  }, 90_000);
});

describe("deleteTrip on CSS", () => {
  it("leaves nothing behind — documents, containers, media and their .acl — and unlists the trip", async (ctx) => {
    if (!podUp) ctx.skip(`no Pod on ${BASE} — start one with \`npm run pod:dev\``);
    const { deleteTrip } = await load();

    const cover = await upload();
    const trip = await publishedTrip("2026-delete-trip", cover.photo.contentUrl);
    const p1 = await upload();
    const p2 = await upload();
    const published = await addEntry(trip, "2026-06-01-published", "published", [p1.photo]);
    const draft = await addEntry(trip, "2026-06-02-draft", "draft", [p2.photo]);

    const tripDir = tripUrl(POD, trip.slug).replace(/trip\.ttl$/, "");
    const media = [cover, p1, p2].flatMap(({ photo }) => [photo.contentUrl, photo.thumbnailUrl as string]);
    const mediaDirs = [...new Set(media.map((u) => u.slice(0, u.lastIndexOf("/") + 1)))];
    const resources = [
      tripUrl(POD, trip.slug),
      tripIndexUrl(POD, trip.slug),
      published,
      draft,
      entriesContainerUrl(POD, trip.slug),
      tripDir,
      ...media,
      ...mediaDirs,
    ];
    // The premise for every 404 below: each existed, and the diary listed the trip.
    for (const url of resources) expect(await ownerStatus(url), url).toBe(200);
    const acls = (await Promise.all(resources.map(existingAcl))).filter((a) => a !== null);
    expect(acls, "the trip container's .acl").toContain(`${tripDir}.acl`);
    const before = await readDiary(diaryUrl(POD));
    expect(before.ok && before.value.trips).toContain(trip.iri);

    const revalidated: string[][] = [];
    const report = await deleteTrip({
      fetch: ownerFetch,
      podRoot: POD,
      tripSlug: trip.slug,
      revalidate: (tags) => void revalidated.push(tags),
    });

    expect(report.failed, failure(report)).toBeNull();
    if (report.failed === null) expect([...report.deletedEntries].sort()).toEqual([published, draft].sort());
    for (const url of [...resources, ...acls]) expect(await ownerStatus(url), url).toBe(404);

    const after = await readDiary(diaryUrl(POD));
    expect(after.ok, after.ok ? "" : renderError(after.error)).toBe(true);
    if (after.ok) expect(after.value.trips).not.toContain(trip.iri);
    expect(revalidated.flat()).toContain("diary");
  }, 120_000);
});
