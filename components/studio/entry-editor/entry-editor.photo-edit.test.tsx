// @vitest-environment jsdom
/** The studio's entry editor: removing and reordering a section's photos
 *  (entry-photo-edit Task 1). Shared rig: ./entry-editor.harness. */

import {
  DEBOUNCE,
  FIRST,
  OWNER,
  ARRIVAL_URL,
  POD,
  draftKeyFor,
  fakePipeline,
  fakeStorage,
  fakeStudioSession,
  PHOTOS_LABEL,
  jpegFile,
  outcomeText,
  parseDraft,
  pickPhoto,
  podFake,
  registerEditorLifecycle,
  renderEditor,
  specEntry,
  tick,
  withFakeTimers,
} from "./entry-editor.harness";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/msw";
import type { Entry, Photo } from "@/lib/pod/schema";

const prune = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pod/delete", async (original) => ({
  ...(await original<typeof import("@/lib/pod/delete")>()),
  pruneUnusedMedia: prune,
}));

registerEditorLifecycle();

beforeEach(() => {
  prune.mockReset();
  prune.mockResolvedValue({ ok: true, deleted: [], kept: false });
});

const MEDIA = `${POD}/travel/media`;

/** Captioned, because a restored slot is named from its caption — which makes
 *  the accessible names readable rather than `Photo 1`. */
const photo = (hash: string, caption: string): Photo => ({
  contentUrl: `${MEDIA}/${hash}/web.webp`,
  thumbnailUrl: `${MEDIA}/${hash}/thumb.webp`,
  caption: { value: caption, language: "en" },
});
const TORII = photo("aaaaaaaaaaaaaaaa", "Torii");
const DEER = photo("bbbbbbbbbbbbbbbb", "Deer");

/** The §7 fixture entry, its first section carrying the photos given. */
const withPhotos = (entry: Entry, photos: Photo[]): Entry => ({
  ...entry,
  sections: [{ text: entry.sections[0]?.text, photos, sortOrder: 1 }],
});

const sectionOne = () => within(screen.getByRole("group", { name: "Section 1" }));
const button = (name: string) => sectionOne().getByRole("button", { name });
/** The thumbnails in section 1, in document order, by their alt text. */
const shownOrder = () => sectionOne().getAllByRole("img").map((img) => img.getAttribute("alt"));

async function editTwoPhotos(storage?: ReturnType<typeof fakeStorage>["storage"]) {
  const { session } = fakeStudioSession();
  const entry = withPhotos(await specEntry(), [TORII, DEER]);
  await renderEditor(session, {
    initial: { entry, etag: '"entry-7"' },
    storage,
  });
  // THE ANCHOR: both photos are on screen, or nothing below is about them.
  expect(shownOrder()).toEqual(["Torii", "Deer"]);
  return session;
}

describe("entry editor — a photo row's controls", () => {
  it("names each ready photo's Remove button after the photo", async () => {
    await editTwoPhotos();
    expect(button("Remove photo Torii")).toBeEnabled();
    expect(button("Remove photo Deer")).toBeEnabled();
  });

  it("offers Move left and Move right on two photos, the edge moves disabled", async () => {
    await editTwoPhotos();
    expect(button("Move photo Torii left")).toBeDisabled();
    expect(button("Move photo Deer right")).toBeDisabled();
    // THE ALLOW-CASE: the inner moves are live, so this is about position.
    expect(button("Move photo Torii right")).toBeEnabled();
    expect(button("Move photo Deer left")).toBeEnabled();
  });

  it("disables an uploading row's buttons, and enables them once it settles", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.put(`${POD}/travel/media/:hash/:file`, async () => {
        await held;
        return new HttpResponse(null, { status: 201, headers: { etag: '"media-1"' } });
      }),
    );
    const entry = withPhotos(await specEntry(), [TORII]);
    await renderEditor(fakeStudioSession().session, {
      initial: { entry, etag: '"entry-7"' },
      pipeline: fakePipeline().pipeline,
    });

    pickPhoto(jpegFile("beach.jpg"));
    await screen.findByText(/Uploading beach\.jpg/);

    const beach = sectionOne()
      .getAllByRole("button")
      .filter((el) => el.textContent?.includes("beach.jpg"));
    expect(beach.length, "the uploading row has no buttons to be disabled").toBeGreaterThan(0);
    for (const el of beach) expect(el, el.textContent ?? "").toBeDisabled();
    // A ready photo does not move past one still in flight.
    expect(button("Move photo Torii right")).toBeDisabled();
    expect(button("Remove photo Torii")).toBeEnabled();

    release();
    await screen.findByText(/beach\.jpg is attached/);
    expect(button("Remove photo beach.jpg")).toBeEnabled();
  });
});

describe("entry editor — removing and moving a photo", () => {
  it("Remove drops that photo's thumbnail and keeps the other", async () => {
    await editTwoPhotos();
    fireEvent.click(button("Remove photo Torii"));
    expect(shownOrder()).toEqual(["Deer"]);
  });

  it("Move right on the first photo swaps the thumbnails' order", async () => {
    await editTwoPhotos();
    fireEvent.click(button("Move photo Torii right"));
    expect(shownOrder()).toEqual(["Deer", "Torii"]);
  });
});

describe("entry editor — removing or moving a photo arms the autosave", () => {
  /** A click is not a form `change`, so nothing marks the form touched unless
   *  the handler does. The untouched control is what makes the write mean it. */
  async function armedBy(click: string) {
    const entry = withPhotos(await specEntry(), [TORII, DEER]);
    await withFakeTimers(FIRST);
    const store = fakeStorage();
    await renderEditor(fakeStudioSession().session, {
      initial: { entry, etag: '"entry-7"' },
      storage: store.storage,
    });
    tick(DEBOUNCE * 5);
    expect(store.calls.set, "an untouched edit stored a draft").toEqual([]);

    fireEvent.click(button(click));
    tick(DEBOUNCE);
    expect(store.calls.set, `${click} did not arm the autosave`).toHaveLength(1);
    const [written] = store.calls.set;
    expect(written.key).toBe(draftKeyFor(OWNER, ARRIVAL_URL));
    const draft = parseDraft(written.value) as { sections: { photos: Photo[] }[] };
    return draft.sections[0].photos.map((p) => p.contentUrl);
  }

  it("after Remove, the draft holds the remaining photo only", async () => {
    expect(await armedBy("Remove photo Torii")).toEqual([DEER.contentUrl]);
  });

  it("after Move, the draft holds the photos in their new order", async () => {
    expect(await armedBy("Move photo Torii right")).toEqual([DEER.contentUrl, TORII.contentUrl]);
  });
});

/* ─── Task 3: the removed photos' files are pruned after a full save ──────── */

const TORII_URLS = [TORII.contentUrl, TORII.thumbnailUrl];
const PRUNE_NOTE = "Saved. Some removed photos could not be cleaned from your Pod.";
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

async function saveAndSettle() {
  await act(async () => save());
  await waitFor(() => expect(outcomeText()).not.toBe(""));
}

describe("entry editor — pruning a removed photo's files after Save", () => {
  it("prunes the removed photo once after a full save, and not again on the next", async () => {
    podFake();
    const session = await editTwoPhotos();
    fireEvent.click(button("Remove photo Torii"));
    await saveAndSettle();
    expect(prune).toHaveBeenCalledTimes(1);
    expect(prune).toHaveBeenCalledWith(session.fetch, POD, TORII_URLS);
    expect(outcomeText()).not.toContain(PRUNE_NOTE);

    // onPruned emptied the list, so a second save has nothing to prune.
    await saveAndSettle();
    expect(prune).toHaveBeenCalledTimes(1);
  });

  it("does not prune when the index step failed (RF3)", async () => {
    const pod = podFake({ indexPut: 412 });
    await editTwoPhotos();
    fireEvent.click(button("Remove photo Torii"));
    await saveAndSettle();
    expect(pod.indexPut(), "the anchor: the save reached the index step").toBeDefined();
    expect(prune).not.toHaveBeenCalled();
  });

  it("shows the note when the prune fails, and keeps the list for the next save", async () => {
    prune.mockResolvedValue({ ok: false, error: { kind: "network", url: POD, message: "down" } });
    podFake();
    await editTwoPhotos();
    fireEvent.click(button("Remove photo Torii"));
    await saveAndSettle();
    expect(outcomeText()).toMatch(/^Saved and published\./);
    expect(outcomeText().endsWith(` ${PRUNE_NOTE}`)).toBe(true);

    prune.mockResolvedValue({ ok: true, deleted: [], kept: false });
    await saveAndSettle();
    expect(prune).toHaveBeenCalledTimes(2);
    expect(prune.mock.calls[1][2], "the list survived the failed prune").toEqual(TORII_URLS);
  });

  it("holds the photo controls and the picker while the prune runs (RF4)", async () => {
    let finish!: (r: unknown) => void;
    prune.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    podFake();
    await editTwoPhotos();
    fireEvent.click(button("Remove photo Torii"));
    const picker = sectionOne().getByLabelText(PHOTOS_LABEL);
    // THE ALLOW-CASE: live before the save, so "disabled" below is about saving.
    expect(button("Remove photo Deer")).toBeEnabled();
    expect(picker).toBeEnabled();

    await act(async () => save());
    await waitFor(() => expect(prune).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Save entry" })).toBeDisabled();
    expect(button("Remove photo Deer")).toBeDisabled();
    expect(picker).toBeDisabled();
    expect(outcomeText(), "the outcome waits for the prune").toBe("");

    await act(async () => finish({ ok: true, deleted: [], kept: false }));
    await waitFor(() => expect(outcomeText()).not.toBe(""));
    expect(button("Remove photo Deer")).toBeEnabled();
    expect(picker).toBeEnabled();
  });

  it("does not prune a save that removed nothing", async () => {
    const pod = podFake();
    await editTwoPhotos();
    await saveAndSettle();
    expect(pod.entryPut(), "the anchor: the save ran").toBeDefined();
    expect(prune).not.toHaveBeenCalled();
  });
});
