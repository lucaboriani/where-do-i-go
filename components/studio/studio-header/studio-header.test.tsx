// @vitest-environment jsdom
/** The pinned studio header: title, owner-only sign-in line, Sign out. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import StudioHeader from "@/components/studio/studio-header";

const OWNER = "https://alice.example/profile/card#me";
const TITLE = "Luca's travel diary — studio";

afterEach(cleanup);

function renderHeader(props: Partial<React.ComponentProps<typeof StudioHeader>> = {}) {
  const onSignOut = vi.fn();
  render(
    <StudioHeader
      title={TITLE}
      ownerWebId={null}
      canSignOut={false}
      onSignOut={onSignOut}
      {...props}
    />,
  );
  return onSignOut;
}

describe("StudioHeader", () => {
  it("is a banner carrying the title as the level-1 heading", () => {
    renderHeader();
    const banner = screen.getByRole("banner");
    expect(banner).toContainElement(screen.getByRole("heading", { level: 1, name: TITLE }));
  });

  it("shows the exact 'Signed in as <id>.' line only when ownerWebId is set", () => {
    renderHeader({ ownerWebId: OWNER, canSignOut: true });
    expect(screen.getAllByText(`Signed in as ${OWNER}.`)).toHaveLength(1);
    cleanup();
    renderHeader({ ownerWebId: null, canSignOut: true });
    expect(screen.queryAllByText(/signed in as/i)).toHaveLength(0);
  });

  it("offers Sign out when canSignOut, and clicking it calls onSignOut once", () => {
    const onSignOut = renderHeader({ canSignOut: true });
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("renders no Sign out button when canSignOut is false", () => {
    renderHeader({ canSignOut: false });
    expect(screen.queryAllByRole("button", { name: /sign out/i })).toHaveLength(0);
  });

  it("links to /studio as Trips, inside the banner, when canSignOut", () => {
    renderHeader({ canSignOut: true });
    const link = screen.getByRole("link", { name: "Trips" });
    expect(screen.getByRole("banner")).toContainElement(link);
    expect(link).toHaveAttribute("href", "/studio");
  });

  it("renders no Trips link when canSignOut is false", () => {
    renderHeader({ canSignOut: false });
    expect(screen.queryAllByRole("link", { name: "Trips" })).toHaveLength(0);
  });

  it("links to /studio/settings as Privacy, inside the banner, when canSignOut", () => {
    renderHeader({ canSignOut: true });
    const link = screen.getByRole("link", { name: "Privacy" });
    expect(screen.getByRole("banner")).toContainElement(link);
    expect(link).toHaveAttribute("href", "/studio/settings");
  });

  it("renders no Privacy link when canSignOut is false", () => {
    renderHeader({ canSignOut: false });
    expect(screen.queryAllByRole("link", { name: "Privacy" })).toHaveLength(0);
  });
});
