import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { E2E } from "./environment";
import { attach, collectUploads, containerOf, expectOwnerStudio } from "./media-pipeline-helpers";
import { signInAsOwner } from "./sign-in";

/**
 * Remove and reorder an entry's photos against the real Pod: the order a
 * save writes is the order a reload reads, and a removed photo's files are
 * really gone. Real uploads (no `collectUploads`), so the 404 is the Pod's.
 */

const field = (page: Page, label: string) => page.getByLabel(label).and(page.locator(":visible"));
const rowFor = (page: Page, name: string) =>
  page.locator("li").filter({ has: page.getByRole("link", { name, exact: true }) });
const thumbs = (page: Page) =>
  page.locator("main li img").evaluateAll((els) => els.map((el) => (el as HTMLImageElement).src));
const saved = (page: Page) => page.getByRole("status").filter({ hasText: /^Saved as a draft\./ });

/** A decodable JPEG whose bytes are unique to `seed`: media paths are
 *  content-addressed, so reused bytes would collide with an earlier run. */
async function makeJpeg(page: Page, seed: string): Promise<Uint8Array> {
  const numbers = await page.evaluate(async (text) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#1b3a5c";
    context.fillRect(0, 0, 640, 480);
    context.fillStyle = "#e8b04b";
    context.font = "48px sans-serif";
    context.fillText(text, 20, 240);
    const blob: Blob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.9),
    );
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, seed);
  return new Uint8Array(numbers);
}

test.describe("editing an entry's photos", () => {
  test.describe.configure({ timeout: 240_000 });

  test("reorder persists; a removed photo's files are deleted; Trips goes home", async ({
    page,
    request,
  }) => {
    const runId = Date.now();
    const tripSlug = `e2e-photo-edit-${runId}`;
    const tripName = `E2E Photo Order Trip ${runId}`;
    const headline = `E2E Photo Order Entry ${runId}`;
    const [first, second] = [`first-${runId}.jpg`, `second-${runId}.jpg`];

    const puts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().includes("/travel/media/")) puts.push(r.url());
    });
    const webIn = (thumb: string) => {
      const found = puts.filter((u) => containerOf(u) === containerOf(thumb) && /\/web\.\w+$/.test(u));
      expect(found, `one web derivative uploaded beside ${thumb}`).toHaveLength(1);
      return found[0]!;
    };

    await signInAsOwner(page);

    /* ── a draft trip, and an entry in it with two photos ──────────────── */
    await page.getByRole("link", { name: "New trip" }).click();
    await field(page, "Name").fill(tripName);
    await field(page, "Slug").fill(tripSlug);
    await page.getByRole("button", { name: "Save trip" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved. The trip is on your Pod.");

    await page.goto("/studio");
    await page.getByRole("link", { name: tripName, exact: true }).click();
    await page.getByRole("link", { name: "New entry" }).click();
    await expect(page.getByRole("heading", { name: "New entry" })).toBeVisible();
    await field(page, "Trip").selectOption({ label: `${tripName} (draft)` });
    await field(page, "Slug").fill("photos");
    await field(page, "Headline").fill(headline);
    await attach(page, first, await makeJpeg(page, `A ${runId}`), { timeout: 150_000 });
    await attach(page, second, await makeJpeg(page, `B ${runId}`));
    const a = await page.getByRole("img", { name: first }).getAttribute("src");
    const b = await page.getByRole("img", { name: second }).getAttribute("src");
    expect(a).not.toBe(b);
    await page.getByRole("button", { name: "Save entry" }).click();
    await expect(saved(page)).toBeVisible();

    // CSS returns no ETag on a create, so the editor refuses a second save
    // until the entry is re-read: every save below is followed by a reopen.
    const reopen = async () => {
      await page.goto("/studio");
      await page.getByRole("link", { name: tripName, exact: true }).click();
      await page.getByRole("link", { name: headline, exact: true }).click();
      await expect(page.getByRole("heading", { name: "Edit entry" })).toBeVisible();
    };
    await reopen();
    await expect(page.locator("main li img")).toHaveCount(2);
    expect(await thumbs(page), "the picked order came back from the Pod").toEqual([a, b]);

    /* ── move the first right, save, reload: the order persisted ───────── */
    // Restored rows are named by position, not by the picked file.
    await page.getByRole("button", { name: "Move photo Photo 1 right" }).click();
    expect(await thumbs(page)).toEqual([b, a]);
    await page.getByRole("button", { name: "Save entry" }).click();
    await expect(saved(page)).toBeVisible();

    await reopen();
    await expect(page.locator("main li img")).toHaveCount(2);
    expect(await thumbs(page), "the swapped order came back from the Pod").toEqual([b, a]);

    /* ── remove the first (B), save, reload: one photo, B's files gone ─── */
    await page.getByRole("button", { name: "Remove photo Photo 1" }).click();
    expect(await thumbs(page)).toEqual([a]);
    await page.getByRole("button", { name: "Save entry" }).click();
    // The plain saved text, not PRUNE_NOTE: the prune itself succeeded.
    await expect(saved(page)).toBeVisible();

    await reopen();
    await expect(page.locator("main li img")).toHaveCount(1);
    expect(await thumbs(page)).toEqual([a]);

    // travel/.acl grants public Read inheriting to media, so the kept 200
    // proves this reader may see; the 404 is then absence, not denial.
    const kept = await request.get(webIn(a!));
    expect(kept.status()).toBe(200);
    expect(kept.headers()["content-type"]).toMatch(/^image\//);
    expect((await kept.body()).length).toBeGreaterThan(0);
    const removed = await request.get(webIn(b!));
    expect(removed.status(), "the removed photo's web derivative was pruned").toBe(404);

    /* ── the header's Trips link goes home; then clean up ──────────────── */
    await page.getByRole("banner").getByRole("link", { name: "Trips", exact: true }).click();
    await expect(page).toHaveURL(`${E2E.siteUrl}/studio`);
    const row = rowFor(page, tripName);
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row).toHaveCount(0);
  });
});

test.describe("the photo rows at 390px on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test.describe.configure({ timeout: 240_000 });

  test("two photos: no horizontal overflow, every photo button 44px tall", async ({ page }) => {
    const uploads = await collectUploads(page);
    await signInAsOwner(page);
    await expectOwnerStudio(page);
    await attach(page, "left.jpg", await makeJpeg(page, `L ${Date.now()}`), { timeout: 150_000 });
    await attach(page, "right.jpg", await makeJpeg(page, `R ${Date.now()}`));
    expect(uploads.length, "both photos really went through the pipeline").toBeGreaterThan(0);

    const buttons = page.getByRole("button", { name: /^(Remove|Move) photo / });
    await expect(buttons).toHaveCount(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const box of await buttons.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect),
    )) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(390);
    }
  });
});
