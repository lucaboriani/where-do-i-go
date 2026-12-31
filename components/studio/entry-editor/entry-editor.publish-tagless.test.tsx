// @vitest-environment jsdom
/** A publish whose entry PUT lands without an ETag (PUT and HEAD both tagless)
 *  and whose index step then fails: the reload guidance replaces the publish
 *  control, and the failure must still reach the owner alongside it. */

import {
  JAPAN,
  POD,
  SETTINGS_URL,
  TRIPS,
  fakeStudioSession,
  loadEditor,
  podFake,
  registerEditorLifecycle,
  specEntry,
} from "./entry-editor.harness";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe as describePodError } from "@/lib/pod/result";
import type { Entry } from "@/lib/pod/schema";

registerEditorLifecycle();

describe("entry editor — an ETag-less publish whose index step fails", () => {
  it("shows BOTH the failed step and the reload guidance", async () => {
    const entry: Entry = { ...(await specEntry()), status: "draft" };
    const pod = podFake({ entryEtag: null, indexPut: 500 });
    const Editor = await loadEditor();
    render(
      <Editor
        session={fakeStudioSession().session}
        trips={TRIPS}
        initial={{ entry, etag: '"entry-7"' }}
        tripStatus="published"
        settingsUrl={SETTINGS_URL}
        podRoot={POD}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /^publish$/i }));

    await waitFor(() => expect(pod.indexPut()).toBeDefined());
    expect(pod.entryPut(), "the entry document itself was written").toBeDefined();
    await waitFor(() =>
      expect(screen.getByText(/could not be confirmed\. Reload/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      describePodError({ kind: "http", url: JAPAN.indexUrl, status: 500 }),
    );
  });
});
