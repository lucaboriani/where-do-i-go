/** `Section.photos`' cap, named once so the studio's cap is the same number. */
import { describe, expect, it } from "vitest";
import { Section, SECTION_PHOTO_MAX } from "./schema";

const photos = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ contentUrl: `https://pod.example/m/${i}/web.webp` }));

describe("Section.photos — the per-section cap", () => {
  it("is 10", () => {
    expect(SECTION_PHOTO_MAX).toBe(10);
  });

  it("accepts exactly 10 photos", () => {
    const r = Section.safeParse({ sortOrder: 1, photos: photos(10) });
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    expect(r.data?.photos).toHaveLength(10);
  });

  it("rejects 11, with the issue on `photos`", () => {
    const r = Section.safeParse({ sortOrder: 1, photos: photos(11) });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toEqual(["photos"]);
  });
});
