// @vitest-environment jsdom
/** The shell's pinned header: what sits in the banner in each session state. */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { resetSessionRestore } from "@/lib/studio/session";
import StudioShell from "@/components/studio/studio-shell";
import type { StudioSessionLike } from "@/lib/studio/session";

const OWNER = "https://alice.example/profile/card#me";
const VISITOR = "https://bob.example/profile/card#me";
const POD = "https://pod.test.example/";
const SITE_NAME = "Luca's travel diary";
const TITLE = `${SITE_NAME} — studio`;

function fakeSession(info: { isLoggedIn: boolean; webId?: string }, gate?: Promise<void>) {
  const events = new EventEmitter();
  const live: { isLoggedIn: boolean; webId?: string } = { isLoggedIn: false };
  return {
    info: live,
    events,
    fetch: (async () => {
      throw new Error("nothing in this file may reach a host");
    }) as typeof globalThis.fetch,
    async handleIncomingRedirect() {
      await (gate ?? Promise.resolve());
      Object.assign(live, info);
      return live;
    },
    async login() {},
    async logout() {},
  } as unknown as StudioSessionLike;
}

function renderShell(session: StudioSessionLike) {
  return render(
    <StudioShell
      session={session}
      ownerWebId={OWNER}
      oidcIssuer="https://login.example"
      siteUrl="https://diary.example"
      siteName={SITE_NAME}
      podRoot={POD}
      trips={[]}
    />,
  );
}

const signOut = () => screen.queryAllByRole("button", { name: /sign out/i });

beforeEach(() => resetSessionRestore());
afterEach(cleanup);

describe("studio shell header", () => {
  it("owner: one 'Signed in as' line and one Sign out, both inside the banner", async () => {
    renderShell(fakeSession({ isLoggedIn: true, webId: OWNER }));
    await waitFor(() => expect(signOut()).toHaveLength(1));
    const banner = screen.getByRole("banner");
    expect(within(banner).getAllByText(`Signed in as ${OWNER}.`)).toHaveLength(1);
    expect(screen.getAllByText(`Signed in as ${OWNER}.`)).toHaveLength(1);
    expect(within(banner).getAllByRole("button", { name: /sign out/i })).toHaveLength(1);
    expect(within(banner).getByRole("heading", { level: 1, name: TITLE })).toBeInTheDocument();
  });

  it("not the owner: Sign out is in the banner and no 'Signed in as' line exists anywhere", async () => {
    renderShell(fakeSession({ isLoggedIn: true, webId: VISITOR }));
    await waitFor(() => expect(signOut()).toHaveLength(1));
    expect(within(screen.getByRole("banner")).getAllByRole("button", { name: /sign out/i })).toHaveLength(1);
    expect(screen.queryAllByText(/^signed in as/i)).toHaveLength(0);
  });

  it("restoring: title in the banner, no Sign out", async () => {
    renderShell(fakeSession({ isLoggedIn: true, webId: OWNER }, new Promise<void>(() => {})));
    expect(within(screen.getByRole("banner")).getByRole("heading", { level: 1, name: TITLE })).toBeInTheDocument();
    expect(screen.getByText(/restoring your session/i)).toBeInTheDocument();
    expect(signOut()).toHaveLength(0);
  });

  it("signed out: title in the banner, no Sign out", async () => {
    renderShell(fakeSession({ isLoggedIn: false }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /sign in/i }).length).toBeGreaterThan(0));
    expect(within(screen.getByRole("banner")).getByRole("heading", { level: 1, name: TITLE })).toBeInTheDocument();
    expect(signOut()).toHaveLength(0);
  });
});
