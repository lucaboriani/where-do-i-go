// @vitest-environment jsdom
/** `privacySettings` — the shell routing behind /studio/settings. The Pod
 *  is MSW: only §7.6 is served, so a route that also listed trips would make an
 *  unhandled request and fail. */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { resetSessionRestore } from "@/lib/studio/session";
import { privacySettingsUrl } from "@/lib/pod/read";
import { server } from "@/test/msw";
import StudioShell from "@/components/studio/studio-shell";
import type { StudioSessionLike } from "@/lib/studio/session";

const OWNER = "https://alice.example/profile/card#me";
const POD = "https://pod.test.example/";

function fakeOwnerSession(): StudioSessionLike {
  const session = {
    info: { isLoggedIn: true, webId: OWNER },
    events: new EventEmitter(),
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input, init)) as typeof globalThis.fetch,
    async handleIncomingRedirect() {
      return this.info;
    },
    async login() {},
    async logout() {},
  };
  return session as unknown as StudioSessionLike;
}

beforeEach(() => resetSessionRestore());
afterEach(cleanup);

describe("studio shell — privacySettings mounts the settings form", () => {
  it("wins over tripsHome, which studio-client.tsx always sets too, and reads §7.6", async () => {
    let reads = 0;
    server.use(
      http.get(privacySettingsUrl(POD), () => {
        reads += 1;
        return new HttpResponse(null, { status: 404 });
      }),
    );

    // Spread: `privacySettings` is not on StudioShellProps until the route lands.
    const extra = { privacySettings: true, tripsHome: true };
    render(
      <StudioShell
        session={fakeOwnerSession()}
        ownerWebId={OWNER}
        oidcIssuer="https://login.example"
        siteUrl="https://diary.example"
        siteName="Luca's travel diary"
        podRoot={POD}
        {...extra}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText(/home latitude/i)).toBeInTheDocument());
    expect(reads).toBeGreaterThan(0);
    expect(screen.queryByText(/no trips to write into/i)).not.toBeInTheDocument();
  });
});
