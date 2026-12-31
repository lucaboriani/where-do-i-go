import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { readEntry } from "@/lib/pod/read";
import { server, servePod } from "@/test/msw";
import type { Entry } from "@/lib/pod/schema";

/** saveEntry against a Pod that, like Inrupt ESS, sends no ETag on PUT but does on HEAD.
 *  The report's etag is what the studio conditions the NEXT save on. */

vi.mock("next/cache", () => ({ cacheTag: () => {}, cacheLife: () => {}, revalidateTag: () => {} }));

vi.mock("@/lib/pod/access", () => {
  const doc = (url: string, read: boolean) => ({
    ok: true as const,
    value: {
      url, read, append: false, write: false, verifiedBy: "rules" as const,
      inherits: false, inheritsVerifiedBy: "notApplicable" as const,
    },
  });
  return {
    makePublic: async (url: string) => doc(url, true),
    makePrivate: async (url: string) => doc(url, false),
    setInheritedPublicRead: async (url: string) => ({
      ok: true as const,
      value: { url, governedBy: "container" as const },
    }),
  };
});

const blocks = [...readFileSync("docs/data-model.md", "utf8").matchAll(/```turtle\n([\s\S]*?)```/g)].map(
  (m) => m[1],
);
const ENTRY_TTL = blocks[2];
const INDEX_TTL = blocks[3];

const POD = "https://me.solidcommunity.net";
const TRIP_SLUG = "2026-japan";
const INDEX_URL = `${POD}/travel/trips/${TRIP_SLUG}/entries.ttl`;
const ENTRY_URL = `${POD}/travel/trips/${TRIP_SLUG}/entries/2026-03-29-arrival.ttl`;

async function specEntry(): Promise<Entry> {
  servePod({ [ENTRY_URL]: ENTRY_TTL });
  const r = await readEntry(ENTRY_URL);
  if (!r.ok) throw new Error(`the §7.3 fixture no longer reads: ${r.error.kind}`);
  return r.value;
}

/** Every PUT answers with no ETag; every HEAD answers with one. Both recorded. */
function essLikePod() {
  const seen: { method: string; url: string }[] = [];
  const note = (r: Request) => seen.push({ method: r.method, url: r.url });
  const put = ({ request }: { request: Request }) => {
    note(request);
    return new HttpResponse(null, { status: 205 });
  };
  const head = (etag: string) => ({ request }: { request: Request }) => {
    note(request);
    return new HttpResponse(null, { status: 200, headers: { etag } });
  };
  server.use(
    http.put(ENTRY_URL, put),
    http.put(INDEX_URL, put),
    http.head(ENTRY_URL, head('"entry-v2"')),
    http.head(INDEX_URL, head('"idx-2"')),
    http.get(INDEX_URL, () =>
      HttpResponse.text(INDEX_TTL, { headers: { "content-type": "text/turtle", etag: '"idx-1"' } }),
    ),
  );
  return seen;
}

describe("saveEntry — the next save's precondition survives a PUT with no ETag", () => {
  it("reports the entry's ETag from a HEAD after the PUT, and HEADs only the entry", async () => {
    const entry = await specEntry();
    const seen = essLikePod();
    const { saveEntry } = await import("@/lib/pod/save-entry");

    const report = await saveEntry({
      fetch: globalThis.fetch,
      entry,
      precondition: { etag: '"entry-v1"' },
      indexUrl: INDEX_URL,
      tripIri: `${POD}/travel/trips/${TRIP_SLUG}/trip.ttl#it`,
      tripSlug: TRIP_SLUG,
      tripStatus: "published",
      revalidate: vi.fn(),
    });

    expect(report.failed).toBeUndefined();
    expect(report.completed).toEqual(["entry", "access", "index", "revalidate"]);
    expect(report.etag).toBe('"entry-v2"');
    expect(seen.filter((s) => s.method === "HEAD").map((s) => s.url), "the index PUT stays plain").toEqual([
      ENTRY_URL,
    ]);
  });
});
