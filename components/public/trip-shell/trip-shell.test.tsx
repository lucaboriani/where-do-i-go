// @vitest-environment jsdom
/**
 * The shell's state, not its geometry: which route shows the map toggle, what
 * the toggle says, and that minimising never unmounts the map. Layout lives in
 * e2e/entry-full-width.spec.ts, because jsdom boxes are 0×0.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TripShell from "./trip-shell";

// The same seam trip-highlight uses: the [slug] layout's child segment is the
// entry slug on an entry route and null on the trip page.
const segment = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("next/navigation", () => ({ useSelectedLayoutSegment: () => segment.value }));

afterEach(cleanup);
beforeEach(() => {
  segment.value = null;
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
  Element.prototype.scrollTo = vi.fn() as never;
});

const mounts = { count: 0 };
function FakeMap() {
  useEffect(() => {
    mounts.count += 1;
  }, []);
  return <div data-testid="map" />;
}

const shell = (container: HTMLElement) => container.querySelector(".trip-shell") as HTMLElement;
const toggle = () => screen.queryByRole("button", { name: /(show|hide) map/i });

describe("TripShell", () => {
  it("on the trip page: map pane beside the sheet, and no toggle", () => {
    const { container } = render(
      <TripShell map={<FakeMap />}>
        <p>timeline</p>
      </TripShell>,
    );
    const pane = container.querySelector(".trip-map-pane");
    const sheet = container.querySelector(".trip-sheet");
    expect(pane?.querySelector("[data-testid=map]")).not.toBeNull();
    expect(sheet?.textContent).toContain("timeline");
    expect(sheet?.contains(pane as Node)).toBe(false);
    expect(toggle()).toBeNull();
    expect(shell(container).hasAttribute("data-map")).toBe(false);
  });

  it("on an entry route: minimised by default, behind a collapsed 'Show map' button", () => {
    segment.value = "2026-03-31-nara";
    const { container } = render(
      <TripShell map={<FakeMap />}>
        <p>entry</p>
      </TripShell>,
    );
    const button = screen.getByRole("button", { name: "Show map" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    const pane = container.querySelector(".trip-map-pane") as HTMLElement;
    expect(pane.id).not.toBe("");
    expect(button).toHaveAttribute("aria-controls", pane.id);
    expect(shell(container)).toHaveAttribute("data-map", "minimised");
  });

  it("the button shows the map, then minimises it again", () => {
    segment.value = "2026-03-31-nara";
    const { container } = render(<TripShell map={<FakeMap />}>{null}</TripShell>);

    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    const hide = screen.getByRole("button", { name: "Hide map" });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    expect(shell(container)).toHaveAttribute("data-map", "shown");

    fireEvent.click(hide);
    expect(screen.getByRole("button", { name: "Show map" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(shell(container)).toHaveAttribute("data-map", "minimised");
  });

  it("never remounts the map: trip → entry → show → hide → trip is one mount and one node", () => {
    mounts.count = 0;
    const { container, rerender } = render(<TripShell map={<FakeMap />}>{null}</TripShell>);
    const node = screen.getByTestId("map");

    segment.value = "2026-03-31-nara";
    rerender(<TripShell map={<FakeMap />}>{null}</TripShell>);
    expect(toggle()).not.toBeNull(); // the route change was seen, or the rest proves nothing
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide map" }));
    // Minimised is still mounted: hidden by CSS, never removed from the tree.
    expect(screen.getByTestId("map")).toBe(node);

    segment.value = null;
    rerender(<TripShell map={<FakeMap />}>{null}</TripShell>);
    expect(toggle()).toBeNull();
    expect(shell(container).hasAttribute("data-map")).toBe(false);
    expect(screen.getByTestId("map")).toBe(node);
    expect(mounts.count).toBe(1);
  });

  it("arriving at an entry from the trip page starts minimised, even if the map was last shown", () => {
    segment.value = "2026-03-31-nara";
    const { container, rerender } = render(<TripShell map={<FakeMap />}>{null}</TripShell>);
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    expect(shell(container)).toHaveAttribute("data-map", "shown");

    segment.value = null;
    rerender(<TripShell map={<FakeMap />}>{null}</TripShell>);
    segment.value = "2026-03-20-tokyo";
    rerender(<TripShell map={<FakeMap />}>{null}</TripShell>);
    expect(shell(container)).toHaveAttribute("data-map", "minimised");
  });

  // The owner's map stays where they put it: only trip → entry (or a direct
  // load) resets to minimised; entry → entry keeps the current state.
  it("entry → entry keeps the map shown", () => {
    segment.value = "2026-03-31-nara";
    const { container, rerender } = render(<TripShell map={<FakeMap />}>{null}</TripShell>);
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));

    segment.value = "2026-03-20-tokyo";
    rerender(<TripShell map={<FakeMap />}>{null}</TripShell>);
    expect(toggle()).not.toBeNull(); // still on an entry route, or the rest proves nothing
    expect(shell(container)).toHaveAttribute("data-map", "shown");
    expect(screen.getByRole("button", { name: "Hide map" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  // a11y: a visibility:hidden pane cannot hold focus usefully, so hiding it
  // with focus inside hands focus to the toggle rather than to <body>.
  function FocusableMap() {
    return <button type="button">marker</button>;
  }

  it("hiding the map with focus inside the pane moves focus to the toggle", () => {
    segment.value = "2026-03-31-nara";
    render(<TripShell map={<FocusableMap />}>{null}</TripShell>);
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    const inner = screen.getByRole("button", { name: "marker" });
    inner.focus();
    expect(document.activeElement).toBe(inner); // precondition, or the assertion below proves nothing

    // fireEvent.click does not move focus, so focus is still inside the pane here.
    fireEvent.click(screen.getByRole("button", { name: "Hide map" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show map" }));
  });

  it("trip → entry with focus inside the map (a marker click) moves focus to the toggle", () => {
    const { rerender } = render(<TripShell map={<FocusableMap />}>{null}</TripShell>);
    const inner = screen.getByRole("button", { name: "marker" });
    inner.focus();
    expect(document.activeElement).toBe(inner);

    segment.value = "2026-03-31-nara";
    rerender(<TripShell map={<FocusableMap />}>{null}</TripShell>);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show map" }));
  });

  it("hiding the map with focus elsewhere leaves focus alone", () => {
    segment.value = "2026-03-31-nara";
    render(
      <TripShell map={<FocusableMap />}>
        <a href="#x">in the sheet</a>
      </TripShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show map" }));
    const link = screen.getByRole("link", { name: "in the sheet" });
    link.focus();
    fireEvent.click(screen.getByRole("button", { name: "Hide map" }));
    expect(document.activeElement).toBe(link);
  });
});
