import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { E2E } from "./environment";
import { signInAsOwner } from "./sign-in";

/**
 * Delete from a trip row, the confirm dialog's real layout, and the pinned
 * header. Layout (centring, ::backdrop, sticky, overflow) has no jsdom
 * equivalent — every box there is 0x0 — which is why this is e2e.
 */

const rowFor = (page: Page, name: string) =>
  page.locator("li").filter({ has: page.getByRole("link", { name, exact: true }) });

/** As studio-authoring.spec.ts: the router cache keeps hidden forms mounted. */
const field = (page: Page, label: string) => page.getByLabel(label).and(page.locator(":visible"));

/** Alpha of a computed CSS colour: rgb()/rgba(), or any `… / a)` form
 *  (oklab, color(srgb …)) that Tailwind v4's colour-mix resolves to. */
function alphaOf(color: string): number {
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(color);
  if (rgba) return Number(rgba[1]);
  if (/^(rgb|oklab|oklch|color)\(/.test(color)) return 1;
  throw new Error(`unparsed colour: ${color}`);
}

test.describe("deleting a trip from the studio", () => {
  test.describe.configure({ timeout: 120_000 });

  test("the header stays pinned when the page scrolls", async ({ page }) => {
    await signInAsOwner(page);
    await expect(page.getByRole("link", { name: "New trip" })).toBeVisible();
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "3000px";
      document.querySelector("main")!.append(spacer);
      window.scrollTo(0, 1000);
    });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const top = await page.getByRole("banner").evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBe(0);
  });

  test("studio links gain an underline on hover", async ({ page }) => {
    await signInAsOwner(page);
    const newTrip = page.getByRole("link", { name: "New trip" });
    const tripLink = page.locator("li a[href]").first();
    await expect(newTrip).toBeVisible();
    const decoration = (el: typeof newTrip) =>
      el.evaluate((node) => getComputedStyle(node).textDecorationLine);
    for (const link of [newTrip, tripLink]) {
      expect(await decoration(link)).not.toContain("underline");
      await link.hover();
      expect(await decoration(link)).toContain("underline");
      await page.mouse.move(0, 0);
    }
  });

  test("Esc keeps the trip; Delete removes it from the Pod and the list", async ({
    page,
    request,
  }) => {
    const runId = Date.now();
    const tripSlug = `e2e-delete-${runId}`;
    const tripName = `E2E Delete Trip ${runId}`;
    const tripResourceUrl = `${E2E.podRoot}travel/trips/${tripSlug}/trip.ttl`;

    await signInAsOwner(page);

    /* ── a trip with one entry ─────────────────────────────────────────── */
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
    await field(page, "Slug").fill("only-entry");
    await field(page, "Headline").fill(`E2E Delete Entry ${runId}`);
    await field(page, "Story").fill("Written by the studio-delete flow.");
    await page.getByRole("button", { name: "Save entry" }).click();
    await expect(page.getByRole("status")).toHaveText(/^Saved as a draft\./);

    // A draft is private, so anonymously it is 401/403 — not yet 404.
    expect([401, 403]).toContain((await request.get(tripResourceUrl)).status());

    /* ── the dialog: centred, translucent backdrop, Cancel focused ──────── */
    await page.goto("/studio");
    const row = rowFor(page, tripName);
    await expect(row.getByText("1 entry")).toBeVisible();
    await row.getByRole("button", { name: "Delete", exact: true }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`Delete "${tripName}", its 1 entry and their photos?`);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

    const layout = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        dx: box.left + box.width / 2 - window.innerWidth / 2,
        dy: box.top + box.height / 2 - window.innerHeight / 2,
        backdrop: getComputedStyle(el, "::backdrop").backgroundColor,
      };
    });
    expect(Math.abs(layout.dx), "horizontal centre offset").toBeLessThanOrEqual(2);
    expect(Math.abs(layout.dy), "vertical centre offset").toBeLessThanOrEqual(2);
    // Above 0.5, not just above 0: Chromium's UA ::backdrop is already
    // rgba(0, 0, 0, 0.1), so (0, 1) alone passes with the class deleted.
    const alpha = alphaOf(layout.backdrop);
    expect(alpha, `::backdrop ${layout.backdrop}`).toBeGreaterThan(0.5);
    expect(alpha, `::backdrop ${layout.backdrop}`).toBeLessThan(1);

    /* ── Esc cancels ───────────────────────────────────────────────────── */
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(1);

    /* ── Delete for real ──────────────────────────────────────────────── */
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row).toHaveCount(0);
    // Scoped to main: Next's route announcer is itself role="alert".
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);

    const gone = await request.get(tripResourceUrl);
    expect(gone.status()).toBe(404);

    await page.reload();
    // The list really rendered: the seeded trip is there, ours is not.
    await expect(page.getByRole("link", { name: "Japan, spring", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: tripName, exact: true })).toHaveCount(0);
  });
});

test.describe("the header at 360px on a touch screen", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  test.describe.configure({ timeout: 120_000 });

  test("a 120-character WebID does not widen the page; Sign out is 44px", async ({ page }) => {
    await signInAsOwner(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);

    const line = page.getByRole("banner").getByText(/^Signed in as /);
    const webId = `https://${"a".repeat(120 - "https://".length - "/card#me".length)}/card#me`;
    expect(webId).toHaveLength(120);
    await line.evaluate((el, id) => (el.textContent = `Signed in as ${id}.`), webId);
    await expect(line).toHaveText(`Signed in as ${webId}.`);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const signOut = page.getByRole("button", { name: "Sign out" });
    expect((await signOut.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Height alone passes vacuously: a wrapped label is taller, so also cap it.
    expect((await signOut.boundingBox())!.height).toBeLessThanOrEqual(44);
    expect(await signOut.evaluate((el) => getComputedStyle(el).minHeight)).toBe("44px");
  });
});

/** Publish/Take offline and Delete share one line on trip and entry rows. */
async function expectActionsOnOneLine(page: Page) {
  await signInAsOwner(page);
  const trip = rowFor(page, "Japan, spring");
  const tripButtons = trip.getByRole("button");
  await expect(trip.getByRole("button", { name: /^(Publish|Take offline)$/ })).toBeVisible();
  const tripYs = await tripButtons.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().y));
  expect(tripYs).toHaveLength(2);
  expect(tripYs[0]).toBe(tripYs[1]);

  await trip.getByRole("link", { name: "Japan, spring", exact: true }).click();
  const entry = page.locator("li").filter({ has: page.getByRole("button", { name: "Delete", exact: true }) });
  await expect(entry.first().getByRole("button", { name: /^(Publish|Take offline)$/ })).toBeVisible();
  const entryYs = await entry
    .first()
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().y));
  expect(entryYs).toHaveLength(2);
  expect(entryYs[0]).toBe(entryYs[1]);
}

test.describe("row actions share a line", () => {
  test.describe.configure({ timeout: 120_000 });

  test("at desktop width", async ({ page }) => {
    await expectActionsOnOneLine(page);
  });

  test.describe("at 360px", () => {
    test.use({ viewport: { width: 360, height: 740 } });
    test("on a phone", async ({ page }) => {
      await expectActionsOnOneLine(page);
    });
  });
});
