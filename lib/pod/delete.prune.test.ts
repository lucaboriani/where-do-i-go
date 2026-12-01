import { describe, expect, it } from "vitest";
import type { PodError } from "@/lib/pod/result";
import { A, B, ENTRY_URL, MEDIA, NARA_URL, POD, entryTtl, fakePod, world } from "@/test/support/delete-pod";

/** pruneUnusedMedia at the HTTP boundary, over the shared fake Pod of delete.test.ts. */

type Prune =
  | { ok: true; deleted: string[]; kept: boolean }
  | { ok: false; error: PodError };
type Mod = { pruneUnusedMedia: (fetch: typeof globalThis.fetch, podRoot: string, urls: readonly string[]) => Promise<Prune> };
const load = async () => (await import("@/lib/pod/delete")) as unknown as Mod;
const podFetch: typeof globalThis.fetch = (...args) => globalThis.fetch(...args);

const filesOf = (hash: string) => [`${MEDIA}${hash}/web.webp`, `${MEDIA}${hash}/thumb.webp`];
async function prune(urls: readonly string[]) {
  const { pruneUnusedMedia } = await load();
  return pruneUnusedMedia(podFetch, POD, urls);
}

/** The entry as just saved: photo A removed, B still there (the RF2 shape). */
const savedWithoutA = () => world({ [ENTRY_URL]: entryTtl("2026-03-29-arrival", [B]) });

describe("pruneUnusedMedia", () => {
  it("deletes an unused container: files by HEAD + If-Match, then the container", async () => {
    const pod = fakePod(savedWithoutA());
    const etags = filesOf(A).map((f) => pod.etagOf(f));

    const result = await prune(filesOf(A));

    expect(result).toEqual({ ok: true, deleted: [`${MEDIA}${A}/`], kept: false });
    for (const [i, file] of filesOf(A).entries()) {
      const del = pod.log.findIndex((r) => r.method === "DELETE" && r.url === file);
      expect(del, file).toBeGreaterThan(-1);
      expect(pod.log.findIndex((r) => r.method === "HEAD" && r.url === file)).toBeLessThan(del);
      expect(pod.log[del].headers["if-match"]).toBe(etags[i]);
    }
    const container = pod.log.findIndex((r) => r.method === "DELETE" && r.url === `${MEDIA}${A}/`);
    expect(container).toBeGreaterThan(pod.log.findIndex((r) => r.method === "DELETE" && r.url === filesOf(A)[1]));
    expect(pod.has(`${MEDIA}${A}/`)).toBe(false);
  });

  it("keeps a container the just-saved entry still references (RF2) and prunes the rest", async () => {
    const pod = fakePod(savedWithoutA());

    const result = await prune([...filesOf(A), ...filesOf(B)]);

    expect(result).toEqual({ ok: true, deleted: [`${MEDIA}${A}/`], kept: false });
    expect(pod.has(filesOf(B)[0])).toBe(true);
    expect(pod.mediaDeletes().filter((d) => d.url.includes(B))).toEqual([]);
  });

  it("keeps media another entry or a trip cover references", async () => {
    const pod = fakePod(savedWithoutA());

    // d00d0001 is nara's photo; c0ffee00 is the trip cover.
    const result = await prune([...filesOf("d00d0001"), ...filesOf("c0ffee00")]);

    expect(result).toEqual({ ok: true, deleted: [], kept: false });
    expect(pod.mediaDeletes()).toEqual([]);
    expect(pod.has(filesOf("d00d0001")[0])).toBe(true);
    expect(pod.has(filesOf("c0ffee00")[0])).toBe(true);
  });

  it("deletes nothing and reports kept when the scan is incomplete", async () => {
    const pod = fakePod(savedWithoutA(), { fail: { [`GET ${NARA_URL}`]: 500 } });

    const result = await prune(filesOf(A));

    expect(result).toEqual({ ok: true, deleted: [], kept: true });
    expect(pod.mediaDeletes()).toEqual([]);
    expect(pod.has(filesOf(A)[0])).toBe(true);
  });

  it("ignores foreign and malformed URLs without touching the Pod", async () => {
    const pod = fakePod(savedWithoutA());

    const result = await prune([
      "https://evil.example/travel/media/6f2a1c8e/web.webp",
      `${MEDIA}../trips/2026-japan/trip.ttl`,
      "not a url",
    ]);

    expect(result).toEqual({ ok: true, deleted: [], kept: false });
    expect(pod.mutations()).toEqual([]);
    expect(pod.has(`${MEDIA}${A}/web.webp`)).toBe(true);
  });

  it("returns a structured error, not a throw, when a file DELETE is refused (412)", async () => {
    const file = filesOf(A)[0];
    const pod = fakePod(savedWithoutA(), { fail: { [`DELETE ${file}`]: 412 } });

    const result = await prune(filesOf(A));

    expect(result).toMatchObject({ ok: false, error: { kind: "http", status: 412 } });
    expect(pod.has(`${MEDIA}${A}/`)).toBe(true);
  });
});
