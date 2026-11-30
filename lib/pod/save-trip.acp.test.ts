import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeIndexFromRows, serialiseIndex } from "@/lib/pod/index-model";
import { diaryUrl, tripIndexUrl, tripUrl } from "@/lib/pod/read";
import { publishTrip } from "@/lib/pod/save-trip";
import { DY, DY_CLASS, RDF, SCHEMA_VERSION, XSD } from "@/lib/vocab";
import type { Trip } from "@/lib/pod/schema";

/**
 * Review item 3: publishing on ACP detects the mechanism and walks the shared
 * ancestors ONCE per operation, not once per entry. Real access.ts over an
 * ESS-shaped fake fetch, seeded from the recorded fixtures, as access.acp.test.ts.
 */

type Recorded = {
  request: { method: string; url: string };
  response: { status: number; headers: Record<string, string>; body: string };
};
type Reply = { status: number; headers?: Record<string, string>; body?: string };

const fixture = (name: string): Recorded[] =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/ess/${name}.json`, import.meta.url), "utf8"));
const rec = (name: string, method: string, url: string) => {
  const hit = fixture(name).find((e) => e.request.method === method && e.request.url === url);
  if (!hit) throw new Error(`no recorded ${method} ${url} in ${name}`);
  return hit.response;
};
/** Replace `from` and prove it applied, so a missed anchor cannot pass the unmodified fixture. */
function edited(body: string, from: string | RegExp, to: string): string {
  const out = body.replace(from, to);
  expect(out).not.toBe(body);
  return out;
}

const ROOT = "https://storage.inrupt.com/POD-ID/";
const AUTHZ = "https://authorization.inrupt.com/";
const OWNER = "https://id.example/owner";
const SLUG = "2026-japan";
const TRIP_DIR = `${ROOT}travel/trips/${SLUG}/`;
const ENTRIES_DIR = `${TRIP_DIR}entries/`;
const TRIP = tripUrl(ROOT, SLUG);
const INDEX = tripIndexUrl(ROOT, SLUG);
const DIARY = diaryUrl(ROOT);
const NOW = "2026-04-20T18:02:11+02:00";

const DOC_URL = `${ROOT}where-i-go-acp-capture-SCRATCH/doc.ttl`;
const DOC_HEAD = rec("doc-public-grant-acr", "HEAD", DOC_URL);
const ACR_HEAD = rec("doc-public-grant-acr", "HEAD", `${AUTHZ}ACR-ID-2`);
const GRANT = fixture("doc-public-grant-acr");
const DOC_BEFORE = GRANT[2].response;
const DOC_AFTER = GRANT[6].response;
const CHILD_ACR = rec("fresh-container-acr", "GET", `${AUTHZ}ACR-ID-4`);
const CONTAINER_LINK = '<http://www.w3.org/ns/ldp#Container>; rel="type"';

class FakeEss {
  readonly state = new Map<string, Reply>();
  readonly hooks = new Map<string, () => void>();
  readonly calls: { method: string; url: string }[] = [];

  constructor() {
    for (const { request, response } of fixture("root-acr")) {
      this.state.set(`${request.method} ${request.url}`, response);
    }
  }

  set(method: string, url: string, reply: Reply) {
    this.state.set(`${method} ${url}`, reply);
  }

  /** Owner-only, as initialiseContainers leaves every ACP container. */
  container(url: string, acr: string) {
    const link = `${CONTAINER_LINK}, <${acr}>; rel="acl"`;
    this.set("HEAD", url, { status: 200, headers: { "content-type": "text/turtle", link } });
    this.set("HEAD", acr, { status: 200, headers: CHILD_ACR.headers });
    const body = edited(CHILD_ACR.body, `<${AUTHZ}ACR-ID-4>`, `<${acr}>`);
    this.set("GET", acr, { status: 200, headers: CHILD_ACR.headers, body });
  }

  /** A private document whose ACR PATCH flips its next GET to the recorded public grant. */
  doc(url: string, acr: string, extra: Record<string, string> = {}) {
    const link = edited(DOC_HEAD.headers.link, `<${AUTHZ}ACR-ID-2>`, `<${acr}>`);
    this.set("HEAD", url, { status: 200, headers: { ...DOC_HEAD.headers, ...extra, link } });
    this.set("HEAD", acr, { status: 200, headers: ACR_HEAD.headers });
    const rename = (b: string) => edited(b, /ACR-ID-2/g, acr.slice(AUTHZ.length));
    this.set("GET", acr, { status: 200, headers: DOC_BEFORE.headers, body: rename(DOC_BEFORE.body) });
    this.set("PATCH", acr, { status: 204 });
    this.hooks.set(`PATCH ${acr}`, () =>
      this.set("GET", acr, { status: 200, headers: DOC_AFTER.headers, body: rename(DOC_AFTER.body) }),
    );
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    this.calls.push({ method, url });
    const reply = this.state.get(`${method} ${url}`);
    if (!reply) return new Response(null, { status: 404 });
    if (reply.status < 300) this.hooks.get(`${method} ${url}`)?.();
    const bodiless = method === "HEAD" || reply.status === 204 || !reply.body;
    const res = new Response(bodiless ? null : reply.body, { status: reply.status, headers: reply.headers });
    return Object.defineProperty(res, "url", { value: url });
  };
}

const entryUrl = (i: number) => `${ENTRIES_DIR}e${i}.ttl`;

async function podWith(n: number): Promise<FakeEss> {
  const pod = new FakeEss();
  pod.container(`${ROOT}travel/`, `${AUTHZ}ACR-TRAVEL`);
  pod.container(`${ROOT}travel/trips/`, `${AUTHZ}ACR-TRIPS`);
  pod.container(TRIP_DIR, `${AUTHZ}ACR-TRIP`);
  pod.container(ENTRIES_DIR, `${AUTHZ}ACR-ENTRIES`);
  pod.doc(TRIP, `${AUTHZ}ACR-TRIPDOC`);
  pod.set("PUT", TRIP, { status: 205, headers: { etag: '"trip-v2"' } });

  const rows = Array.from({ length: n }, (_, i) => ({
    entryResource: `${entryUrl(i)}#it`,
    slug: `e${i}`,
    title: { value: `e${i}`, language: "en" },
  }));
  rows.forEach((_, i) => pod.doc(entryUrl(i), `${AUTHZ}ACR-E${i}`));
  const index = await serialiseIndex(INDEX, `${TRIP}#it`, computeIndexFromRows(rows), NOW);
  pod.doc(INDEX, `${AUTHZ}ACR-INDEX`);
  pod.set("GET", INDEX, { status: 200, headers: { "content-type": "text/turtle", etag: '"idx"' }, body: index });

  const diary = `<#it> <${RDF.type}> <${DY_CLASS.Diary}> ;
    <${DY.schemaVersion}> "${SCHEMA_VERSION}"^^<${XSD.integer}> .\n`;
  pod.set("GET", DIARY, { status: 200, headers: { "content-type": "text/turtle", etag: '"d1"' }, body: diary });
  pod.set("PUT", DIARY, { status: 205, headers: { etag: '"d2"' } });
  return pod;
}

const trip: Trip = {
  iri: `${TRIP}#it`,
  slug: SLUG,
  status: "draft",
  schemaVersion: SCHEMA_VERSION,
  name: { value: "Japan, spring", language: "en" },
  tags: [],
};

async function publishWith(n: number) {
  const pod = await podWith(n);
  const report = await publishTrip({ fetch: pod.fetch, trip, podRoot: ROOT, etag: '"trip-v1"', webId: OWNER, now: () => NOW });
  return { pod, report };
}

/** Requests about entry i itself: its document and its own ACR. */
const isEntryOwn = (url: string) => /\/entries\/e\d+\.ttl$/.test(url) || /ACR-E\d+$/.test(url);
const shared = (pod: FakeEss) => pod.calls.filter((c) => !isEntryOwn(c.url));
const entryOwn = (pod: FakeEss, i: number) =>
  pod.calls.filter((c) => c.url === entryUrl(i) || c.url === `${AUTHZ}ACR-E${i}`);

describe("publishTrip on ACP: detection and the ancestor walk are per operation, not per entry", () => {
  it("control: the fake carries a publish of 1 and of 5 entries to success, granting each entry", async () => {
    for (const n of [1, 5]) {
      const { pod, report } = await publishWith(n);
      expect(report.failed, JSON.stringify(report.failed)).toBeUndefined();
      expect(report.completed).toEqual(["trip", "acl", "diary"]);
      for (let i = 0; i < n; i++) {
        expect(pod.calls, `entry ${i} ACR written`).toContainEqual({ method: "PATCH", url: `${AUTHZ}ACR-E${i}` });
      }
    }
  });

  it("requests about anything other than an entry itself do not grow with the entry count", async () => {
    const one = shared((await publishWith(1)).pod);
    const five = shared((await publishWith(5)).pod);
    expect(five.length, "shared requests, 5 entries vs 1").toBe(one.length);
  });

  it("each extra entry costs only its own grant: no per-entry mechanism re-detection", async () => {
    const { pod } = await publishWith(5);
    // The library's grant HEADs an entry's ACR twice (write, read-back; the
    // recorded doc-public-grant-acr). A third is detection; once per operation allows one in total.
    const acrHeads = [0, 1, 2, 3, 4].map(
      (i) => entryOwn(pod, i).filter((c) => c.method === "HEAD" && c.url === `${AUTHZ}ACR-E${i}`).length,
    );
    expect(acrHeads.every((n) => n >= 2), "the grant itself still ran per entry").toBe(true);
    expect(acrHeads.reduce((a, n) => a + n, 0), `entry ACR HEADs ${acrHeads}`).toBeLessThanOrEqual(2 * 5 + 1);
  });
});
