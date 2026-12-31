// @vitest-environment jsdom
/** `usePrivacySettings` — load, validate and save §7.6. The Pod is faked over MSW, so the precondition
 *  and the body are asserted on the request that actually left, not on a spy's arguments. */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Parser } from "n3";
import { DCTERMS, DY } from "@/lib/vocab";
import { server } from "@/test/msw";
import { usePrivacySettings } from "./use-privacy-settings";
import type { StudioSessionLike } from "@/lib/studio/session";

afterEach(cleanup);

/* ═══════════════════════════════════════════ mock: lib/pod/access.ts (module) ══ */

/** Mocked as a module, as bootstrap.test.ts does: driving the real ACL
 *  negotiation through MSW would pin @inrupt/solid-client's request sequence.
 *  `log` is shared with the PUT handler, so ORDER is observable. */
const pod = vi.hoisted(() => ({
  log: [] as string[],
  inits: [] as { podRoot: string; webId?: string; fetch?: unknown }[],
  fail: false,
}));

/** An ACP ancestor-walk failure: travel/ still grants public read. */
const ANCESTOR = "https://pod.example/travel/";

vi.mock("@/lib/pod/access", () => ({
  initialiseContainers: async (o: { podRoot: string; webId?: string; fetch?: unknown }) => {
    pod.log.push(`init ${o.podRoot}`);
    pod.inits.push({ podRoot: o.podRoot, webId: o.webId, fetch: o.fetch });
    if (pod.fail)
      return {
        ok: false as const,
        error: { kind: "accessUnverified" as const, url: ANCESTOR, expected: "owner-only", found: "public read" },
      };
    return { ok: true as const, value: { podRoot: o.podRoot, containers: [] } };
  },
}));

afterEach(() => {
  pod.log.length = 0;
  pod.inits.length = 0;
  pod.fail = false;
});

/* ══════════════════════════════════════════════════════════════════ fixtures ══ */

const PRIVACY_TTL = [
  ...readFileSync("docs/data-model.md", "utf8").matchAll(/```turtle\n([\s\S]*?)```/g),
].map((m) => m[1])[6];
const URL_ = "https://pod.example/travel/settings/privacy.ttl";
const POD_ROOT = "https://pod.example/";
const WEBID = "https://owner.example/profile/card#me";
const CREDENTIAL = "DPoP test-owner-token";

/** The owner's fetch: it stamps a credential, and the fake Pod answers 401
 *  without it — so a read over the ambient `fetch` fails visibly. */
const session = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", CREDENTIAL);
    return globalThis.fetch(input, { ...init, headers });
  },
  info: { isLoggedIn: true, webId: WEBID },
} as unknown as StudioSessionLike;

type Put = { headers: Headers; body: string };

/** GET answers `get` (Turtle with ETag "v1", or a bare status); PUT answers
 *  the queued statuses in order, each with a fresh ETag. */
function servePod(get: string | number, putStatuses: number[] = [201]) {
  const puts: Put[] = [];
  server.use(
    http.get(URL_, ({ request }) => {
      if (request.headers.get("authorization") !== CREDENTIAL)
        return new HttpResponse("anonymous", { status: 401 });
      return typeof get === "number"
        ? new HttpResponse(null, { status: get })
        : HttpResponse.text(get, { headers: { "content-type": "text/turtle", etag: '"v1"' } });
    }),
    http.put(URL_, async ({ request }) => {
      puts.push({ headers: request.headers, body: await request.text() });
      pod.log.push(`put ${request.url}`);
      const status = putStatuses[puts.length - 1] ?? 500;
      return new HttpResponse(null, { status, headers: { etag: `"v${puts.length + 1}"` } });
    }),
  );
  return puts;
}

async function mounted() {
  const seed = { session, settingsUrl: URL_, podRoot: POD_ROOT, webId: WEBID };
  const rendered = renderHook(() => usePrivacySettings(seed));
  await waitFor(() => expect(rendered.result.current.state.kind).not.toBe("loading"));
  return rendered;
}

type Hook = Awaited<ReturnType<typeof mounted>>["result"];

function fill(result: Hook, values: Partial<Record<"lat" | "long" | "radiusMeters" | "defaultPrecisionMeters", string>>) {
  act(() => {
    for (const [field, value] of Object.entries(values))
      result.current.setField(field as keyof typeof values, value);
  });
}

async function save(result: Hook) {
  await act(async () => {
    await result.current.save();
  });
}

const predicatesOf = (ttl: string) =>
  new Parser({ baseIRI: URL_ }).parse(ttl).map((q) => q.predicate.value);

/* ══════════════════════════════════════════════════════════════════════ load ══ */

describe("usePrivacySettings — what the read leaves", () => {
  it("is loading first, and offers no save while it is", () => {
    servePod(PRIVACY_TTL);
    const seed = { session, settingsUrl: URL_, podRoot: POD_ROOT, webId: WEBID };
    const { result } = renderHook(() => usePrivacySettings(seed));
    expect(result.current.state.kind).toBe("loading");
    expect(result.current.canSave).toBe(false);
  });

  it("404 → an empty form in CREATE mode, over the session's own fetch", async () => {
    servePod(404);
    const { result } = await mounted();
    expect(result.current.state).toMatchObject({ kind: "ready", mode: "create" });
    expect(result.current.values).toMatchObject({ lat: "", long: "", radiusMeters: "" });
    expect(result.current.canSave).toBe(true);
  });

  it("200 → prefilled from the document, in UPDATE mode", async () => {
    servePod(PRIVACY_TTL);
    const { result } = await mounted();
    expect(result.current.state).toMatchObject({ kind: "ready", mode: "update" });
    expect(result.current.values).toEqual({
      lat: "45.4655",
      long: "9.1866",
      radiusMeters: "3000",
      defaultPrecisionMeters: "500",
    });
    expect(result.current.canSave).toBe(true);
  });

  it.each([
    ["401", 401],
    ["403", 403],
    ["a shape error", PRIVACY_TTL.replace("dy:defaultPrecisionMeters 500", "")],
  ])("%s → unreadable, with the detail, and NO save allowed", async (_, get) => {
    if (typeof get === "string") expect(get, "the mutation applied").not.toBe(PRIVACY_TTL);
    const puts = servePod(get);
    const { result } = await mounted();

    expect(result.current.state.kind).toBe("unreadable");
    if (result.current.state.kind === "unreadable")
      expect(result.current.state.detail).toContain(URL_);
    expect(result.current.canSave).toBe(false);

    // Valid values, so validation cannot be what stops the write — only the state guard.
    fill(result, { lat: "45.4655", long: "9.1866", radiusMeters: "3000", defaultPrecisionMeters: "500" });
    await save(result);
    expect(puts, "never a blind write over a document we could not read").toHaveLength(0);
    expect(result.current.outcome?.kind, "save was not merely refused as invalid").not.toBe("invalid");
  });

  it("a 200 with no ETag is unreadable too — there is no precondition to update with", async () => {
    server.use(
      http.get(URL_, () => HttpResponse.text(PRIVACY_TTL, { headers: { "content-type": "text/turtle" } })),
    );
    const { result } = await mounted();
    expect(result.current.state.kind).toBe("unreadable");
    expect(result.current.canSave).toBe(false);
  });
});

/* ════════════════════════════════════════════════════════════════ validation ══ */

describe("usePrivacySettings — invalid input writes nothing", () => {
  it.each([
    ["only a latitude", { lat: "45.4", long: "", radiusMeters: "" }],
    ["latitude and longitude with no radius", { lat: "45.4", long: "9.1", radiusMeters: "" }],
    ["a radius with no centre", { lat: "", long: "", radiusMeters: "3000" }],
    ["radius 0", { radiusMeters: "0" }],
    ["a negative radius", { radiusMeters: "-5" }],
    ["a fractional radius", { radiusMeters: "1.5" }],
    ["a radius that is not a number", { radiusMeters: "abc" }],
    ["precision 0", { defaultPrecisionMeters: "0" }],
    ["a fractional precision", { defaultPrecisionMeters: "2.5" }],
    ["no precision", { defaultPrecisionMeters: "" }],
    ["latitude 91", { lat: "91" }],
    ["latitude -90.5", { lat: "-90.5" }],
    ["longitude 181", { long: "181" }],
    ["longitude -181", { long: "-181" }],
  ])("%s", async (_, values) => {
    const puts = servePod(PRIVACY_TTL, [205]);
    const { result } = await mounted();
    fill(result, values);
    await save(result);

    expect(puts).toHaveLength(0);
    expect(result.current.outcome?.kind).toBe("invalid");
    if (result.current.outcome?.kind === "invalid")
      expect(result.current.outcome.issues.length).toBeGreaterThan(0);
  });

  it("control: the same valid prefilled form DOES write — the rejections above are not a broken save", async () => {
    const puts = servePod(PRIVACY_TTL, [205]);
    const { result } = await mounted();
    await save(result);
    expect(puts).toHaveLength(1);
  });

  it("all three home fields empty is legitimate: it writes, and writes no home triples", async () => {
    const puts = servePod(404, [201]);
    const { result } = await mounted();
    fill(result, { defaultPrecisionMeters: "1000" });
    await save(result);

    expect(puts).toHaveLength(1);
    const predicates = predicatesOf(puts[0].body);
    for (const p of [DY.homeLat, DY.homeLong, DY.homeRadiusMeters]) expect(predicates).not.toContain(p);
    expect(predicates).toContain(DY.defaultPrecisionMeters);
    expect(result.current.outcome?.kind).toBe("saved");
  });
});

/* ══════════════════════════════════════════════════════════════════════ save ══ */

describe("usePrivacySettings — save carries the right precondition", () => {
  it("creates with If-None-Match: *, then updates with the ETag the create returned", async () => {
    const puts = servePod(404, [201, 205]);
    const { result } = await mounted();
    fill(result, { lat: "45.4655", long: "9.1866", radiusMeters: "3000", defaultPrecisionMeters: "500" });

    await save(result);
    expect(puts[0].headers.get("if-none-match")).toBe("*");
    expect(puts[0].headers.get("if-match")).toBeNull();
    expect(puts[0].headers.get("authorization"), "over the session's fetch").toBe(CREDENTIAL);
    expect(result.current.outcome?.kind).toBe("saved");

    await save(result);
    expect(puts).toHaveLength(2);
    expect(puts[1].headers.get("if-match"), "the create's ETag, not a second create").toBe('"v2"');
    expect(puts[1].headers.get("if-none-match")).toBeNull();
  });

  it("updates with If-Match from the read, then from the update's own response", async () => {
    const puts = servePod(PRIVACY_TTL, [205, 205]);
    const { result } = await mounted();

    await save(result);
    expect(puts[0].headers.get("if-match")).toBe('"v1"');
    expect(puts[0].headers.get("if-none-match")).toBeNull();

    await save(result);
    expect(puts[1].headers.get("if-match"), "the etag was refreshed").toBe('"v2"');
  });

  it("writes the home centre exactly as typed, and a modified carrying a UTC offset", async () => {
    const puts = servePod(404, [201]);
    const { result } = await mounted();
    fill(result, { lat: "45.465512345678", long: "9.186612345678", radiusMeters: "3000", defaultPrecisionMeters: "500" });
    await save(result);

    const quads = new Parser({ baseIRI: URL_ }).parse(puts[0].body);
    const value = (p: string) => quads.find((q) => q.predicate.value === p)?.object.value;
    expect(Number(value(DY.homeLat))).toBe(45.465512345678);
    expect(Number(value(DY.homeLong))).toBe(9.186612345678);
    expect(value(DCTERMS.modified)).toMatch(/(Z|[+-]\d\d:\d\d)$/);
  });

  it("412 → conflict, saying so, and never retrying blind", async () => {
    const puts = servePod(PRIVACY_TTL, [412]);
    const { result } = await mounted();
    await save(result);

    expect(result.current.outcome?.kind).toBe("conflict");
    expect(puts).toHaveLength(1);
  });

  it("any other failed write → failed, carrying the detail", async () => {
    const puts = servePod(PRIVACY_TTL, [500]);
    const { result } = await mounted();
    await save(result);

    expect(puts).toHaveLength(1);
    expect(result.current.outcome?.kind).toBe("failed");
    if (result.current.outcome?.kind === "failed") expect(result.current.outcome.detail).toContain("500");
  });
});

/* ═══════════════════════════════════════════════ a write that returns no ETag ══ */

/** GET is 404 until the first PUT, then answers `reread` — Turtle with ETag
 *  "v9", a bare status, or a promise that has not resolved yet. PUT answers
 *  201/205 with NO ETag. */
function serveEtaglessPod(reread: () => Promise<Response> | Response) {
  const puts: Put[] = [];
  let gets = 0;
  server.use(
    http.get(URL_, () => {
      gets++;
      return puts.length === 0 ? new HttpResponse(null, { status: 404 }) : reread();
    }),
    http.put(URL_, async ({ request }) => {
      puts.push({ headers: request.headers, body: await request.text() });
      return new HttpResponse(null, { status: puts.length === 1 ? 201 : 205 });
    }),
    // putDocument's HEAD: no ETag here either, so the hook's re-read path still runs.
    http.head(URL_, () => new HttpResponse(null, { status: 200 })),
  );
  return { puts, gets: () => gets };
}

const rereadOk = () =>
  HttpResponse.text(PRIVACY_TTL, { headers: { "content-type": "text/turtle", etag: '"v9"' } });

describe("usePrivacySettings — a save whose PUT returns no ETag", () => {
  it("re-reads for one, then updates with it — never a second create, never a blind update", async () => {
    const pod = serveEtaglessPod(rereadOk);
    const { result } = await mounted();
    fill(result, { defaultPrecisionMeters: "500" });

    await save(result);
    expect(pod.puts[0].headers.get("if-none-match")).toBe("*");
    expect(pod.gets(), "the mount read, then a re-read").toBe(2);
    expect(result.current.state).toEqual({ kind: "ready", mode: "update", etag: '"v9"' });

    await save(result);
    expect(pod.puts).toHaveLength(2);
    expect(pod.puts[1].headers.get("if-match")).toBe('"v9"');
    expect(pod.puts[1].headers.get("if-none-match"), "not a second create").toBeNull();
  });

  it("offers no save while the re-read is in flight", async () => {
    let release!: () => void;
    const pending = new Promise<void>((r) => (release = r));
    const pod = serveEtaglessPod(async () => {
      await pending;
      return rereadOk();
    });
    const { result } = await mounted();
    fill(result, { defaultPrecisionMeters: "500" });

    let first!: Promise<void>;
    act(() => {
      first = result.current.save();
    });
    await waitFor(() => expect(pod.gets(), "the re-read has started").toBe(2));
    expect(result.current.canSave).toBe(false);
    await act(async () => {
      await result.current.save();
    });
    expect(pod.puts, "a second save during the re-read wrote nothing").toHaveLength(1);

    release();
    await act(async () => {
      await first;
    });
    expect(result.current.state).toMatchObject({ mode: "update", etag: '"v9"' });
  });

  it.each([
    ["the re-read fails", () => new HttpResponse(null, { status: 500 })],
    ["the re-read has no ETag either", () => HttpResponse.text(PRIVACY_TTL, { headers: { "content-type": "text/turtle" } })],
  ])("%s → unreadable, and no further save", async (_, reread) => {
    const pod = serveEtaglessPod(reread);
    const { result } = await mounted();
    fill(result, { defaultPrecisionMeters: "500" });
    await save(result);

    expect(pod.gets()).toBe(2);
    expect(result.current.state.kind).toBe("unreadable");
    expect(result.current.canSave).toBe(false);
    await save(result);
    expect(pod.puts, "neither a create nor a blind update follows").toHaveLength(1);
  });
});

/* ═══════════════════════ every save initialises the containers, ACP walk included ══ */

/** Review findings: a create PUT into a travel/settings/ with no own ACL inherits
 *  travel/'s PUBLIC default (§4, "The settings container is owner-only"); and on
 *  ACP a public member policy on an ANCESTOR leaks privacy.ttl unless the ancestor
 *  walk runs. createContainer alone skips that walk, and the update path checked
 *  nothing. So every save — create and update — goes through initialiseContainers
 *  (idempotent; all §4 containers plus the walk) before its PUT. */
describe("usePrivacySettings — every save initialises the containers before its PUT", () => {
  const VALID = { lat: "45.4655", long: "9.1866", radiusMeters: "3000", defaultPrecisionMeters: "500" };

  it.each([
    ["create", 404, [201], "if-none-match", "*"],
    ["update", PRIVACY_TTL, [205], "if-match", '"v1"'],
  ] as const)("%s: initialiseContainers({podRoot, webId}) over the session fetch, BEFORE the PUT", async (mode, get, statuses, header, value) => {
    const puts = servePod(get, [...statuses]);
    const { result } = await mounted();
    expect(result.current.state).toMatchObject({ mode });
    fill(result, VALID);
    await save(result);

    expect(puts).toHaveLength(1);
    expect(puts[0].headers.get(header), "the PUT carried its precondition").toBe(value);
    expect(result.current.outcome?.kind).toBe("saved");
    expect(pod.inits, "initialised exactly once for this save").toEqual([
      { podRoot: POD_ROOT, webId: WEBID, fetch: session.fetch },
    ]);
    expect(pod.log, "initialised before the PUT").toEqual([`init ${POD_ROOT}`, `put ${URL_}`]);
  });

  it("initialises again on the SECOND save (now an update), not just the first", async () => {
    const puts = servePod(404, [201, 205]);
    const { result } = await mounted();
    fill(result, VALID);
    await save(result);
    await save(result);

    expect(puts).toHaveLength(2);
    expect(pod.log).toEqual([`init ${POD_ROOT}`, `put ${URL_}`, `init ${POD_ROOT}`, `put ${URL_}`]);
  });

  it.each([
    ["create", 404, [201]],
    ["update", PRIVACY_TTL, [205]],
  ] as const)("%s: initialiseContainers fails (ACP ancestor walk) → NO PUT, failed with the detail", async (mode, get, statuses) => {
    pod.fail = true;
    const puts = servePod(get, [...statuses]);
    const { result } = await mounted();
    const before = result.current.state;
    expect(before).toMatchObject({ kind: "ready", mode });
    fill(result, VALID);
    await save(result);

    expect(pod.inits, "the initialise was attempted — not a save refused for another reason").toHaveLength(1);
    expect(puts, "never a write into a container whose access is unverified").toHaveLength(0);
    expect(result.current.outcome?.kind).toBe("failed");
    if (result.current.outcome?.kind === "failed") {
      expect(result.current.outcome.detail).toContain(ANCESTOR);
      expect(result.current.outcome.detail).toContain("public read");
    }
    expect(result.current.state, "mode (and etag) unchanged: a retry is the same write").toEqual(before);
    expect(result.current.canSave).toBe(true);
  });
});
