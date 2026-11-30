import { readFileSync } from "node:fs";
/* eslint-disable-next-line no-restricted-imports --
   Reads the ACR back to check access.ts's own writes. Remove if access.ts exports a read-back. */
import { getResourceInfoWithAcr, hasAccessibleAcr } from "@inrupt/solid-client/acp/acp";
import { describe, expect, it } from "vitest";
import {
  acpAncestorWalk,
  acpOwnerOnlyViolation,
  createContainer,
  detectMechanism,
  getAccess,
  initialiseContainers,
  makePrivate,
  makePublic,
  resolveContainerAcl,
  setInheritedPublicRead,
} from "@/lib/pod/access";
import { NS } from "@/lib/vocab";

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
  /** Request bodies, kept apart from `calls` so those stay comparable by method+url. */
  readonly sent: { method: string; url: string; body: string; status: number }[] = [];
  readonly hooks = new Map<string, (body: string) => void>();

  /** Run `fn` when a successful `method url` is served: how a write changes later reads. */
  on(method: string, url: string, fn: (body: string) => void): this {
    this.hooks.set(`${method} ${url}`, fn);
    return this;
  }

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
    const sentBody = typeof init?.body === "string" ? init.body : "";
    const entry = { method, url, body: sentBody, status: 0 };
    this.sent.push(entry);
    const reply = this.queue.get(`${method} ${url}`)?.shift() ?? this.state.get(`${method} ${url}`);
    entry.status = reply === "network" ? 0 : (reply?.status ?? 404);
    if (reply === "network") throw new TypeError("fetch failed");
    if (!reply) return new Response(null, { status: 404 });
    if (reply.status < 300) this.hooks.get(`${method} ${url}`)?.(sentBody);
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

/* ---------------------------------------------- owner-only check and ancestor walk */

const OWNER = "https://id.example/owner";
const AUTHZ = "https://authorization.inrupt.com/";
const PUBLIC_POLICY = `${AUTHZ}ACR-ID-5#pubMembers`;
const rec = (name: string, method: string, url: string): Recorded => {
  const hit = fixture(name).find((e) => e.request.method === method && e.request.url === url);
  if (!hit) throw new Error(`no recorded ${method} ${url} in ${name}`);
  return hit;
};
const ROOT_ACR_BODY = rec("root-acr", "GET", ESS_ACR).response.body;
const asReply = (e: Recorded): Exclude<Reply, "network"> => ({ status: e.response.status, headers: e.response.headers, body: e.response.body });

/** Replace `from` and prove it applied, so a missed anchor cannot pass the unmodified fixture. */
function edited(body: string, from: string | RegExp, to: string): string {
  const out = body.replace(from, to);
  expect(out).not.toBe(body);
  return out;
}

async function acrOf(pod: FakePod, url: string) {
  const info = await getResourceInfoWithAcr(url, { fetch: pod.fetch });
  expect(hasAccessibleAcr(info)).toBe(true);
  return info as Parameters<typeof acpOwnerOnlyViolation>[0];
}

/** The root ACR, with its GET body replaced. */
const rootWith = (body: string) => essPod().put("GET", ESS_ACR, { ...asReply(rec("root-acr", "GET", ESS_ACR)), body });

describe("acpOwnerOnlyViolation", () => {
  it("passes the recorded root ACR", async () => {
    expect(acpOwnerOnlyViolation(await acrOf(essPod(), ESS_ROOT), OWNER)).toBeNull();
  });

  it("refuses the same ACR for a different owner, so the pass above is not 'accept all'", async () => {
    const v = acpOwnerOnlyViolation(await acrOf(essPod(), ESS_ROOT), "https://id.example/someone-else");
    expect(v).toEqual(expect.any(String));
  });

  it("refuses the recorded public member policy, naming it", async () => {
    const pod = new FakePod().seed(fixture("container-public-member-acr"));
    const after = fixture("container-public-member-acr")[6];
    expect(after.response.body).toContain("#pubMembers"); // the post-grant state, not the first GET
    pod.put("GET", `${AUTHZ}ACR-ID-5`, asReply(after));

    const v = acpOwnerOnlyViolation(await acrOf(pod, `${ESS_ROOT}where-i-go-acp-capture-SCRATCH/inh/`), OWNER);
    expect(v).toContain(PUBLIC_POLICY);
  });

  it.each([
    ["an AuthenticatedAgent matcher", `<http://www.w3.org/ns/solid/acp#AuthenticatedAgent>`],
    ["another agent", `<https://id.example/someone-else>`],
  ])("refuses %s", async (_n, matcher) => {
    const body = edited(ROOT_ACR_BODY, `<${OWNER}>`, matcher);
    expect(body).toContain(matcher);
    expect(body).not.toContain(OWNER);

    const v = acpOwnerOnlyViolation(await acrOf(rootWith(body), ESS_ROOT), OWNER);
    expect(v).toContain("POLICY-ID");
  });

  it.each([
    ["policy", "POLICY-ID-2"],
    ["matcher", "POLICY-ID-3"],
  ])("fails closed on a %s referenced but absent from the ACR", async (_n, id) => {
    // Drop the subject block that defines `id`; its references stay behind.
    const head = `<${AUTHZ}ACR-ID#${id}>\n        a `;
    const body = ROOT_ACR_BODY.split("\n\n").filter((b) => !b.startsWith(head)).join("\n\n");
    expect(body).not.toBe(ROOT_ACR_BODY);
    expect(body).not.toContain(head);
    expect(body).toContain("#POLICY-ID>"); // the referencing resources are still there

    const v = acpOwnerOnlyViolation(await acrOf(rootWith(body), ESS_ROOT), OWNER);
    expect(v).toEqual(expect.any(String));
  });

  it("refuses a public acp:access policy on the ACR itself", async () => {
    const extra = `
<${ESS_ACR}> <http://www.w3.org/ns/solid/acp#access> <${ESS_ACR}#acrPublic> .
<${ESS_ACR}#acrPublic> a <http://www.w3.org/ns/solid/acp#Policy>;
  <http://www.w3.org/ns/solid/acp#allow> <http://www.w3.org/ns/auth/acl#Read>;
  <http://www.w3.org/ns/solid/acp#anyOf> <${ESS_ACR}#acrPublicM> .
<${ESS_ACR}#acrPublicM> a <http://www.w3.org/ns/solid/acp#Matcher>;
  <http://www.w3.org/ns/solid/acp#agent> <http://www.w3.org/ns/solid/acp#PublicAgent> .
`;
    const body = ROOT_ACR_BODY + extra;
    expect(body).toContain("#acrPublic>");

    const v = acpOwnerOnlyViolation(await acrOf(rootWith(body), ESS_ROOT), OWNER);
    expect(v).toContain("acrPublic");
  });
});

/** The recorded child shape: its own ACR, whose policy refs point at the ROOT ACR's document. */
const CHILD_ACR_BODY = rec("fresh-container-acr", "GET", `${AUTHZ}ACR-ID-4`).response.body;
const ROOT_POLICY = `${AUTHZ}ACR-ID#POLICY-ID`;
function container(pod: FakePod, url: string, n: number, body?: string): void {
  const acr = `${AUTHZ}ACR-ID-${n}`;
  const own = edited(CHILD_ACR_BODY, `<${AUTHZ}ACR-ID-4>`, `<${acr}>`);
  const link = `<http://www.w3.org/ns/ldp#Container>; rel="type", <${acr}>; rel="acl"`;
  pod.put("HEAD", url, { status: 200, headers: { "content-type": "text/turtle", link } });
  for (const m of ["HEAD", "GET"]) {
    const base = rec("root-acr", m, ESS_ACR).response;
    pod.put(m, acr, { status: 200, headers: base.headers, body: m === "GET" ? (body ?? own) : "" });
  }
}

/** A standalone ACR document at ACR-ID-<n>, the root's owner-only ACR renamed. */
function externalAcr(pod: FakePod, n: number, edit?: (b: string) => string): string {
  const url = `${AUTHZ}ACR-ID-${n}`;
  const renamed = edited(ROOT_ACR_BODY, /ACR-ID/g, `ACR-ID-${n}`);
  const base = rec("root-acr", "GET", ESS_ACR).response;
  pod.put("GET", url, { status: 200, headers: base.headers, body: edit ? edit(renamed) : renamed });
  return url;
}

describe("acpAncestorWalk", () => {
  const DOC = `${ESS_ROOT}trips/a/doc.ttl`;
  const walkPod = () => {
    const pod = essPod();
    container(pod, `${ESS_ROOT}trips/a/`, 6);
    container(pod, `${ESS_ROOT}trips/`, 7);
    return pod;
  };

  it("stops at the pim:Storage root and requests nothing above it", async () => {
    const pod = walkPod();
    const r = await acpAncestorWalk(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(r).toEqual({ ok: true, value: null });
    // Every ancestor up to and including the root was actually read ...
    for (const u of [`${ESS_ROOT}trips/a/`, `${ESS_ROOT}trips/`, ESS_ROOT]) {
      expect(pod.calls).toContainEqual({ method: "HEAD", url: u });
    }
    // ... and nothing else on the storage host, nor the origin root above it.
    const outside = pod.calls.filter((c) => !c.url.startsWith(ESS_ROOT) && !c.url.startsWith(AUTHZ));
    expect(outside).toEqual([]);
  });

  it("errs without pim:Storage, fail closed", async () => {
    const pod = walkPod();
    const head = rec("root-acr", "HEAD", ESS_ROOT).response;
    const link = edited(head.headers.link, '<http://www.w3.org/ns/pim/space#Storage>; rel="type", ', "");
    expect(link).not.toContain("space#Storage");
    pod.put("HEAD", ESS_ROOT, { status: 200, headers: { ...head.headers, link } });

    const r = await acpAncestorWalk(DOC, { fetch: pod.fetch, webId: OWNER });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
  });

  it("refuses a grandparent passing public read down, naming the policy", async () => {
    const pod = walkPod();
    const after = fixture("container-public-member-acr")[6];
    container(pod, `${ESS_ROOT}trips/`, 5, after.response.body); // reuse ACR-ID-5's public grant
    expect(after.response.body).toContain("#pubMembers");

    const r = await acpAncestorWalk(DOC, { fetch: pod.fetch, webId: OWNER });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.url).toBe(`${ESS_ROOT}trips/`);
    expect(r.error.found).toContain("pubMembers");
  });
  describe("policies referenced from another ACR document are resolved, not refused", () => {
    const SCRATCH = `${ESS_ROOT}where-i-go-acp-capture-SCRATCH/`;
    /** A container whose ACR refs point at ACR-ID-9 (a non-ancestor), edited by `ext`. */
    function viaNine(ext?: (b: string) => string, ref = `${AUTHZ}ACR-ID-9#POLICY-ID`) {
      const pod = essPod();
      const body = edited(CHILD_ACR_BODY, new RegExp(ROOT_POLICY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), ref);
      expect(body).toContain(ref);
      expect(body).not.toContain(ROOT_POLICY);
      const own = edited(body, `<${AUTHZ}ACR-ID-4>`, `<${AUTHZ}ACR-ID-8>`);
      container(pod, SCRATCH, 8, own);
      if (!ref.startsWith(AUTHZ)) return pod;
      externalAcr(pod, 9, ext);
      return pod;
    }
    const walk = (pod: FakePod) => acpAncestorWalk(`${SCRATCH}doc.ttl`, { fetch: pod.fetch, webId: OWNER });

    it("passes a fresh container whose ACR references the root ACR's owner-only policy (fetched)", async () => {
      const pod = essPod().seed(fixture("fresh-container-acr"));
      expect(CHILD_ACR_BODY).toContain(ROOT_POLICY); // the real recorded shape: a cross-document ref

      expect(await walk(pod)).toEqual({ ok: true, value: null });
      expect(pod.calls).toContainEqual({ method: "GET", url: ESS_ACR });
    });

    it("passes when the referenced ACR-ID-9 document is owner-only (control for the refusals below)", async () => {
      const pod = viaNine();
      expect(await walk(pod)).toEqual({ ok: true, value: null });
      expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-9` });
    });

    it.each([403, 500])("refuses when the referenced external ACR answers %i, naming the policy", async (status) => {
      const pod = viaNine();
      pod.put("GET", `${AUTHZ}ACR-ID-9`, { status });
      const r = await walk(pod);

      expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-9` });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("accessUnverified");
      if (r.error.kind !== "accessUnverified") return;
      expect(r.error.found).toContain(`${AUTHZ}ACR-ID-9#POLICY-ID`);
    });

    it("refuses when the referenced external policy grants the public", async () => {
      const pod = viaNine((b) => edited(b, `<${OWNER}>`, "<http://www.w3.org/ns/solid/acp#PublicAgent>"));
      const r = await walk(pod);

      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("accessUnverified");
      if (r.error.kind !== "accessUnverified") return;
      expect(r.error.found).toContain("ACR-ID-9#");
    });

    it("fails closed when the policy is absent from both the ACR and the fetched document", async () => {
      const head = `<${AUTHZ}ACR-ID-9#POLICY-ID-2>\n        a `;
      const pod = viaNine((b) => {
        const out = b.split("\n\n").filter((x) => !x.startsWith(head)).join("\n\n");
        expect(out).not.toBe(b);
        return out;
      });
      const r = await walk(pod);
      expect(r.ok).toBe(false);
    });

    it("refuses a policy on a different origin, and never contacts that origin", async () => {
      const ref = "https://other.example/acr#POLICY-ID";
      const pod = viaNine(undefined, ref);
      const r = await walk(pod);

      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("accessUnverified");
      if (r.error.kind !== "accessUnverified") return;
      expect(r.error.found).toContain(ref);
      expect(pod.calls.filter((c) => c.url.startsWith("https://other.example"))).toEqual([]);
    });
  });
});

/* ---------------------------------------- fix round 1: grants the check must not miss */

const PFX = `@prefix acp: <http://www.w3.org/ns/solid/acp#>.
@prefix acl: <http://www.w3.org/ns/auth/acl#>.
`;
const PUB_MATCHER = `<${ESS_ACR}#pm> a acp:Matcher; acp:agent acp:PublicAgent .`;
const pubPolicy = (id: string, mode: string) =>
  `<${ESS_ACR}#${id}> a acp:Policy; acp:allow acl:${mode}; acp:anyOf <${ESS_ACR}#pm> .`;

describe("acpOwnerOnlyViolation: grants beyond the owner that must not pass", () => {
  /** Owner-only root ACR plus `extra`; the append is asserted, then the violation is read. */
  async function violation(extra: string): Promise<string | null> {
    const body = `${ROOT_ACR_BODY}\n${PFX}${extra}\n`;
    expect(body.length).toBeGreaterThan(ROOT_ACR_BODY.length);
    return acpOwnerOnlyViolation(await acrOf(rootWith(body), ESS_ROOT), OWNER);
  }

  it("control: the same prefix block alone leaves the root passing", async () => {
    expect(await violation("")).toBeNull();
  });

  it.each([
    ["(a) a blank-node anyOf matcher beside the owner matcher", `<${ESS_ACR}#POLICY-ID-2> acp:anyOf [ acp:agent acp:PublicAgent ] .`],
    ["(b) a blank-node AccessControl on the ACR", `<${ESS_ACR}> acp:accessControl [ acp:apply <${ESS_ACR}#pub> ] .\n${pubPolicy("pub", "Read")}\n${PUB_MATCHER}`],
    ["(c) a blank-node policy applied by a named AccessControl", `<${ESS_ACR}#POLICY-ID> acp:apply [ a acp:Policy; acp:allow acl:Read; acp:anyOf <${ESS_ACR}#pm> ] .\n${PUB_MATCHER}`],
  ])("refuses %s", async (_n, extra) => {
    expect(await violation(extra)).toEqual(expect.any(String));
  });

  const accessMembers = (acr: string) => `
<${acr}> acp:accessMembers <${acr}#acPub> .
<${acr}#acPub> a acp:AccessControl; acp:apply <${acr}#pubW> .
<${acr}#pubW> a acp:Policy; acp:allow acl:Write; acp:anyOf <${acr}#pm> .
<${acr}#pm> a acp:Matcher; acp:agent acp:PublicAgent .`;

  it("refuses a public Write policy reached through acp:accessMembers", async () => {
    expect(await violation(accessMembers(ESS_ACR))).toContain("acPub");
  });

  it("refuses a node typed both Policy and AccessControl that applies a public policy", async () => {
    const extra = `<${ESS_ACR}> acp:accessControl <${ESS_ACR}#x> .
<${ESS_ACR}#x> a acp:Policy, acp:AccessControl; acp:apply <${ESS_ACR}#pub> .
${pubPolicy("pub", "Read")}
${PUB_MATCHER}`;
    expect(await violation(extra)).toEqual(expect.any(String));
  });
});

describe("acpAncestorWalk: further grants and input", () => {
  it("refuses an ancestor whose acp:accessMembers passes a public Write down", async () => {
    const pod = essPod();
    const acr = `${AUTHZ}ACR-ID-6`;
    const extra = `${PFX}
<${acr}> acp:accessMembers <${acr}#acPub> .
<${acr}#acPub> a acp:AccessControl; acp:apply <${acr}#pubW> .
<${acr}#pubW> a acp:Policy; acp:allow acl:Write; acp:anyOf <${acr}#pm> .
<${acr}#pm> a acp:Matcher; acp:agent acp:PublicAgent .`;
    const own = edited(CHILD_ACR_BODY, `<${AUTHZ}ACR-ID-4>`, `<${acr}>`);
    container(pod, `${ESS_ROOT}trips/a/`, 6, `${own}\n${extra}`);
    container(pod, `${ESS_ROOT}trips/`, 7);
    expect(pod.state.get(`GET ${acr}`)).toMatchObject({ body: expect.stringContaining("#acPub") });

    const r = await acpAncestorWalk(`${ESS_ROOT}trips/a/doc.ttl`, { fetch: pod.fetch, webId: OWNER });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.found).toContain("acPub");
  });

  it("returns an error Result, not a throw, for a string that is not a URL", async () => {
    const pod = essPod();
    const r = await acpAncestorWalk("not a url", { fetch: pod.fetch, webId: OWNER });
    expect(r.ok).toBe(false);
    expect(pod.calls).toEqual([]);
  });
});

/* ------------------------------------------------ fix round 2: policies without a type */

describe("untyped policies are still policies", () => {
  /** A public-read allow policy with NO rdf:type, hung off `acr` at `pred`. */
  const untyped = (acr: string, pred: string) => `${PFX}
<${acr}> ${pred} <${acr}#pub> .
<${acr}#pub> acp:allow acl:Read; acp:anyOf <${acr}#pm> .
<${acr}#pm> a acp:Matcher; acp:agent acp:PublicAgent .`;

  it("refuses an untyped public policy under acp:access on the ACR itself", async () => {
    const extra = untyped(ESS_ACR, "acp:access");
    const body = `${ROOT_ACR_BODY}\n${extra}\n`;
    expect(extra).toContain("#pub> acp:allow");
    expect(extra).not.toMatch(/#pub> a /);

    expect(acpOwnerOnlyViolation(await acrOf(rootWith(body), ESS_ROOT), OWNER)).toContain("#pub");
  });

  it("refuses an ancestor passing an untyped public policy down via acp:memberAccessControl", async () => {
    const pod = essPod();
    const acr = `${AUTHZ}ACR-ID-6`;
    const extra = untyped(acr, "acp:memberAccessControl");
    expect(extra).toContain(`memberAccessControl <${acr}#pub>`);
    expect(extra).not.toMatch(/#pub> a /);
    const own = edited(CHILD_ACR_BODY, `<${AUTHZ}ACR-ID-4>`, `<${acr}>`);
    container(pod, `${ESS_ROOT}trips/a/`, 6, `${own}\n${extra}`);
    container(pod, `${ESS_ROOT}trips/`, 7);

    const r = await acpAncestorWalk(`${ESS_ROOT}trips/a/doc.ttl`, { fetch: pod.fetch, webId: OWNER });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.found).toContain("#pub");
  });
});

/* --------------------------------------------------- Task 4: the ACP container path */

describe("the ACP container path", () => {
  const OWNER_STATE = {
    read: false,
    append: false,
    write: false,
    inherits: false,
    inheritsVerifiedBy: "notApplicable",
    verifiedBy: "rules",
  };
  const PUBLIC_ACR_BODY = fixture("container-public-member-acr")[6].response.body;

  /** `url` does not exist yet: the first HEAD is 404, PUT creates it, then it answers with its own ACR. */
  function newContainer(pod: FakePod, url: string, n: number, body?: string): void {
    container(pod, url, n, body);
    pod.once("HEAD", url, { status: 404 }).put("PUT", url, { status: 201 });
  }
  const writes = (pod: FakePod, pred: (u: string) => boolean) =>
    pod.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD" && pred(c.url));
  const isAcr = (u: string) => u.startsWith(AUTHZ);
  const TRAVEL = `${ESS_ROOT}travel/`;

  it("createContainer on ACP creates, checks, and sends no ACR write", async () => {
    const pod = essPod();
    newContainer(pod, TRAVEL, 10);
    const r = await createContainer(TRAVEL, { fetch: pod.fetch, webId: OWNER });

    expect(r).toEqual({ ok: true, value: { url: TRAVEL, ...OWNER_STATE } });
    expect(pod.calls).toContainEqual({ method: "PUT", url: TRAVEL });
    expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-10` });
    expect(writes(pod, isAcr)).toEqual([]);
    expect(writes(pod, (u) => u.endsWith(".acl"))).toEqual([]);
  });

  it("createContainer on ACP with no webId errs, naming the webId", async () => {
    const pod = essPod();
    newContainer(pod, TRAVEL, 10);
    const r = await createContainer(TRAVEL, { fetch: pod.fetch });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(`${r.error.expected} ${r.error.found}`).toMatch(/webId/i);
    expect(writes(pod, isAcr)).toEqual([]);
  });

  it("createContainer on ACP refuses a container whose ACR grants the public, deleting nothing", async () => {
    const pod = essPod();
    expect(PUBLIC_ACR_BODY).toContain("#pubMembers"); // the recorded post-grant state
    newContainer(pod, TRAVEL, 5, PUBLIC_ACR_BODY);
    const r = await createContainer(TRAVEL, { fetch: pod.fetch, webId: OWNER });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.found).toContain("pubMembers");
    expect(pod.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    expect(writes(pod, isAcr)).toEqual([]);
  });

  describe("initialiseContainers", () => {
    const POD = `${ESS_ROOT}pod/`;
    /** Four new containers, each owner-only on its own; `pod/` above them is the ancestor under test. */
    function initPod(ancestorBody?: string): FakePod {
      const pod = essPod();
      container(pod, POD, ancestorBody ? 5 : 14, ancestorBody);
      ["travel/", "travel/trips/", "travel/media/", "travel/settings/"].forEach((seg, i) => {
        newContainer(pod, `${POD}${seg}`, 10 + i);
      });
      return pod;
    }
    const init = (pod: FakePod) => initialiseContainers({ fetch: pod.fetch, podRoot: POD, webId: OWNER });

    it("reports all four containers when every ancestor is owner-only", async () => {
      const pod = initPod();
      const r = await init(pod);

      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.containers.map((c) => c.url)).toEqual(
        ["travel/", "travel/trips/", "travel/media/", "travel/settings/"].map((x) => `${POD}${x}`),
      );
      expect(r.value.containers.every((c) => c.inherits === false)).toBe(true);
      expect(writes(pod, isAcr)).toEqual([]);
    });

    it("refuses when an ancestor passes public read down", async () => {
      expect(PUBLIC_ACR_BODY).toContain("#pubMembers");
      const pod = initPod(PUBLIC_ACR_BODY);
      const r = await init(pod);

      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.kind).toBe("accessUnverified");
      if (r.error.kind !== "accessUnverified") return;
      expect(r.error.url).toBe(POD);
      expect(r.error.found).toContain("pubMembers");
      expect(writes(pod, isAcr)).toEqual([]);
    });
  });
});

/* ------------------------------------- Task 5: documents on ACP, setInheritedPublicRead */

describe("documents on ACP", () => {
  const SCRATCH = `${ESS_ROOT}where-i-go-acp-capture-SCRATCH/`;
  const DOC = `${SCRATCH}doc.ttl`;
  const ACR2 = `${AUTHZ}ACR-ID-2`;
  const grantFx = fixture("doc-public-grant-acr");
  const BEFORE = asReply(rec("doc-public-grant-acr", "GET", ACR2));
  const AFTER = asReply(grantFx[6]);
  const PUBLIC = `${NS.acp}PublicAgent`;

  /** The doc starts private; a PATCH to its ACR is what makes the next GET show the grant (and back). */
  function docPod(opts: { granted?: boolean } = {}): FakePod {
    expect(BEFORE.body).not.toContain(PUBLIC);
    expect(AFTER.body).toContain(PUBLIC);
    const pod = new FakePod().seed(fixture("owner-head-granted-doc")).seed(grantFx).seed(fixture("fresh-container-acr")).seed(fixture("root-acr"));
    pod.put("GET", ACR2, opts.granted ? AFTER : BEFORE);
    pod.on("PATCH", ACR2, () => pod.put("GET", ACR2, opts.granted ? BEFORE : AFTER));
    return pod;
  }
  const patches = (pod: FakePod) => pod.sent.filter((c) => c.method === "PATCH" && c.url === ACR2);

  it("makePublic sends the ACR write, reads it back, and walks the ancestors", async () => {
    const pod = docPod();
    const r = await makePublic(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(r).toMatchObject({ ok: true, value: { url: DOC, read: true, append: false, write: false } });
    expect(patches(pod)).toHaveLength(1);
    expect(patches(pod)[0].body.length).toBeGreaterThan(0);
    // The grant is visible only because the PATCH changed the fake: a GET after it, not a replay.
    const lastGet = pod.calls.map((c, i) => ({ ...c, i })).filter((c) => c.method === "GET" && c.url === ACR2).pop();
    const patchAt = pod.calls.findIndex((c) => c.method === "PATCH");
    expect(lastGet && lastGet.i).toBeGreaterThan(patchAt);
    expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-4` }); // the walk read the parent's ACR
  });

  it.each([
    ["makePublic", false, (pod: FakePod) => makePublic(DOC, { fetch: pod.fetch })],
    ["makePrivate", true, (pod: FakePod) => makePrivate(DOC, { fetch: pod.fetch })],
    ["setInheritedPublicRead", false, (pod: FakePod) =>
      setInheritedPublicRead(DOC, true, { fetch: pod.fetch } as { fetch: typeof pod.fetch; webId: string })],
  ])("%s on ACP with no webId is refused before any ACR write", async (_n, granted, run) => {
    const pod = docPod({ granted });
    const r = await run(pod);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(`${r.error.expected} ${r.error.found}`).toMatch(/webId/i);
    expect(pod.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD")).toEqual([]);
  });

  it.each([
    ["makePublic", false, (pod: FakePod) => makePublic(DOC, { fetch: pod.fetch })],
    ["makePrivate", true, (pod: FakePod) => makePrivate(DOC, { fetch: pod.fetch })],
  ])("%s with no webId returns the detection error, and writes nothing, when detection fails", async (_n, granted, run) => {
    const pod = docPod({ granted }).once("HEAD", ACR2, { status: 500 });
    const r = await run(pod);

    // The injected failure was served, so detection really did fail.
    expect(pod.queue.get(`HEAD ${ACR2}`)).toEqual([]);
    expect(pod.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD")).toEqual([]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.expected).toContain("access control resource");
  });

  it("setInheritedPublicRead on ACP grants, verifies, and returns governedBy 'own'", async () => {
    const pod = docPod();
    const r = await setInheritedPublicRead(DOC, true, { fetch: pod.fetch, webId: OWNER });

    expect(r).toMatchObject({
      ok: true,
      value: { url: DOC, governedBy: "own", read: true, write: false, append: false, inherits: false, inheritsVerifiedBy: "notApplicable" },
    });
    expect(patches(pod)).toHaveLength(1);
    expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-4` });
  });

  it("makePrivate on ACP errs when an ancestor still passes public read down", async () => {
    const pod = docPod({ granted: true });
    const publicBody = fixture("container-public-member-acr")[6].response.body;
    expect(publicBody).toContain("#pubMembers");
    container(pod, SCRATCH, 5, publicBody); // the parent now hands public read to its members
    const r = await makePrivate(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(patches(pod)).toHaveLength(1); // the revoke itself was sent
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("accessUnverified");
    if (r.error.kind !== "accessUnverified") return;
    expect(r.error.url).toBe(SCRATCH);
    expect(r.error.found).toContain("pubMembers");
  });

  /** Once the write has been read back, the NEXT request for the ACR HEAD (the mechanism probe) answers 500. */
  function failProbeAfterWrite(pod: FakePod): void {
    const write = pod.hooks.get(`PATCH ${ACR2}`)!;
    pod.on("PATCH", ACR2, (body) => {
      write(body);
      let readBack = true;
      pod.on("GET", ACR2, () => {
        if (readBack) pod.once("HEAD", ACR2, { status: 500 });
        readBack = false;
      });
    });
  }
  const publicParent = (pod: FakePod) => {
    const publicBody = fixture("container-public-member-acr")[6].response.body;
    expect(publicBody).toContain("#pubMembers");
    container(pod, SCRATCH, 5, publicBody); // the parent hands public read to its members
  };

  it("makePrivate on ACP errs, not ok, when the mechanism probe fails after the write", async () => {
    const pod = docPod({ granted: true });
    publicParent(pod);
    failProbeAfterWrite(pod);
    const r = await makePrivate(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(patches(pod)).toHaveLength(1);
    expect(r.ok).toBe(false);
  });

  it("setInheritedPublicRead(false) on ACP errs, not ok, when the mechanism probe fails after the write", async () => {
    const pod = docPod({ granted: true });
    publicParent(pod);
    failProbeAfterWrite(pod);
    const r = await setInheritedPublicRead(DOC, false, { fetch: pod.fetch, webId: OWNER });

    expect(patches(pod)).toHaveLength(1);
    expect(r.ok).toBe(false);
  });

  it("an owner WAC-Allow without public= is not read as public:false", async () => {
    const head = rec("owner-head-granted-doc", "HEAD", DOC).response.headers["wac-allow"];
    expect(head).toBe('user="read control write"'); // the recorded header carries no public=
    const pod = docPod({ granted: true });
    const r = await getAccess(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(r).toMatchObject({ ok: true, value: { read: true, verifiedBy: "rules" } });
  });

  it("control: a WAC-Allow that does carry public= is still the server's word", async () => {
    const pod = docPod();
    const h = rec("owner-head-granted-doc", "HEAD", DOC).response;
    const wacAllow = edited(h.headers["wac-allow"], 'user="read control write"', 'user="read control write",public="read"');
    pod.put("HEAD", DOC, { status: 200, headers: { ...h.headers, "wac-allow": wacAllow } });
    const r = await getAccess(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(r).toMatchObject({ ok: true, value: { read: true, verifiedBy: "server" } });
  });

  it("getAccess on ACP reports inherited public read, not read:false", async () => {
    const pod = docPod({ granted: true });
    const r = await getAccess(DOC, { fetch: pod.fetch, webId: OWNER });

    expect(r).toMatchObject({ ok: true, value: { url: DOC, read: true, write: false, append: false } });
    expect(pod.calls).toContainEqual({ method: "GET", url: `${AUTHZ}ACR-ID-4` }); // walked on the rules fallback
  });
});

describe("setInheritedPublicRead on WAC", () => {
  const WDOC = `${WAC_URL}entry.ttl`;
  const wacDocPod = () => {
    const acl = `${WDOC}.acl`;
    const turtle = { "content-type": "text/turtle" };
    return new FakePod()
      .put("HEAD", WDOC, { status: 200, headers: { ...turtle, link: `<${acl}>; rel="acl"` } })
      .put("HEAD", acl, { status: 200, headers: turtle })
      .put("GET", acl, {
        status: 200,
        headers: { ...turtle, etag: '"acl-1"' },
        body: `@prefix acl: <http://www.w3.org/ns/auth/acl#>.
<${acl}#owner> a acl:Authorization; acl:agent <${WEBID}>; acl:accessTo <${WDOC}>; acl:mode acl:Read, acl:Write, acl:Control.`,
      });
  };

  it("writes nothing, reads no ACL beyond detection, and returns governedBy 'container'", async () => {
    const twin = wacDocPod();
    expect(await detectMechanism(WDOC, twin.fetch)).toEqual({ ok: true, value: "wac" });
    expect(twin.calls.length).toBeGreaterThan(0);

    const pod = wacDocPod();
    const r = await setInheritedPublicRead(WDOC, true, { fetch: pod.fetch, webId: WEBID });

    expect(r).toEqual({ ok: true, value: { url: WDOC, governedBy: "container" } });
    expect(pod.calls).toEqual(twin.calls); // exactly what detection does, nothing more
    expect(pod.calls.filter((c) => c.method !== "GET" && c.method !== "HEAD")).toEqual([]);
  });
});

describe("a private WAC document on CSS keeps the server's evidence", () => {
  const CSS_DOC = `${WAC_URL}private.ttl`;
  const ACL = `${CSS_DOC}.acl`;
  const TURTLE = { "content-type": "text/turtle" };
  // What CSS 7.2.0 really sends for an owner with no public modes: no `public=` at all.
  const CSS_HEADER = 'user="read write append control"';

  /** A WAC doc nobody but the owner can read; a PUT of its ACL becomes what the next GET returns. */
  function privateCssDoc(): FakePod {
    const pod = new FakePod()
      .put("HEAD", CSS_DOC, {
        status: 200,
        headers: { ...TURTLE, link: `<${ACL}>; rel="acl"`, "wac-allow": CSS_HEADER, etag: '"d1"' },
      })
      .put("HEAD", ACL, { status: 200, headers: { ...TURTLE, etag: '"a1"' } })
      .put("GET", ACL, {
        status: 200,
        headers: { ...TURTLE, etag: '"a1"' },
        body: `@prefix acl: <http://www.w3.org/ns/auth/acl#>.
<${ACL}#owner> a acl:Authorization; acl:agent <${WEBID}>; acl:accessTo <${CSS_DOC}>; acl:mode acl:Read, acl:Write, acl:Append, acl:Control.`,
      });
    return pod;
  }
  /** solid-client updates a fetched ACL with PATCH; on an already-private doc the stored rules do not change. */
  const patch = (pod: FakePod) => pod.put("PATCH", ACL, { status: 205 });

  it("getAccess answers read:false from the server, not from the rules", async () => {
    const r = await getAccess(CSS_DOC, { fetch: privateCssDoc().fetch, webId: WEBID });
    expect(r).toEqual({
      ok: true,
      value: { url: CSS_DOC, read: false, append: false, write: false, verifiedBy: "server" },
    });
  });

  it("makePrivate answers read:false verified by the server, and writes only the ACL, by PATCH", async () => {
    const pod = patch(privateCssDoc());
    const r = await makePrivate(CSS_DOC, { fetch: pod.fetch, webId: WEBID });

    expect(r).toMatchObject({ ok: true, value: { url: CSS_DOC, read: false, verifiedBy: "server" } });
    const writes = pod.sent.filter((c) => c.method !== "GET" && c.method !== "HEAD");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method: "PATCH", url: ACL, status: 205 }); // it succeeded, not swallowed
  });
});
