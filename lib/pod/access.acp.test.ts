import { readFileSync } from "node:fs";
import { getResourceInfoWithAcr, hasAccessibleAcr } from "@inrupt/solid-client/acp/acp";
import { describe, expect, it } from "vitest";
import { detectMechanism, resolveContainerAcl } from "@/lib/pod/access";

/**
 * Mechanism detection: "acp" or "wac" only on positive evidence. The Pod is a
 * stateful fake behind the injected fetch, seeded from the recorded ESS
 * fixtures; why not MSW: see ./notes.md#why-the-access-tests-fake-fetch
 */

type Recorded = {
  request: { method: string; url: string };
  response: { status: number; headers: Record<string, string>; body: string };
};
type Reply = { status: number; headers?: Record<string, string>; body?: string } | "network";

/** Keyed by "METHOD url". `put` replaces state, so later tasks can add writes. */
class FakePod {
  readonly state = new Map<string, Reply>();
  readonly queue = new Map<string, Reply[]>();
  readonly calls: { method: string; url: string }[] = [];

  /** First recorded answer per method+url wins: the state before any write. */
  seed(entries: Recorded[]): this {
    for (const { request, response } of entries) {
      const key = `${request.method} ${request.url}`;
      if (!this.state.has(key)) this.state.set(key, response);
    }
    return this;
  }

  /** The next request for method+url gets `reply`; later ones fall back to state. */
  once(method: string, url: string, reply: Reply): this {
    const key = `${method} ${url}`;
    this.queue.set(key, [...(this.queue.get(key) ?? []), reply]);
    return this;
  }

  put(method: string, url: string, reply: Reply): this {
    this.state.set(`${method} ${url}`, reply);
    return this;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    this.calls.push({ method, url });
    const reply = this.queue.get(`${method} ${url}`)?.shift() ?? this.state.get(`${method} ${url}`);
    if (reply === "network") throw new TypeError("fetch failed");
    if (!reply) return new Response(null, { status: 404 });
    const bodiless = method === "HEAD" || reply.status === 204 || !reply.body;
    const res = new Response(bodiless ? null : reply.body, { status: reply.status, headers: reply.headers });
    // A synthetic Response has url "", and the library resolves Link targets against it.
    return Object.defineProperty(res, "url", { value: url });
  };
}

const fixture = (name: string): Recorded[] =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/ess/${name}.json`, import.meta.url), "utf8"));

const ESS_ROOT = "https://storage.inrupt.com/POD-ID/";
const ESS_ACR = "https://authorization.inrupt.com/ACR-ID";
const essPod = () => new FakePod().seed(fixture("root-acr"));

/** CSS-shaped: the resource advertises `.acl`, and the `.acl` is a readable WAC document. */
const WAC_URL = "https://pod.test.example/travel/trips/";
const WEBID = "https://pod.test.example/profile/card#me";
function wacPod(): FakePod {
  const acl = `${WAC_URL}.acl`;
  const turtle = { "content-type": "text/turtle" };
  return new FakePod()
    .put("HEAD", WAC_URL, { status: 200, headers: { ...turtle, link: `<${acl}>; rel="acl"` } })
    .put("HEAD", acl, { status: 200, headers: turtle })
    .put("GET", acl, {
      status: 200,
      headers: { ...turtle, etag: '"acl-1"' },
      body: `@prefix acl: <http://www.w3.org/ns/auth/acl#>.
<${acl}#owner> a acl:Authorization; acl:agent <${WEBID}>; acl:accessTo <${WAC_URL}>;
  acl:default <${WAC_URL}>; acl:mode acl:Read, acl:Write, acl:Control.`,
    });
}

describe("the fakes are what they claim to be (controls, green before the feature)", () => {
  it("the CSS-shaped fake is a readable WAC ACL to the existing container path", async () => {
    const r = await resolveContainerAcl(wacPod().fetch, WAC_URL);
    expect(r.ok).toBe(true);
  });

  it("the ESS fake yields an accessible ACR through the library itself", async () => {
    const info = await getResourceInfoWithAcr(ESS_ROOT, { fetch: essPod().fetch });
    expect(hasAccessibleAcr(info)).toBe(true);
  });

  it("the ESS fixtures are NOT readable WAC, so 'wac' there would be a lie", async () => {
    const r = await resolveContainerAcl(essPod().fetch, ESS_ROOT);
    expect(r.ok).toBe(false);
  });
});

describe("detectMechanism", () => {
  it("answers 'acp' on the recorded ESS responses", async () => {
    const pod = essPod();
    const r = await detectMechanism(ESS_ROOT, pod.fetch);
    expect(r).toEqual({ ok: true, value: "acp" });
    // The ACR itself was read: positive evidence, not an inference from a header.
    expect(pod.calls).toContainEqual({ method: "GET", url: ESS_ACR });
  });

  it("answers 'wac' on a CSS-shaped fake with a readable .acl", async () => {
    const r = await detectMechanism(WAC_URL, wacPod().fetch);
    expect(r).toEqual({ ok: true, value: "wac" });
  });

  it.each([
    ["403", { status: 403 } as Reply],
    ["500", { status: 500 } as Reply],
    ["a network failure", "network" as Reply],
  ])("is an error, never 'wac', when the ACR read answers %s", async (_n, reply) => {
    const pod = essPod().put("GET", ESS_ACR, reply).put("HEAD", ESS_ACR, reply);
    const r = await detectMechanism(ESS_ROOT, pod.fetch);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.url).toBe(ESS_ROOT);
    expect(r.error.expected).toContain("access control resource");
    expect(r.error.found.length).toBeGreaterThan(0);
  });

  it.each(["HEAD", "GET"])(
    "is an error, never 'wac', when the ACR %s fails once and then answers as recorded",
    async (method) => {
      // The ACP read fails, the WAC fall-through then reads a GOOD ACR as an ACL.
      const pod = essPod().once(method, ESS_ACR, { status: 500 });
      const r = await detectMechanism(ESS_ROOT, pod.fetch);

      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("accessUnverified");
      // The injected failure was actually served, not left in the queue.
      expect(pod.queue.get(`${method} ${ESS_ACR}`)).toEqual([]);
    },
  );

  it("is an error when neither an ACL nor an ACR is readable", async () => {
    const bare = new FakePod().put("HEAD", WAC_URL, { status: 200, headers: { "content-type": "text/turtle" } });
    const r = await detectMechanism(WAC_URL, bare.fetch);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.url).toBe(WAC_URL);
    expect(r.error.expected).toContain("a readable WAC ACL");
  });

  it("only reads: no mutation while deciding", async () => {
    const pod = essPod();
    await detectMechanism(ESS_ROOT, pod.fetch);
    expect(pod.calls.length).toBeGreaterThan(0);
    expect(pod.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD")).toEqual([]);
  });
});
