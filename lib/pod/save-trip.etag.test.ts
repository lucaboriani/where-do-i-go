import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { SCHEMA_VERSION } from "@/lib/vocab";
import { tripUrl } from "@/lib/pod/read";
import { server } from "@/test/msw";

/** saveTrip's edit path against a Pod that, like Inrupt ESS, sends no ETag on PUT
 *  but does on HEAD. The report's etag conditions the next edit. */

vi.mock("next/cache", () => ({ cacheTag: () => {}, cacheLife: () => {}, revalidateTag: () => {} }));

const POD_ROOT = "https://me.solidcommunity.net/";
const SLUG = "2026-japan";
const TRIP_URL = tripUrl(POD_ROOT, SLUG);

describe("saveTrip — the next edit's precondition survives a PUT with no ETag", () => {
  it("reports the trip's ETag from a HEAD after the If-Match PUT", async () => {
    const seen: { method: string; ifMatch: string | null }[] = [];
    server.use(
      http.put(TRIP_URL, ({ request }) => {
        seen.push({ method: "PUT", ifMatch: request.headers.get("if-match") });
        return new HttpResponse(null, { status: 205 });
      }),
      http.head(TRIP_URL, () => {
        seen.push({ method: "HEAD", ifMatch: null });
        return new HttpResponse(null, { status: 200, headers: { etag: '"trip-v2"' } });
      }),
    );
    const { saveTrip } = await import("@/lib/pod/save-trip");

    const report = await saveTrip({
      fetch: globalThis.fetch,
      podRoot: POD_ROOT,
      etag: '"trip-v1"',
      storedStatus: "draft",
      trip: {
        iri: `${TRIP_URL}#it`,
        slug: SLUG,
        status: "draft",
        schemaVersion: SCHEMA_VERSION,
        name: { value: "Japan, spring", language: "en" },
        tags: [],
      },
    });

    expect(report.failed).toBeUndefined();
    expect(report.completed).toEqual(["trip"]);
    expect(report.etag).toBe('"trip-v2"');
    expect(seen).toEqual([
      { method: "PUT", ifMatch: '"trip-v1"' },
      { method: "HEAD", ifMatch: null },
    ]);
  });
});
