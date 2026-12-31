import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw";
import * as write from "@/lib/pod/write";
import type { Precondition } from "@/lib/pod/write";

/** `putDocument`: putGuarded, plus one HEAD when the PUT succeeded with no ETag
 *  (Inrupt ESS sends none on PUT). A failed HEAD never turns the write into an error. */

const URL_ = "https://pod.test.example/travel/notes.ttl";
const BODY = "<#it> <https://zeropara.me/ns/traveldiary#schemaVersion> 1 .";

type Seen = {
  method: string;
  url: string;
  ifMatch: string | null;
  ifNoneMatch: string | null;
  accept: string | null;
  cache: RequestCache;
};

/** PUT answers `put`; HEAD answers `head` ("network" = a thrown fetch). Both recorded. */
function serve(put: { status: number; etag?: string }, head: { status: number; etag?: string } | "network") {
  const seen: Seen[] = [];
  const note = (r: Request) =>
    seen.push({
      method: r.method,
      url: r.url,
      ifMatch: r.headers.get("if-match"),
      ifNoneMatch: r.headers.get("if-none-match"),
      accept: r.headers.get("accept"),
      cache: r.cache,
    });
  server.use(
    http.put(URL_, ({ request }) => {
      note(request);
      return new HttpResponse(null, { status: put.status, headers: put.etag ? { etag: put.etag } : {} });
    }),
    http.head(URL_, ({ request }) => {
      note(request);
      if (head === "network") return HttpResponse.error();
      return new HttpResponse(null, { status: head.status, headers: head.etag ? { etag: head.etag } : {} });
    }),
  );
  return seen;
}

const run = (precondition: Precondition = { create: true }) => {
  // Looked up at call time so a missing export fails as "not a function", per test.
  const putDocument = (write as Record<string, unknown>).putDocument as typeof write.putGuarded;
  return putDocument(globalThis.fetch, URL_, BODY, precondition);
};

describe("putDocument — recovers the ETag a PUT did not return", () => {
  it("PUT 201 with no ETag: sends one HEAD to the same URL and returns its ETag", async () => {
    const seen = serve({ status: 201 }, { status: 200, etag: '"from-head"' });

    const r = await run({ create: true });

    expect(r).toEqual({ ok: true, value: { etag: '"from-head"' } });
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ["PUT", URL_],
      ["HEAD", URL_],
    ]);
    expect(seen[0].ifNoneMatch, "still a guarded PUT").toBe("*");
  });

  it("the recovery HEAD asks for Turtle and bypasses the HTTP cache, so its ETag matches reads", async () => {
    const seen = serve({ status: 201 }, { status: 200, etag: '"from-head"' });

    await run();

    const head = seen.find((s) => s.method === "HEAD");
    expect(head?.accept).toBe("text/turtle");
    expect(head?.cache).toBe("no-store");
  });

  it("an update with no ETag back also HEADs, and the PUT kept its If-Match", async () => {
    const seen = serve({ status: 205 }, { status: 200, etag: '"v2"' });

    const r = await run({ etag: '"v1"' });

    expect(r).toEqual({ ok: true, value: { etag: '"v2"' } });
    expect(seen[0]).toMatchObject({ method: "PUT", ifMatch: '"v1"', ifNoneMatch: null });
    expect(seen.filter((s) => s.method === "HEAD")).toHaveLength(1);
  });

  it("PUT returns an ETag: no HEAD is sent and the PUT's ETag is returned", async () => {
    const seen = serve({ status: 201, etag: '"from-put"' }, { status: 200, etag: '"from-head"' });

    const r = await run();

    expect(r).toEqual({ ok: true, value: { etag: '"from-put"' } });
    expect(seen.map((s) => s.method)).toEqual(["PUT"]);
  });

  it.each([
    ["a network failure", "network" as const],
    ["a 500", { status: 500 }],
    ["a 404", { status: 404 }],
    ["a 200 with no ETag either", { status: 200 }],
  ])("PUT ok, HEAD is %s: still ok, etag null", async (_label, head) => {
    const seen = serve({ status: 201 }, head);

    const r = await run();

    expect(r).toEqual({ ok: true, value: { etag: null } });
    expect(seen.map((s) => s.method), "the HEAD was really attempted").toEqual(["PUT", "HEAD"]);
  });

  it("PUT fails: the structured error comes back and no HEAD is sent", async () => {
    const seen = serve({ status: 412 }, { status: 200, etag: '"from-head"' });

    const r = await run({ etag: '"stale"' });

    expect(r).toEqual({ ok: false, error: { kind: "http", url: URL_, status: 412 } });
    expect(seen.map((s) => s.method)).toEqual(["PUT"]);
  });
});
