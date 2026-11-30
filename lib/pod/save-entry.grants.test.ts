import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { readEntry } from "@/lib/pod/read";
import { server, servePod } from "@/test/msw";
import type { Entry, Status } from "@/lib/pod/schema";
import type { SaveEntryOptions } from "@/lib/pod/save-entry";

/**
 * saveEntry grants entries.ttl its own public read where WAC would inherit it
 * (ACP task 6). access.ts is mocked wholesale, so every assertion names the
 * exact URL, `read` value and webId rather than "a call happened".
 */

vi.mock("next/cache", () => ({ cacheTag: () => {}, cacheLife: () => {}, revalidateTag: () => {} }));

const { grants, outcome } = vi.hoisted(() => ({
  grants: [] as { url: string; read: boolean; webId?: string }[],
  outcome: { failGrant: false },
}));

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
    setInheritedPublicRead: async (url: string, read: boolean, o: { webId?: string }) => {
      grants.push({ url, read, webId: o?.webId });
      if (outcome.failGrant) {
        return { ok: false as const, error: { kind: "http" as const, url, status: 500 } };
      }
      return { ok: true as const, value: { url, governedBy: "container" as const } };
    },
  };
});

afterEach(() => {
  grants.length = 0;
  outcome.failGrant = false;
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
const WEBID = `${POD}/profile/card#me`;

async function specEntry(status: Status): Promise<Entry> {
  servePod({ [ENTRY_URL]: ENTRY_TTL });
  const r = await readEntry(ENTRY_URL);
  if (!r.ok) throw new Error(`the §7.3 fixture no longer reads: ${r.error.kind}`);
  return { ...r.value, status };
}

/** entries.ttl either absent (404, so saveEntry must create it) or present. */
function fakePod(indexExists: boolean) {
  const puts: { url: string; ifMatch: string | null; ifNoneMatch: string | null }[] = [];
  const onPut = async ({ request }: { request: Request }) => {
    puts.push({
      url: request.url,
      ifMatch: request.headers.get("if-match"),
      ifNoneMatch: request.headers.get("if-none-match"),
    });
    return new HttpResponse(null, { status: 205, headers: { etag: '"new"' } });
  };
  server.use(
    http.put(ENTRY_URL, onPut),
    http.put(INDEX_URL, onPut),
    http.get(INDEX_URL, () =>
      indexExists
        ? HttpResponse.text(INDEX_TTL, { headers: { "content-type": "text/turtle", etag: '"idx-1"' } })
        : new HttpResponse(null, { status: 404 }),
    ),
  );
  return puts;
}

async function save(over: Partial<SaveEntryOptions> & { entry: Entry }) {
  const { saveEntry } = await import("@/lib/pod/save-entry");
  const revalidate = vi.fn();
  const report = await saveEntry({
    fetch: globalThis.fetch,
    precondition: { create: true },
    indexUrl: INDEX_URL,
    tripIri: `${POD}/travel/trips/${TRIP_SLUG}/trip.ttl#it`,
    tripSlug: TRIP_SLUG,
    revalidate,
    webId: WEBID,
    ...over,
  });
  return { report, revalidate };
}

describe("saveEntry — entries.ttl's own public read, granted when it creates the index", () => {
  it.each([
    ["published", true],
    ["draft", false],
  ] as const)("a trip that is %s grants entries.ttl read:%s", async (tripStatus, read) => {
    const puts = fakePod(false);
    const entry = await specEntry(tripStatus);

    const { report } = await save({ entry, tripStatus });

    expect(report.failed).toBeUndefined();
    expect(puts.some((p) => p.url === INDEX_URL && p.ifNoneMatch === "*")).toBe(true);
    expect(grants).toEqual([{ url: INDEX_URL, read, webId: WEBID }]);
  });

  it("makes no grant when it updates an existing entries.ttl under If-Match", async () => {
    const puts = fakePod(true);
    const entry = await specEntry("published");

    const { report } = await save({ entry, tripStatus: "published", precondition: { etag: '"e1"' } });

    expect(report.failed).toBeUndefined();
    expect(puts.some((p) => p.url === INDEX_URL && p.ifMatch === '"idx-1"')).toBe(true);
    expect(grants).toEqual([]);
  });

  it('errors at "index" with a shape error, and never creates entries.ttl, without tripStatus', async () => {
    const puts = fakePod(false);
    const entry = await specEntry("published");

    const { report, revalidate } = await save({ entry });

    expect(report.failed?.step).toBe("index");
    expect(report.failed?.error.kind).toBe("shape");
    expect(report.completed).not.toContain("index");
    expect(puts.filter((p) => p.url === INDEX_URL)).toEqual([]);
    expect(grants).toEqual([]);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('a failed grant stops at "index": not completed, revalidate not called', async () => {
    fakePod(false);
    outcome.failGrant = true;
    const entry = await specEntry("published");

    const { report, revalidate } = await save({ entry, tripStatus: "published" });

    expect(report.failed?.step).toBe("index");
    expect(report.failed?.error).toMatchObject({ kind: "http", url: INDEX_URL, status: 500 });
    expect(report.completed).not.toContain("index");
    expect(revalidate).not.toHaveBeenCalled();
  });
});
