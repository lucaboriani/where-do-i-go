// @vitest-environment jsdom
/** `<PrivacySettings>` — the /studio/settings form. Real hook, Pod faked over MSW: what is pinned is what the owner
 *  sees in each state, and that an unreadable document offers no save. */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { PRECISION_GRIDS } from "@/lib/studio/place/place";
import { server } from "@/test/msw";
import PrivacySettings from "./privacy-settings";
import type { StudioSessionLike } from "@/lib/studio/session";

afterEach(cleanup);

/** Container initialisation is the hook's concern and pinned in use-privacy-settings.test.ts; here it just succeeds. */
vi.mock("@/lib/pod/access", () => ({
  initialiseContainers: async (o: { podRoot: string }) => ({
    ok: true as const,
    value: { podRoot: o.podRoot, containers: [] },
  }),
}));

const PRIVACY_TTL = [
  ...readFileSync("docs/data-model.md", "utf8").matchAll(/```turtle\n([\s\S]*?)```/g),
].map((m) => m[1])[6];
const URL_ = "https://pod.example/travel/settings/privacy.ttl";

const session = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
  info: { isLoggedIn: true, webId: "https://owner.example/profile/card#me" },
} as unknown as StudioSessionLike;

const LABEL = {
  lat: /home latitude/i,
  long: /home longitude/i,
  radius: /home radius/i,
  precision: /default precision/i,
};

function servePod(get: string | number, put = 205) {
  let puts = 0;
  server.use(
    http.get(URL_, () =>
      typeof get === "number"
        ? new HttpResponse(null, { status: get })
        : HttpResponse.text(get, { headers: { "content-type": "text/turtle", etag: '"v1"' } }),
    ),
    http.put(URL_, () => {
      puts += 1;
      return new HttpResponse(null, { status: put, headers: { etag: '"v2"' } });
    }),
  );
  return () => puts;
}

const renderForm = () => render(
    <PrivacySettings
      session={session}
      settingsUrl={URL_}
      podRoot="https://pod.example/"
      webId="https://owner.example/profile/card#me"
    />,
  );
const saveButton = () => screen.queryByRole("button", { name: /save/i });

describe("<PrivacySettings> — the form", () => {
  it("renders the four labelled fields, prefilled from the document", async () => {
    servePod(PRIVACY_TTL);
    renderForm();

    await waitFor(() => expect(screen.getByLabelText(LABEL.lat)).toHaveValue(45.4655));
    expect(screen.getByLabelText(LABEL.long)).toHaveValue(9.1866);
    expect(screen.getByLabelText(LABEL.radius)).toHaveValue(3000);
    expect((screen.getByLabelText(LABEL.precision) as HTMLSelectElement).value).toBe("500");
    expect(saveButton()).toBeEnabled();
  });

  it("offers the entry editor's precision grids, plus the document's own value", async () => {
    servePod(PRIVACY_TTL);
    renderForm();

    const select = (await screen.findByLabelText(LABEL.precision)) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    const options = [...select.options].map((o) => o.value);
    for (const grid of PRECISION_GRIDS) expect(options).toContain(String(grid));
    expect(options, "500 is not a grid; it must still render").toContain("500");
  });

  it("renders an empty form with a save control when there is no document yet", async () => {
    servePod(404);
    renderForm();

    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.getByLabelText(LABEL.lat)).toHaveValue(null);
    expect(screen.getByLabelText(LABEL.long)).toHaveValue(null);
    expect(screen.getByLabelText(LABEL.radius)).toHaveValue(null);
  });
});

describe("<PrivacySettings> — the states the owner is told about", () => {
  it("unreadable: says so with the detail, and renders NO save control", async () => {
    servePod(403);
    renderForm();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not be read/i);
    expect(alert).toHaveTextContent("403");
    expect(saveButton(), "never a blind write over what we could not read").toBeNull();
  });

  it("conflict: a 412 says the settings changed elsewhere", async () => {
    servePod(PRIVACY_TTL, 412);
    renderForm();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.click(saveButton()!);
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed elsewhere/i);
  });

  it("invalid: a half-filled home region is refused with a message, and nothing is written", async () => {
    const puts = servePod(404, 201);
    renderForm();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.change(screen.getByLabelText(LABEL.lat), { target: { value: "45.4" } });
    fireEvent.change(screen.getByLabelText(LABEL.precision), { target: { value: "1000" } });
    fireEvent.click(saveButton()!);

    expect(await screen.findByRole("alert")).toHaveTextContent(/home/i);
    expect(puts()).toBe(0);
  });

  it("saved: confirms the write", async () => {
    const puts = servePod(PRIVACY_TTL, 205);
    renderForm();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    fireEvent.click(saveButton()!);
    expect(await screen.findByRole("status")).toHaveTextContent(/saved/i);
    expect(puts()).toBe(1);
  });
});
