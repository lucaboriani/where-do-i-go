// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EntrySection } from "./entry-section";

afterEach(cleanup);

const photo = (over = {}) => ({
  contentUrl: "https://pod/m/a/web.webp",
  width: 1600,
  height: 1067,
  caption: { value: "the massif from the road", language: "en" },
  ...over,
});

describe("EntrySection", () => {
  it("renders the section's text as prose", () => {
    const { container } = render(
      <EntrySection section={{ sortOrder: 1, text: { value: "a paragraph", language: "en" }, photos: [] }} />,
    );
    const prose = container.querySelector(".prose");
    expect(prose).not.toBeNull();
    expect(screen.getByText("a paragraph")).toBeInTheDocument();
    expect(prose?.contains(screen.getByText("a paragraph"))).toBe(true);
  });

  it("renders a one-photo section as a figure with a mono caption", () => {
    // jsdom gives <figure> no implicit ARIA role, so getByRole("figure") is
    // not usable here — query the DOM directly, per the task brief.
    const { container } = render(<EntrySection section={{ sortOrder: 1, photos: [photo()] }} />);
    const fig = container.querySelector("figure");
    expect(fig).not.toBeNull();
    expect(fig?.querySelector("img")).not.toBeNull();
    expect(screen.getByText("the massif from the road")).toHaveClass("caption");
    expect(fig?.querySelector(".pair")).toBeNull();
  });

  it("renders a two-photo section as a pair", () => {
    const { container } = render(
      <EntrySection
        section={{
          sortOrder: 1,
          photos: [photo(), photo({ contentUrl: "https://pod/m/b/web.webp" })],
        }}
      />,
    );
    const fig = container.querySelector("figure");
    expect(fig?.querySelector(".pair")).not.toBeNull();
    expect(container.querySelectorAll(".pair img")).toHaveLength(2);
  });

  it("gives the image an alt from its caption", () => {
    const { container } = render(<EntrySection section={{ sortOrder: 1, photos: [photo()] }} />);
    const img = container.querySelector("img");
    expect(img).toHaveAttribute("alt", "the massif from the road");
  });
});

/* ─── 3..10 photos: one grid, and a landscape last photo on an odd count ─── */

const LANDSCAPE = { width: 1600, height: 1067 };
const PORTRAIT = { width: 1067, height: 1600 };
const SQUARE = { width: 1200, height: 1200 };

/** n distinct photos, each landscape unless `last` overrides the final one. */
const many = (n: number, last: object = {}) =>
  Array.from({ length: n }, (_, i) =>
    photo({
      contentUrl: `https://pod/m/${i}/web.webp`,
      caption: { value: `caption ${i}`, language: "en" },
      ...LANDSCAPE,
      ...(i === n - 1 ? last : {}),
    }),
  );

const renderPhotos = (photos: ReturnType<typeof many>) =>
  render(<EntrySection section={{ sortOrder: 1, photos }} />).container;

const plates = (c: HTMLElement) => [...c.querySelectorAll(".pair > .plate")];
const wide = (c: HTMLElement) => [...c.querySelectorAll(".plate--wide")];

describe("EntrySection — 3 to 10 photos", () => {
  it.each([3, 4, 5, 7, 10])("renders all %i photos, in order, inside one .pair grid", (n) => {
    const c = renderPhotos(many(n));
    expect(c.querySelectorAll(".pair")).toHaveLength(1);
    expect([...c.querySelectorAll(".pair img")].map((i) => i.getAttribute("src"))).toEqual(
      many(n).map((p) => p.contentUrl),
    );
    // Nothing rendered outside the grid either — not a bleed figure beside it.
    expect(c.querySelectorAll("img")).toHaveLength(n);
    expect(plates(c)).toHaveLength(n);
  });

  it("keeps the figure caption the FIRST photo's, once", () => {
    const c = renderPhotos(many(5));
    const captions = [...c.querySelectorAll("figcaption")];
    expect(captions.map((f) => f.textContent)).toEqual(["caption 0"]);
    expect(captions[0]).toHaveClass("caption");
  });

  it.each([3, 5, 9])("odd %i with a landscape last photo: only the last plate is wide", (n) => {
    const c = renderPhotos(many(n));
    const ps = plates(c);
    expect(ps).toHaveLength(n);
    expect(ps.at(-1)).toHaveClass("plate--wide");
    // Every other photo is landscape too, and none of them may span.
    expect(wide(c)).toEqual([ps.at(-1)]);
  });

  it.each([
    ["portrait", PORTRAIT],
    ["square", SQUARE],
    ["no width", { width: undefined }],
    ["no height", { height: undefined }],
    ["no dimensions", { width: undefined, height: undefined }],
  ])("odd count, last photo %s: no plate is wide (the gap stays)", (_label, last) => {
    const c = renderPhotos(many(5, last));
    expect(plates(c), "the photos still render").toHaveLength(5);
    expect(wide(c)).toEqual([]);
  });

  it.each([2, 4, 6, 10])("even %i, every photo landscape: no plate is wide", (n) => {
    const c = renderPhotos(many(n));
    expect(plates(c), "the photos still render").toHaveLength(n);
    expect(wide(c)).toEqual([]);
  });

  it("one photo stays a bleed figure, not a grid, and not wide", () => {
    const c = renderPhotos(many(1));
    expect(c.querySelector(".entry-figure--bleed .plate")).not.toBeNull();
    expect(c.querySelector(".pair")).toBeNull();
    expect(wide(c)).toEqual([]);
  });
});
