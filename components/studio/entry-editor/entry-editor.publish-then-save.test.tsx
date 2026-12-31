// @vitest-environment jsdom
/** Publish moves the Pod's ETag; the editor's Save target must move with it,
 *  or Publish → edit → Save sends the pre-publish ETag and the Pod answers 412.
 *  The fake Pod here enforces If-Match, so a stale tag fails as a real one would. */

import {
  ARRIVAL_URL,
  ENTRY_TTL,
  LABEL,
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
import { http, HttpResponse } from "msw";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { server } from "@/test/msw";
import { DY, STATUS } from "@/lib/vocab";
import { triples } from "@/test/graph";
import type { Entry } from "@/lib/pod/schema";

registerEditorLifecycle();

const MOUNT_ETAG = '"entry-7"';
const PUBLISHED_ETAG = '"entry-8"';
const EDITED_HEADLINE = "First night in Shinjuku, edited after publishing";

/** §7.3 as a draft — guarded, so a drifted anchor cannot pass the unmodified fixture. */
function draftEntryTtl(): string {
  const anchor = "dy:status            dy:Published ;";
  if (!ENTRY_TTL.includes(anchor)) throw new Error("§7.3 status anchor not found");
  return ENTRY_TTL.replace(anchor, "dy:status            dy:Draft ;");
}

/** A Pod whose entry document is at MOUNT_ETAG until the first PUT, at
 *  PUBLISHED_ETAG after it, and which refuses any PUT whose If-Match is not current. */
function strictEntryDocument() {
  let current = MOUNT_ETAG;
  const answers: number[] = [];
  const puts: { ifMatch: string | null; body: string }[] = [];
  server.use(
    http.get(ARRIVAL_URL, () =>
      HttpResponse.text(draftEntryTtl(), {
        headers: { "content-type": "text/turtle", etag: current },
      }),
    ),
    http.put(ARRIVAL_URL, async ({ request }) => {
      puts.push({ ifMatch: request.headers.get("if-match"), body: await request.text() });
      if (request.headers.get("if-match") !== current) {
        answers.push(412);
        return new HttpResponse("Precondition Failed", { status: 412 });
      }
      current = current === MOUNT_ETAG ? PUBLISHED_ETAG : '"entry-9"';
      answers.push(205);
      return new HttpResponse(null, { status: 205, headers: { etag: current } });
    }),
  );
  return { answers, puts };
}

async function publishThenEdit() {
  const entry: Entry = { ...(await specEntry()), status: "draft" };
  // podFake answers the index, settings and revalidate; the entry document is
  // strictEntryDocument's, registered later and so matched first by MSW.
  podFake();
  const { answers, puts } = strictEntryDocument();
  const Editor = await loadEditor();
  const fake = fakeStudioSession();

  render(
    <Editor
      session={fake.session}
      trips={TRIPS}
      initial={{ entry, etag: MOUNT_ETAG }}
      tripStatus="published"
      settingsUrl={SETTINGS_URL}
      podRoot={POD}
    />,
  );

  fireEvent.click(await screen.findByRole("button", { name: /^publish$/i }));
  await waitFor(() => expect(answers).toEqual([205]));
  expect(puts[0]?.ifMatch, "the publish itself must use the mount ETag").toBe(MOUNT_ETAG);

  fireEvent.change(screen.getByLabelText(LABEL.headline), { target: { value: EDITED_HEADLINE } });
  fireEvent.click(screen.getByRole("button", { name: "Save entry" }));
  await waitFor(() => expect(answers).toHaveLength(2));
  return { answers, puts };
}

describe("entry editor — Save after Publish", () => {
  it("conditions the Save on the ETag the publish produced, and the Pod accepts it", async () => {
    const { answers, puts } = await publishThenEdit();

    expect(puts[1]?.ifMatch, "Save sent the pre-publish ETag").toBe(PUBLISHED_ETAG);
    expect(answers, "the Pod refused the Save").toEqual([205, 205]);
    expect(screen.queryByText(/changed on your Pod|conflict|precondition/i)).not.toBeInTheDocument();
  });

  it("does not silently take the entry offline again: the Save keeps dy:Published", async () => {
    const { puts } = await publishThenEdit();

    const body = puts[1]?.body ?? "";
    const graph = triples(body, ARRIVAL_URL);
    const published = [
      ...triples(`<${ARRIVAL_URL}#it> <${DY.status}> <${STATUS.Published}> .`, ARRIVAL_URL),
    ][0];
    const draft = [
      ...triples(`<${ARRIVAL_URL}#it> <${DY.status}> <${STATUS.Draft}> .`, ARRIVAL_URL),
    ][0];
    expect(graph.size, "the Save PUT carried no body").toBeGreaterThan(0);
    expect(graph.has(draft), "the Save reverted the publish to dy:Draft").toBe(false);
    expect(graph.has(published)).toBe(true);
  });
});
