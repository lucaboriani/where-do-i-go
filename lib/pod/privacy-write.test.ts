/** `serialisePrivacySettings` / `savePrivacySettings` — the write half of §7.6,
 *  Graphs are compared as
 *  triple sets against the §7.6 block itself, never by bytes. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { Parser } from "n3";
import { DCTERMS, DY, SCHEMA_VERSION, XSD } from "@/lib/vocab";
import { readPrivacySettings } from "@/lib/pod/read";
import { describe as podDescribe } from "@/lib/pod/result";
import { graphEquals, triples } from "@/test/graph";
import { server, servePod } from "@/test/msw";
import { savePrivacySettings, serialisePrivacySettings } from "./privacy-write";

const blocks = [
  ...readFileSync("docs/data-model.md", "utf8").matchAll(/```turtle\n([\s\S]*?)```/g),
].map((m) => m[1]);
/** Block 6 is §7.6 — same index as read.privacy-settings.test.ts. */
const PRIVACY_TTL = blocks[6];

const URL_ = "https://me.solidcommunity.net/travel/settings/privacy.ttl";
const MODIFIED = "2026-09-06T11:20:04+02:00";

/** The §7.6 fixture's values, as the form would hand them over. */
const FIXTURE_INPUT = {
  home: { lat: 45.4655, long: 9.1866, radiusMeters: 3000 },
  defaultPrecisionMeters: 500,
  modified: MODIFIED,
};

async function serialised(input: Parameters<typeof serialisePrivacySettings>[1]) {
  const r = await serialisePrivacySettings(URL_, input);
  expect(r.ok, r.ok ? "" : podDescribe(r.error)).toBe(true);
  if (!r.ok) throw new Error("unreachable");
  return r.value;
}

const objectOf = (ttl: string, predicate: string) =>
  new Parser({ baseIRI: URL_ }).parse(ttl).find((q) => q.predicate.value === predicate)?.object;

describe("serialisePrivacySettings — the shape §7.6 fixes", () => {
  it("premise: the extracted block really is §7.6", () => {
    expect(PRIVACY_TTL).toContain("dy:homeRadiusMeters");
    expect(PRIVACY_TTL).toContain("dy:defaultPrecisionMeters");
  });

  it("is graph-isomorphic to the §7.6 fixture — no rdf:type, nothing extra, nothing missing", async () => {
    const ttl = await serialised(FIXTURE_INPUT);
    const diff = graphEquals(PRIVACY_TTL, ttl, URL_);
    expect(diff, JSON.stringify(diff, null, 2)).toMatchObject({ missing: [], extra: [] });
  });

  it("emits no blank nodes", async () => {
    const ttl = await serialised(FIXTURE_INPUT);
    expect(() => triples(ttl, URL_)).not.toThrow();
  });

  it("writes NO home triples when there is no home region, and keeps the rest", async () => {
    const ttl = await serialised({ defaultPrecisionMeters: 500, modified: MODIFIED });
    const predicates = new Parser({ baseIRI: URL_ }).parse(ttl).map((q) => q.predicate.value);
    for (const p of [DY.homeLat, DY.homeLong, DY.homeRadiusMeters])
      expect(predicates, p).not.toContain(p);
    expect(predicates).toContain(DY.defaultPrecisionMeters);
    expect(predicates).toContain(DY.schemaVersion);
  });

  it("stores the home centre at FULL precision as xsd:decimal — no §9 fuzzing here", async () => {
    const home = { lat: 45.465512345678, long: 9.186612345678, radiusMeters: 3000 };
    const ttl = await serialised({ ...FIXTURE_INPUT, home });
    for (const [p, v] of [
      [DY.homeLat, home.lat],
      [DY.homeLong, home.long],
    ] as const) {
      const o = objectOf(ttl, p);
      expect(o?.termType === "Literal" && o.datatype.value, p).toBe(XSD.decimal);
      expect(Number(o?.value), `${p} lost precision`).toBe(v);
    }
  });

  it("types a whole-number coordinate as xsd:decimal, not the integer bare `45` would be", async () => {
    const ttl = await serialised({ ...FIXTURE_INPUT, home: { lat: 45, long: 9, radiusMeters: 3000 } });
    const o = objectOf(ttl, DY.homeLat);
    expect(o?.termType === "Literal" && o.datatype.value).toBe(XSD.decimal);
  });

  it("types the two distances as xsd:integer and modified as xsd:dateTime carrying its offset", async () => {
    const ttl = await serialised(FIXTURE_INPUT);
    for (const p of [DY.homeRadiusMeters, DY.defaultPrecisionMeters, DY.schemaVersion]) {
      const o = objectOf(ttl, p);
      expect(o?.termType === "Literal" && o.datatype.value, p).toBe(XSD.integer);
    }
    const m = objectOf(ttl, DCTERMS.modified);
    expect(m?.termType === "Literal" && m.datatype.value).toBe(XSD.dateTime);
    expect(m?.value, "the offset is kept, never normalised away").toBe(MODIFIED);
  });

  it("refuses a modified with no UTC offset, as a structured error rather than a throw", async () => {
    const r = await serialisePrivacySettings(URL_, { ...FIXTURE_INPUT, modified: "2026-09-06T11:20:04" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("shape");
    expect(r.error.url).toBe(URL_);
  });

  it("refuses an out-of-range home and a non-positive distance as shape errors", async () => {
    for (const bad of [
      { ...FIXTURE_INPUT, home: { lat: 91, long: 9, radiusMeters: 3000 } },
      { ...FIXTURE_INPUT, home: { lat: 45, long: -181, radiusMeters: 3000 } },
      { ...FIXTURE_INPUT, home: { lat: 45, long: 9, radiusMeters: 0 } },
      { ...FIXTURE_INPUT, defaultPrecisionMeters: 2.5 },
    ]) {
      const r = await serialisePrivacySettings(URL_, bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (!r.ok) expect(r.error.kind).toBe("shape");
    }
  });
});

describe("serialisePrivacySettings — round-trips through readPrivacySettings", () => {
  it.each([
    ["with a home region", FIXTURE_INPUT],
    ["at full precision", { ...FIXTURE_INPUT, home: { lat: -33.868820123, long: 151.209295456, radiusMeters: 1 } }],
    ["with whole-number coordinates", { ...FIXTURE_INPUT, home: { lat: 45, long: 9, radiusMeters: 3000 } }],
    ["with no home region", { defaultPrecisionMeters: 1000, modified: "2026-12-16T09:00:00Z" }],
  ])("%s", async (_, input) => {
    servePod({ [URL_]: await serialised(input) });
    const r = await readPrivacySettings(URL_);
    expect(r.ok, r.ok ? "" : podDescribe(r.error)).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({
      iri: `${URL_}#it`,
      schemaVersion: SCHEMA_VERSION,
      home: "home" in input ? input.home : undefined,
      defaultPrecisionMeters: input.defaultPrecisionMeters,
      modified: input.modified,
    });
  });
});

/* ══════════════════════════════════════════════════════ savePrivacySettings ══ */

type Seen = { headers: Headers; body: string };

/** Records every PUT to the settings URL and answers with `status`. */
function servePut(status: number, etag: string | null = '"v2"') {
  const seen: Seen[] = [];
  server.use(
    http.put(URL_, async ({ request }) => {
      seen.push({ headers: request.headers, body: await request.text() });
      return new HttpResponse(null, { status, headers: etag ? { etag } : {} });
    }),
  );
  return seen;
}

const save = (precondition: { create: true } | { etag: string }) =>
  savePrivacySettings({ fetch: globalThis.fetch, url: URL_, input: FIXTURE_INPUT, precondition });

describe("savePrivacySettings — every write carries a precondition", () => {
  it("creates with If-None-Match: * and no If-Match, sending the serialised graph", async () => {
    const seen = servePut(201);
    const r = await save({ create: true });

    expect(r.ok, r.ok ? "" : podDescribe(r.error)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get("if-none-match")).toBe("*");
    expect(seen[0].headers.get("if-match")).toBeNull();
    expect(seen[0].headers.get("content-type")).toMatch(/^text\/turtle/);
    expect(graphEquals(PRIVACY_TTL, seen[0].body, URL_).equal, "the body, not just the status").toBe(true);
  });

  it("updates with If-Match: <etag> and no If-None-Match, and reports the new ETag", async () => {
    const seen = servePut(205, '"v2"');
    const r = await save({ etag: '"v1"' });

    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get("if-match")).toBe('"v1"');
    expect(seen[0].headers.get("if-none-match")).toBeNull();
    expect(r).toEqual({ ok: true, value: { etag: '"v2"' } });
  });

  it("surfaces a 412 as a structured http error, and does not retry", async () => {
    const seen = servePut(412, null);
    const r = await save({ etag: '"stale"' });

    expect(r).toEqual({ ok: false, error: { kind: "http", url: URL_, status: 412 } });
    expect(seen, "never retry blind").toHaveLength(1);
  });

  it("writes nothing at all when the input does not serialise", async () => {
    const seen = servePut(201);
    const r = await savePrivacySettings({
      fetch: globalThis.fetch,
      url: URL_,
      input: { ...FIXTURE_INPUT, modified: "not a date" },
      precondition: { create: true },
    });
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(0);
  });
});

describe("savePrivacySettings — the next save's precondition survives a PUT with no ETag", () => {
  it("reports the ETag from a HEAD after a PUT that returned none", async () => {
    const seen = servePut(205, null);
    let heads = 0;
    server.use(
      http.head(URL_, () => {
        heads++;
        return new HttpResponse(null, { status: 200, headers: { etag: '"v2"' } });
      }),
    );

    const r = await save({ etag: '"v1"' });

    expect(seen).toHaveLength(1);
    expect(heads).toBe(1);
    expect(r).toEqual({ ok: true, value: { etag: '"v2"' } });
  });
});
