// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

/* ─── 2..10 photos: rows by orientation, in sortOrder, never reordered ─── */

const L = { width: 1600, height: 1067 };
const P = { width: 1067, height: 1600 };
const SQUARE = { width: 1200, height: 1200 };
const UNKNOWN = { width: undefined, height: undefined };

/** One photo per dimension object, distinct URLs in input order. */
const seq = (...dims: object[]) =>
  dims.map((d, i) =>
    photo({ contentUrl: `https://pod/m/${i}/web.webp`, caption: { value: `caption ${i}`, language: "en" }, ...d }),
  );

const renderPhotos = (photos: ReturnType<typeof seq>) =>
  render(<EntrySection section={{ sortOrder: 1, photos }} />).container;

const plates = (c: HTMLElement) => [...c.querySelectorAll(".pair > .plate")];

/** Each plate as W (wide), · (lone portrait) or P (half of a pair). */
const shape = (c: HTMLElement) =>
  plates(c).map((el) => {
    const w = el.classList.contains("plate--wide");
    const lone = el.classList.contains("plate--lone");
    if (w && lone) throw new Error("a plate cannot be both wide and lone");
    return w ? "W" : lone ? "·" : "P";
  });

describe("EntrySection — 2+ photos laid out by orientation", () => {
  it.each([
    ["L L", [L, L], ["W", "W"]],
    ["P P", [P, P], ["P", "P"]],
    ["P L", [P, L], ["·", "W"]],
    ["L P", [L, P], ["W", "·"]],
    ["P L P", [P, L, P], ["·", "W", "·"]],
    ["L P P L L L", [L, P, P, L, L, L], ["W", "P", "P", "W", "W", "W"]],
    ["P P P", [P, P, P], ["P", "P", "·"]],
    ["P P P P", [P, P, P, P], ["P", "P", "P", "P"]],
    ["P P P L P P", [P, P, P, L, P, P], ["P", "P", "·", "W", "P", "P"]],
    ["unknown as portrait: ? ?", [UNKNOWN, UNKNOWN], ["P", "P"]],
    ["unknown as portrait: ? L", [UNKNOWN, L], ["·", "W"]],
    ["no width alone", [{ width: undefined }, L], ["·", "W"]],
    ["no height pairs with P", [{ height: undefined }, P], ["P", "P"]],
    ["square is not landscape", [SQUARE, L], ["·", "W"]],
  ])("%s", (_label, dims, expected) => {
    const c = renderPhotos(seq(...dims));
    expect(shape(c)).toEqual(expected);
  });

  it("keeps DOM order equal to input order, never regrouping portraits", () => {
    const photos = seq(L, P, L, P, P, L, P);
    const c = renderPhotos(photos);
    expect(c.querySelectorAll(".pair")).toHaveLength(1);
    expect([...c.querySelectorAll(".pair img")].map((i) => i.getAttribute("src"))).toEqual(
      photos.map((p) => p.contentUrl),
    );
    expect(c.querySelectorAll("img"), "nothing rendered outside the grid").toHaveLength(7);
    expect(shape(c)).toEqual(["W", "·", "W", "P", "P", "W", "·"]);
  });

  it("keeps the figure caption the FIRST photo's, once", () => {
    const c = renderPhotos(seq(P, L, P, P, L));
    const captions = [...c.querySelectorAll("figcaption")];
    expect(captions.map((f) => f.textContent)).toEqual(["caption 0"]);
    expect(captions[0]).toHaveClass("caption");
  });

  it.each([[L], [P], [UNKNOWN]])("one photo stays a bleed figure, neither wide nor lone", (d) => {
    const c = renderPhotos(seq(d));
    expect(c.querySelector(".entry-figure--bleed .plate")).not.toBeNull();
    expect(c.querySelector(".pair")).toBeNull();
    expect(c.querySelectorAll(".plate--wide, .plate--lone")).toHaveLength(0);
  });
});

// jsdom has no layout, so the grid half of the contract is a CSS-presence check.
const CSS = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
const rule = (sel: RegExp) => CSS.match(new RegExp(sel.source + String.raw`\s*{([^}]*)}`))?.[1] ?? "";

describe("app/globals.css — the photo grid", () => {
  it("spans a wide plate across the grid", () => {
    expect(rule(/\.pair > \.plate--wide/)).toMatch(/grid-column:\s*1\s*\/\s*-1/);
  });

  it("pins a lone plate to the left column", () => {
    expect(rule(/\.pair > \.plate--lone/).trim()).toMatch(/grid-column:\s*1\s*(;|$)/);
  });

  it("never packs the grid densely (that would reorder photos)", () => {
    expect(CSS).not.toMatch(/grid-auto-flow:[^;]*dense/);
  });
});
