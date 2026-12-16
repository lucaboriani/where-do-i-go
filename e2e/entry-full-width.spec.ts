/**
 * Entry pages read full width with the map minimised behind a button
 * (docs/superpowers/specs/2026-12-16-entry-full-width.md). Geometry and a real
 * canvas only; the toggle's state is unit-tested in components/public/trip-shell.
 */

import { expect, test, type Page } from "@playwright/test";

const TRIP = "/trips/2026-japan";
const NARA = "2026-03-31-nara";
const ARRIVAL = "2026-03-29-arrival";
const ENTRY = `${TRIP}/${NARA}`;
const PHONE = { width: 390, height: 800 };
const DESKTOP = { width: 1280, height: 800 };
/** Still desktop (the breakpoint is width-only, 48rem), but short enough that
 *  the seeded entry is several viewports tall whatever its exact length. */
const SHORT_DESKTOP = { width: 1280, height: 480 };
const TILE_METADATA = "https://tiles.openfreemap.org/planet";

// Same local TileJSON as trip-map.spec.ts: the attribution needs it, the
// network does not get asked.
test.beforeEach(async ({ page }) => {
  await page.route("**tiles.openfreemap.org/**", async (route) => {
    if (route.request().url() !== TILE_METADATA) return route.abort();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        tilejson: "3.0.0",
        tiles: [`${TILE_METADATA}/{z}/{x}/{y}.pbf`],
        attribution:
          '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>',
      }),
    });
  });
});

/** By CSS, not by role: a minimised (visibility:hidden) pane leaves the
 *  accessibility tree, and the identity check must still find the node it is comparing. */
const canvasOf = (page: Page) => page.locator(".trip-map-pane canvas.maplibregl-canvas");
const toggle = (page: Page) =>
  page.getByRole("button", { name: /^(show|hide) map$/i }).filter({ visible: true });
const width = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));
/** Hidden = no area or not rendered. A pane moved off-screen at full size is NOT minimised. */
const paneArea = (page: Page) =>
  page.locator(".trip-map-pane").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).visibility === "hidden" ? 0 : r.width * r.height;
  });

const markerIn = (page: Page, slug: string) => page.locator(`.trip-map-pane [data-slug="${slug}"]`);
/** The marker's centre lies inside the pane's box. */
const insidePane = (page: Page, slug: string) =>
  page.evaluate((s) => {
    const pane = document.querySelector(".trip-map-pane")?.getBoundingClientRect();
    const mark = document
      .querySelector(`.trip-map-pane [data-slug="${s}"]`)
      ?.getBoundingClientRect();
    if (pane === undefined || mark === undefined) return false;
    const [x, y] = [mark.x + mark.width / 2, mark.y + mark.height / 2];
    return x >= pane.left && x <= pane.right && y >= pane.top && y <= pane.bottom;
  }, slug);
/** Pixel distance between the Arrival and Nara marker centres. */
const separation = (page: Page) =>
  page.evaluate(
    ([a, b]) => {
      const at = (slug: string) => {
        const r = document
          .querySelector(`.trip-map-pane [data-slug="${slug}"]`)!
          .getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      };
      const [[ax, ay], [bx, by]] = [at(a), at(b)];
      return Math.hypot(ax - bx, ay - by);
    },
    [ARRIVAL, NARA],
  );
/** Scrolls the sheet's last element into view; returns toggle.top − last.bottom,
 *  or -Infinity if the end is not actually on screen (the scroll did not happen). */
const endGap = (page: Page) =>
  page.evaluate(() => {
    const last = document.querySelector(".trip-sheet main")?.lastElementChild;
    const button = document.querySelector(".trip-map-toggle");
    if (!last || !button) return Number.NEGATIVE_INFINITY;
    last.scrollIntoView({ block: "end" });
    const end = last.getBoundingClientRect().bottom;
    if (end > innerHeight + 1) return Number.NEGATIVE_INFINITY;
    return button.getBoundingClientRect().top - end;
  });

/** Scrolls the window to fraction `f` of its range; returns the range and the scrollY reached. */
const scrollToFraction = (page: Page, f: number) =>
  page.evaluate((frac) => {
    const range = document.documentElement.scrollHeight - innerHeight;
    scrollTo(0, Math.round(range * frac));
    return { range, y: scrollY };
  }, f);
/** What the shown map pane covers: main's content box (inside its padding) and
 *  every main descendant with area, plus the toggle. Returns the labels hit. */
const paneOverlaps = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector(".trip-map-pane")!.getBoundingClientRect();
    const main = document.querySelector(".trip-sheet main")!;
    const hits = (r: DOMRect) =>
      r.width > 0 &&
      r.height > 0 &&
      r.left < pane.right &&
      r.right > pane.left &&
      r.top < pane.bottom &&
      r.bottom > pane.top;
    const cs = getComputedStyle(main);
    const m = main.getBoundingClientRect();
    const content = new DOMRect(
      m.left + parseFloat(cs.paddingLeft),
      m.top + parseFloat(cs.paddingTop),
      m.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      m.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
    );
    const out: string[] = [];
    if (hits(content)) out.push("main content box");
    for (const el of main.querySelectorAll("*"))
      if (hits(el.getBoundingClientRect())) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
    return { checked: main.querySelectorAll("*").length, hits: out };
  });
/** The toggle's box against every main descendant with area. */
const toggleOverlaps = (page: Page) =>
  page.evaluate(() => {
    const t = document.querySelector(".trip-map-toggle")!.getBoundingClientRect();
    return [...document.querySelectorAll(".trip-sheet main *")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.left < t.right &&
          r.right > t.left &&
          r.top < t.bottom &&
          r.bottom > t.top
        );
      })
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
  });
/** The pane's box lies wholly inside the viewport. */
const paneInViewport = (page: Page) =>
  page.evaluate(() => {
    const r = document.querySelector(".trip-map-pane")!.getBoundingClientRect();
    return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
  });

/** Tabs through the whole page; fails if focus ever lands inside the map pane. */
async function expectTabNeverEntersPane(page: Page) {
  await page.locator("body").focus();
  const visited: string[] = [];
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return null;
      const label = `${el.tagName.toLowerCase()}.${el.className}`;
      return { label, inPane: el.closest(".trip-map-pane") !== null };
    });
    if (at === null) continue;
    if (at.inPane) visited.push(at.label);
  }
  expect(visited).toEqual([]);
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("an entry route is full width, with the map minimised behind 'Show map'", async ({
    page,
  }) => {
    await page.goto(ENTRY);
    const button = toggle(page);
    await expect(button).toHaveAccessibleName("Show map");
    await expect(button).toHaveAttribute("aria-expanded", "false");

    // The pane is still in the DOM (never unmounted) but takes no room.
    await expect(page.locator(".trip-map-pane")).toHaveCount(1);
    await expect.poll(() => paneArea(page)).toBe(0);
    // Full width: the sheet spans the shell, not a 34rem column beside the map.
    const shell = await width(page, ".trip-shell");
    expect(shell).toBeGreaterThan(DESKTOP.width - 40);
    expect(await width(page, ".trip-sheet")).toBe(shell);
  });

  test("the button shows a sized mini-map with its attribution, and minimises it again", async ({
    page,
  }) => {
    await page.goto(ENTRY);
    await toggle(page).click();
    await expect(toggle(page)).toHaveAccessibleName("Hide map");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");

    const region = page.getByRole("region", { name: "Trip map" });
    await expect(canvasOf(page)).toBeVisible();
    // A mini-map: smaller than half the viewport, and not zero.
    const box = await region.boundingBox();
    if (box === null) throw new Error("the shown map has no box");
    expect(box.width).toBeGreaterThan(100);
    expect(box.width).toBeLessThan(DESKTOP.width / 2);
    // The canvas may have been created at another pane size (minimised, or the
    // trip page's pane); once shown it must match its frame, however that is kept in sync.
    await expect
      .poll(async () =>
        Math.abs(
          (await width(page, ".trip-map-pane canvas.maplibregl-canvas")) - Math.round(box.width),
        ),
      )
      .toBeLessThanOrEqual(2);
    await expect(region.getByText(/OpenStreetMap/i)).toBeVisible();

    await toggle(page).click();
    await expect(toggle(page)).toHaveAccessibleName("Show map");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => paneArea(page)).toBe(0);
  });

  test("one canvas node across trip → entry → show → hide → back to trip", async ({ page }) => {
    await page.goto(TRIP);
    const canvas = canvasOf(page);
    await expect(canvas).toBeVisible();
    const first = await canvas.elementHandle();

    // A soft nav through the timeline link; a goto would reload and prove nothing.
    await page.locator(`a[href="${ENTRY}"]`).first().click();
    await expect(page).toHaveURL(ENTRY);
    await expect(toggle(page)).toHaveAccessibleName("Show map");
    await toggle(page).click();
    await expect(canvas).toBeVisible();
    await toggle(page).click();
    await expect.poll(() => paneArea(page)).toBe(0);

    await page.goBack();
    await expect(page).toHaveURL(TRIP);
    await expect(canvas).toBeVisible();
    await expect(page.locator("canvas.maplibregl-canvas")).toHaveCount(1);
    expect(await canvas.evaluate((el, was) => el === was, first)).toBe(true);
  });

  // Each slug in turn: with the camera fitted to the trip pane, Nara happens to
  // land inside the mini-map and Arrival does not (measured 2026-12-16).
  for (const slug of [ARRIVAL, NARA]) {
    test(`trip → ${slug} → "Show map": the active marker is inside the mini-map`, async ({
      page,
    }) => {
      await page.goto(TRIP);
      // The camera is fitted at the trip pane's size before the soft nav.
      await expect(markerIn(page, slug)).toBeVisible();
      await page.locator(`a[href="${TRIP}/${slug}"]`).first().click();
      await expect(page).toHaveURL(`${TRIP}/${slug}`);
      await toggle(page).click();
      await expect(toggle(page)).toHaveAccessibleName("Hide map");
      await expect.poll(() => insidePane(page, slug), { timeout: 5_000 }).toBe(true);
    });
  }

  test("direct entry load → back to the trip: the trip is fitted to the large pane", async ({
    page,
  }) => {
    // Baseline: the two markers' on-screen separation when the trip loads directly.
    await page.goto(TRIP);
    await expect(markerIn(page, ARRIVAL)).toBeVisible();
    await expect(markerIn(page, NARA)).toBeVisible();
    const fitted = await separation(page);

    // A direct load of the entry, reached so that Back stays in-document: goto
    // then goBack would be a cross-document (possibly bfcache) restore.
    await page.locator(`a[href="${TRIP}/${ARRIVAL}"]`).first().click();
    await expect(page).toHaveURL(`${TRIP}/${ARRIVAL}`);
    await page.reload();
    await expect(markerIn(page, ARRIVAL)).toHaveCount(1); // the map exists, fitted while minimised
    await page.evaluate(() => Object.assign(window, { __sameDocument: true }));

    await page.goBack();
    await expect(page).toHaveURL(TRIP);
    // A soft nav, or this test reloads the trip page and proves nothing.
    expect(await page.evaluate(() => "__sameDocument" in window)).toBe(true);
    await expect(markerIn(page, NARA)).toBeVisible();
    // Same separation as a direct load, within 10%: a camera fitted at the
    // mini-map's size and kept at the large pane is about half (measured 0.47).
    await expect
      .poll(async () => Math.abs((await separation(page)) - fitted) / fitted, { timeout: 5_000 })
      .toBeLessThanOrEqual(0.1);
  });

  // MapLibre's compact attribution sets its own visibility:visible, which beats
  // an inherited visibility:hidden on the pane (review finding 2026-12-16).
  for (const route of ["direct load", "trip → soft nav"] as const) {
    test(`minimised after a ${route}: nothing in the pane is visible or reachable by Tab`, async ({
      page,
    }) => {
      if (route === "direct load") {
        await page.goto(ENTRY);
      } else {
        await page.goto(TRIP);
        await expect(canvasOf(page)).toBeVisible();
        await page.locator(`a[href="${ENTRY}"]`).first().click();
        await expect(page).toHaveURL(ENTRY);
      }
      await expect(toggle(page)).toHaveAccessibleName("Show map");
      // The control must exist, or "not visible" passes on an unmounted map.
      const attrib = page.locator(".trip-map-pane .maplibregl-ctrl-attrib");
      await expect(attrib).toHaveCount(1);
      await expect(attrib).toBeHidden();
      // Nothing in the pane renders: no descendant has visibility other than hidden.
      const shown = await page
        .locator(".trip-map-pane")
        .evaluate((pane) =>
          [pane, ...pane.querySelectorAll("*")]
            .filter((el) => getComputedStyle(el).visibility !== "hidden")
            .map((el) => el.className.toString()),
        );
      expect(shown).toEqual([]);
      await expectTabNeverEntersPane(page);
    });
  }

  test("scrolled to the end of an entry, the fixed toggle covers none of it", async ({ page }) => {
    await page.goto(ENTRY);
    await expect(toggle(page)).toHaveAccessibleName("Show map");
    // The entry streams in: until it has, main's last child is an early block
    // near the top and the gap below is positive for the wrong reason (measured).
    await expect(page.locator(".trip-sheet main > :last-child")).toHaveClass(/status-line/);
    // Scrolled inside the poll: an early scroll can be reset while the page settles.
    // A negative gap means the toggle overlaps the last element.
    await expect.poll(() => endGap(page), { timeout: 5_000 }).toBeGreaterThanOrEqual(0);
  });

  test("shown map sits in a column beside the entry: narrower entry, still the main column", async ({
    page,
  }) => {
    await page.goto(ENTRY);
    await expect(page.locator(".trip-sheet main > :last-child")).toHaveClass(/status-line/);
    const shell = await width(page, ".trip-shell");
    const minimised = await width(page, ".trip-sheet");
    expect(minimised).toBe(shell);

    await toggle(page).click();
    await expect(canvasOf(page)).toBeVisible();
    await expect.poll(() => width(page, ".trip-sheet")).toBeLessThan(minimised);
    expect(await width(page, ".trip-sheet")).toBeGreaterThan(shell / 2);
    // The pane is to the right of the entry, not over it.
    const [sheet, pane] = await Promise.all(
      [".trip-sheet main", ".trip-map-pane"].map((s) =>
        page.locator(s).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect),
      ),
    );
    expect(pane.left).toBeGreaterThanOrEqual(sheet.right - 1);
  });

  for (const [where, f] of [
    ["top", 0],
    ["middle", 0.5],
    ["end", 1],
  ] as const) {
    test.describe(() => {
      test.use({ viewport: SHORT_DESKTOP });
      test(`shown map, scrolled to the ${where}: covers no entry content, stays in view, toggle covers none`, async ({
        page,
      }) => {
        await page.goto(ENTRY);
        await expect(page.locator(".trip-sheet main > :last-child")).toHaveClass(/status-line/);
        await toggle(page).click();
        await expect(toggle(page)).toHaveAccessibleName("Hide map");
        await expect(canvasOf(page)).toBeVisible();
        // A long entry, or "sticky" and "the end" mean nothing.
        expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(
          SHORT_DESKTOP.height * 2,
        );
        // Polled: an early scroll can be reset while the page settles. Thresholds
        // come from the measured range, so they hold for any entry length.
        await expect
          .poll(async () => {
            const { range, y } = await scrollToFraction(page, f);
            return range > SHORT_DESKTOP.height && Math.abs(y - Math.round(range * f)) <= 1;
          })
          .toBe(true);

        const { checked, hits } = await paneOverlaps(page);
        expect(checked).toBeGreaterThan(5); // the entry rendered; an empty main overlaps nothing
        expect(hits).toEqual([]);
        expect(await paneInViewport(page)).toBe(true);
        expect(await toggleOverlaps(page)).toEqual([]);
        // The toggle does not sit over the attribution either.
        const attrib = page.locator(".trip-map-pane .maplibregl-ctrl-attrib");
        expect(
          await attrib.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        ).toBe(true);
      });
    });
  }

  test("the trip page is unchanged: map beside a 34rem sheet, attribution, no toggle", async ({
    page,
  }) => {
    await page.goto(TRIP);
    const region = page.getByRole("region", { name: "Trip map" });
    await expect(canvasOf(page)).toBeVisible();
    await expect(region.getByText(/OpenStreetMap/i)).toBeVisible();
    expect(
      await page.locator(".trip-map-pane").evaluate((el) => getComputedStyle(el).position),
    ).toBe("sticky");
    expect(await width(page, ".trip-sheet")).toBe(34 * 16);
    expect(await width(page, ".trip-map-pane")).toBeGreaterThan(DESKTOP.width / 2);
    await expect(toggle(page)).toHaveCount(0);
  });
});

test("phones are unchanged: full-screen map behind the sheet on an entry, no toggle", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto(ENTRY);
  await expect(canvasOf(page)).toBeVisible();
  const pane = page.locator(".trip-map-pane");
  expect(await pane.evaluate((el) => getComputedStyle(el).position)).toBe("fixed");
  expect(await width(page, ".trip-map-pane")).toBe(PHONE.width);
  await expect(toggle(page)).toHaveCount(0);
});
