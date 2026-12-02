/**
 * The switch, and the one property the switch buys: actions FOLD, so a second
 * photo is handed what the first one returned. ./notes.md#guard-inside-the-transition
 */
import { describe, expect, it } from "vitest";
import { entryFormReducer } from "./entry-form-reducer";
import type {
  EntryFormAction,
  EntryFormState,
  PhotoSlot,
  RestoreContext,
  SectionDraft,
} from "./actions";
import type { Draft } from "@/lib/studio/drafts";
import { SECTION_PHOTO_CAP } from "./actions";
import { SECTION_PHOTO_MAX } from "@/lib/pod/schema";

const blank: EntryFormState = {
  tripIri: "",
  slug: "",
  headline: "",
  occurred: "",
  offset: "+02:00",
  tagsText: "",
  mode: "",
  status: "draft",
  lat: "",
  long: "",
  precision: "",
  placeName: "",
  locality: "",
  country: "",
  sections: [{ id: "sec-0", text: "", slots: [] }],
  coordinateAuthor: { kind: "nobody" },
  occurredAuthor: { kind: "nobody" },
  offsetAuthor: { kind: "nobody" },
  offsetGuess: false,
  removedPhotoUrls: [],
};

/** A state with the sections handed in, otherwise blank. */
const withSections = (...sections: SectionDraft[]): EntryFormState => ({ ...blank, sections });

/** What React does with a queue of actions, which is the whole point. */
const fold = (from: EntryFormState, ...actions: EntryFormAction[]) =>
  actions.reduce(entryFormReducer, from);

describe("entryFormReducer — routing", () => {
  it("sends each kind to its own transition", () => {
    expect(fold(blank, { kind: "field", field: "headline", value: "Hi" }).headline).toBe("Hi");
    expect(fold(blank, { kind: "mode", value: "Bus" }).mode).toBe("Bus");
    expect(fold(blank, { kind: "status", value: "published" }).status).toBe("published");
    expect(
      fold(blank, { kind: "photo-coordinate", name: "a.jpg", lat: "1.5", long: "2.5" }).lat,
    ).toBe("1.5");
    expect(
      fold(blank, { kind: "photo-timestamp", key: "photo-0", name: "a.jpg", offset: "+09:00" })
        .offset,
    ).toBe("+09:00");
  });

  it("refuses an action it does not know, rather than returning the state", () => {
    // The `never` binding makes a NEW action a compile error; this is the
    // runtime half, and a silent no-op is what it exists not to be.
    const unknown = { kind: "field-typo" } as unknown as EntryFormAction;
    expect(() => entryFormReducer(blank, unknown)).toThrow(/unhandled action/);
  });
});

/* ─── the sections: the text, and the three list moves ───────────────────── */

describe("entryFormReducer — a section's text", () => {
  const two = withSections(
    { id: "a", text: "First", slots: [] },
    { id: "b", text: "Second", slots: [] },
  );

  it("sets the named section's text and leaves every other one alone", () => {
    const next = entryFormReducer(two, { kind: "section-text", id: "b", value: "Rewritten" });
    expect(next.sections.map((s) => s.text)).toEqual(["First", "Rewritten"]);
    // Identity untouched: reorder relies on the id staying with the section.
    expect(next.sections.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("ignores a section-text for an id that is no longer held", () => {
    expect(entryFormReducer(two, { kind: "section-text", id: "gone", value: "X" }).sections).toEqual(
      two.sections,
    );
  });
});

describe("entryFormReducer — adding and removing a section", () => {
  it("appends an empty section with a fresh, unique id", () => {
    const start = withSections({ id: "a", text: "First", slots: [] });
    const next = entryFormReducer(start, { kind: "section-added" });
    expect(next.sections).toHaveLength(2);
    const added = next.sections[1];
    expect(added.text, "a new section opens empty").toBe("");
    expect(added.slots, "and with no photos").toEqual([]);
    expect(typeof added.id, "the id is a synthetic string").toBe("string");
    expect(added.id.length).toBeGreaterThan(0);
    expect(added.id, "the id must not collide with a section already present").not.toBe("a");
  });

  it("removes the named section only", () => {
    const three = withSections(
      { id: "a", text: "A", slots: [] },
      { id: "b", text: "B", slots: [] },
      { id: "c", text: "C", slots: [] },
    );
    const next = entryFormReducer(three, { kind: "section-removed", id: "b" });
    expect(next.sections.map((s) => s.id)).toEqual(["a", "c"]);
  });
});

describe("entryFormReducer — moving a section", () => {
  const three = withSections(
    { id: "a", text: "A", slots: [] },
    { id: "b", text: "B", slots: [] },
    { id: "c", text: "C", slots: [] },
  );

  it("moves a section up past its predecessor", () => {
    const next = entryFormReducer(three, { kind: "section-moved", id: "b", dir: "up" });
    expect(next.sections.map((s) => s.id)).toEqual(["b", "a", "c"]);
  });

  it("moves a section down past its successor", () => {
    const next = entryFormReducer(three, { kind: "section-moved", id: "b", dir: "down" });
    expect(next.sections.map((s) => s.id)).toEqual(["a", "c", "b"]);
  });

  it("is a no-op at the ends: the first cannot go up, the last cannot go down", () => {
    expect(
      entryFormReducer(three, { kind: "section-moved", id: "a", dir: "up" }).sections.map((s) => s.id),
      "the first section moved up",
    ).toEqual(["a", "b", "c"]);
    expect(
      entryFormReducer(three, { kind: "section-moved", id: "c", dir: "down" }).sections.map(
        (s) => s.id,
      ),
      "the last section moved down",
    ).toEqual(["a", "b", "c"]);
  });
});

/* ─── the slots, now scoped to the section they belong to ─────────────────── */

describe("entryFormReducer — the slots are a section's, not the form's", () => {
  const decoding = (key: string, name: string): PhotoSlot => ({ key, name, state: "decoding" });
  const two = withSections(
    { id: "a", text: "", slots: [] },
    { id: "b", text: "", slots: [] },
  );

  it("appends to the named section and touches no other", () => {
    const next = fold(
      two,
      { kind: "slot-added", sectionId: "b", slot: decoding("photo-0", "first.jpg") },
      { kind: "slot-added", sectionId: "b", slot: decoding("photo-1", "second.jpg") },
    );
    expect(next.sections[0].slots, "the other section gained a slot").toEqual([]);
    expect(next.sections[1].slots.map((slot) => slot.key)).toEqual(["photo-0", "photo-1"]);
  });

  it("settles the row it names, in the section it names, and leaves the rest", () => {
    const filled = fold(
      two,
      { kind: "slot-added", sectionId: "a", slot: decoding("photo-0", "a.jpg") },
      { kind: "slot-added", sectionId: "b", slot: decoding("photo-1", "b0.jpg") },
      { kind: "slot-added", sectionId: "b", slot: decoding("photo-2", "b1.jpg") },
    );
    const next = entryFormReducer(filled, {
      kind: "slot-settled",
      sectionId: "b",
      key: "photo-2",
      slot: { key: "photo-2", name: "b1.jpg", state: "uploading" },
    });
    expect(next.sections[0].slots.map((s) => s.state)).toEqual(["decoding"]);
    expect(next.sections[1].slots.map((s) => s.state)).toEqual(["decoding", "uploading"]);
  });

  it("ignores a settle for a section that is gone, and one for a key not held", () => {
    expect(
      entryFormReducer(two, {
        kind: "slot-settled",
        sectionId: "gone",
        key: "photo-0",
        slot: decoding("photo-0", "a.jpg"),
      }).sections,
    ).toEqual(two.sections);
  });
});

/* ─── the belt: `slot-added` must not exceed 10, whoever dispatches it ────── */

describe("entryFormReducer — the per-section 10-photo cap (the belt)", () => {
  const decoding = (key: string, name: string): PhotoSlot => ({ key, name, state: "decoding" });
  const ready = (key: string, name: string): PhotoSlot => ({
    key,
    name,
    state: "ready",
    photo: { contentUrl: `https://pod.example/travel/media/${key}/web.jpg` },
  });
  const failed = (key: string, name: string): PhotoSlot => ({
    key,
    name,
    state: "failed",
    message: "boom",
  });
  const readyRun = (n: number) => Array.from({ length: n }, (_, i) => ready(`k${i}`, `${i}.jpg`));

  it("is the schema's cap, so the studio cannot author what a read rejects", () => {
    expect(SECTION_PHOTO_CAP).toBe(10);
    expect(SECTION_PHOTO_CAP).toBe(SECTION_PHOTO_MAX);
  });

  it("accepts the 10th slot-added for a section holding 9 — the allow-case", () => {
    const nine = withSections({ id: "a", text: "", slots: readyRun(9) });
    const next = entryFormReducer(nine, {
      kind: "slot-added",
      sectionId: "a",
      slot: decoding("k9", "9.jpg"),
    });
    expect(next.sections[0].slots.map((s) => s.key)).toEqual(readyRun(10).map((s) => s.key));
  });

  it("refuses an 11th slot-added for a section that already holds 10", () => {
    const atCap = withSections({ id: "a", text: "", slots: readyRun(10) });
    const next = entryFormReducer(atCap, {
      kind: "slot-added",
      sectionId: "a",
      slot: decoding("k10", "10.jpg"),
    });
    // UI-level disabling is the first line of defence; this is the reducer's
    // own — a caller that reached `dispatch` directly must still not exceed 10.
    expect(next.sections[0].slots.map((s) => s.key), "the 11th slot must not land").toEqual(
      readyRun(10).map((s) => s.key),
    );
  });

  it("does not count a FAILED slot toward the cap: a freed place still accepts a slot", () => {
    // THE ALLOW-CASE: a cap that counts every row, including one that never
    // held a photo, would strand an owner whose first pick failed.
    const oneFailed = withSections({
      id: "a",
      text: "",
      slots: [...readyRun(9), failed("kf", "f.jpg")],
    });
    const next = entryFormReducer(oneFailed, {
      kind: "slot-added",
      sectionId: "a",
      slot: decoding("k9", "9.jpg"),
    });
    expect(next.sections[0].slots).toHaveLength(11);
    expect(next.sections[0].slots.at(-1)?.key).toBe("k9");
  });
});

describe("entryFormReducer — two photo offers in one queue", () => {
  it("gives the second the state the first returned, so the first writer wins", () => {
    // The pure analogue of section 12m. React applies queued actions in order
    // against the accumulated state, which is what replaces the ref read.
    const next = fold(
      blank,
      { kind: "photo-timestamp", key: "photo-0", name: "first.jpg", wall: "2026-04-11T07:05" },
      {
        kind: "photo-timestamp",
        key: "photo-1",
        name: "second.jpg",
        wall: "2026-04-11T23:41",
        offset: "+12:45",
      },
    );
    expect(next.occurred, "the second photo overwrote the first photo's clock").toBe(
      "2026-04-11T07:05",
    );
    expect(
      next.offset,
      "the second photo's zone landed beside the first photo's clock: §11.5's instant that happened nowhere",
    ).toBe(blank.offset);
    expect(next.occurredAuthor).toEqual({ kind: "photo", key: "photo-0", name: "first.jpg" });
    expect(next.offsetGuess).toBe(true);
  });

  it("and both coordinate offers go to the first, not the last", () => {
    const next = fold(
      blank,
      { kind: "photo-coordinate", name: "first.jpg", lat: "35.72", long: "139.76" },
      { kind: "photo-coordinate", name: "second.jpg", lat: "-43.95", long: "-176.55" },
    );
    expect([next.lat, next.long]).toEqual(["35.72", "139.76"]);
    expect(next.coordinateAuthor).toEqual({ kind: "photo", name: "first.jpg" });
  });
});

/* ─── removing and reordering a section's photos (entry-photo-edit Task 1) ── */

const MEDIA = "https://pod.example/travel/media";
const web = (key: string) => `${MEDIA}/${key}/web.webp`;
const thumb = (key: string) => `${MEDIA}/${key}/thumb.webp`;
const readySlot = (key: string, withThumb = true): PhotoSlot => ({
  key,
  name: `${key}.jpg`,
  state: "ready",
  photo: { contentUrl: web(key), ...(withThumb ? { thumbnailUrl: thumb(key) } : {}) },
});
const failedSlot = (key: string): PhotoSlot => ({
  key,
  name: `${key}.jpg`,
  state: "failed",
  message: "boom",
});
const pendingSlot = (key: string, state: "decoding" | "uploading"): PhotoSlot => ({
  key,
  name: `${key}.jpg`,
  state,
});
const keysOf = (state: EntryFormState, at = 0) => state.sections[at].slots.map((s) => s.key);

describe("entryFormReducer — removing a photo", () => {
  it("drops a ready slot and appends its web and thumbnail URLs, in that order", () => {
    const start = withSections({ id: "a", text: "", slots: [readySlot("p0"), readySlot("p1")] });
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "p0" });
    expect(keysOf(next)).toEqual(["p1"]);
    expect(next.removedPhotoUrls).toEqual([web("p0"), thumb("p0")]);
  });

  it("appends only the web URL for a ready photo that has no thumbnail", () => {
    const start = withSections({ id: "a", text: "", slots: [readySlot("p0", false)] });
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "p0" });
    expect(keysOf(next)).toEqual([]);
    expect(next.removedPhotoUrls, "an `undefined` thumbnail was queued for deletion").toEqual([
      web("p0"),
    ]);
  });

  it("appends after what was already queued, never replacing it", () => {
    const start: EntryFormState = {
      ...withSections({ id: "a", text: "", slots: [readySlot("p1")] }),
      removedPhotoUrls: [web("p0")],
    };
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "p1" });
    expect(next.removedPhotoUrls).toEqual([web("p0"), web("p1"), thumb("p1")]);
  });

  it("drops a failed slot and queues nothing: it never reached the entry", () => {
    const start = withSections({ id: "a", text: "", slots: [readySlot("p0"), failedSlot("f")] });
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "f" });
    expect(keysOf(next)).toEqual(["p0"]);
    expect(next.removedPhotoUrls).toEqual([]);
  });

  it.each(["decoding", "uploading"] as const)("ignores a %s slot", (state) => {
    const start = withSections({ id: "a", text: "", slots: [pendingSlot("u", state)] });
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "u" });
    expect(next.sections).toEqual(start.sections);
    expect(next.removedPhotoUrls).toEqual([]);
  });

  it("removes only within the named section — the same key elsewhere is not it", () => {
    // THE ALLOW-CASE first, so the refusal below cannot pass on a no-op reducer.
    const start = withSections(
      { id: "a", text: "", slots: [readySlot("p0")] },
      { id: "b", text: "", slots: [readySlot("p1")] },
    );
    const hit = entryFormReducer(start, { kind: "slot-removed", sectionId: "b", key: "p1" });
    expect(keysOf(hit, 1)).toEqual([]);
    const miss = entryFormReducer(start, { kind: "slot-removed", sectionId: "b", key: "p0" });
    expect(miss.sections).toEqual(start.sections);
    expect(miss.removedPhotoUrls).toEqual([]);
  });

  it("lets a later settle for another key land after a removal", () => {
    const start = withSections({
      id: "a",
      text: "",
      slots: [readySlot("p0"), pendingSlot("u", "uploading")],
    });
    const next = fold(
      start,
      { kind: "slot-removed", sectionId: "a", key: "p0" },
      { kind: "slot-settled", sectionId: "a", key: "u", slot: readySlot("u") },
    );
    expect(next.sections[0].slots).toEqual([readySlot("u")]);
  });

  it("leaves the coordinate, the time and their credits a removed photo supplied (RF1)", () => {
    const start: EntryFormState = {
      ...withSections({ id: "a", text: "", slots: [readySlot("p0")] }),
      lat: "35.72",
      long: "139.76",
      occurred: "2026-04-11T07:05",
      offset: "+09:00",
      coordinateAuthor: { kind: "photo", name: "p0.jpg" },
      occurredAuthor: { kind: "photo", key: "p0", name: "p0.jpg" },
      offsetAuthor: { kind: "photo", key: "p0", name: "p0.jpg" },
    };
    const next = entryFormReducer(start, { kind: "slot-removed", sectionId: "a", key: "p0" });
    expect(keysOf(next), "the photo was not removed, so this proves nothing").toEqual([]);
    for (const field of [
      "lat",
      "long",
      "occurred",
      "offset",
      "coordinateAuthor",
      "occurredAuthor",
      "offsetAuthor",
      "offsetGuess",
    ] as const) {
      expect(next[field], field).toEqual(start[field]);
    }
  });
});

describe("entryFormReducer — moving a photo", () => {
  const mixed = withSections({
    id: "a",
    text: "",
    slots: [readySlot("A"), failedSlot("F"), readySlot("B")],
  });

  it("swaps the two ready photos, stepping over a failed row that stays put", () => {
    const right = entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "A", dir: "right" });
    expect(keysOf(right)).toEqual(["B", "F", "A"]);
    const left = entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "B", dir: "left" });
    expect(keysOf(left)).toEqual(["B", "F", "A"]);
  });

  it("is a no-op at the edges: the first cannot go left, the last cannot go right", () => {
    expect(
      keysOf(entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "A", dir: "left" })),
    ).toEqual(["A", "F", "B"]);
    expect(
      keysOf(entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "B", dir: "right" })),
    ).toEqual(["A", "F", "B"]);
  });

  it("does not move a failed row", () => {
    const next = entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "F", dir: "left" });
    expect(keysOf(next)).toEqual(["A", "F", "B"]);
  });

  it.each(["decoding", "uploading"] as const)(
    "neither moves a %s row nor moves a ready one past it",
    (state) => {
      const start = withSections({ id: "a", text: "", slots: [readySlot("A"), pendingSlot("u", state)] });
      for (const [key, dir] of [
        ["A", "right"],
        ["u", "left"],
      ] as const) {
        const next = entryFormReducer(start, { kind: "slot-moved", sectionId: "a", key, dir });
        expect(keysOf(next), `${key} moved ${dir}`).toEqual(["A", "u"]);
      }
    },
  );

  it("queues nothing for deletion", () => {
    const next = entryFormReducer(mixed, { kind: "slot-moved", sectionId: "a", key: "A", dir: "right" });
    expect(next.removedPhotoUrls).toEqual([]);
  });
});

describe("entryFormReducer — removing a section queues its ready photos", () => {
  it("appends every ready photo's URLs, and nothing for failed or pending rows", () => {
    const start = withSections(
      { id: "keep", text: "", slots: [readySlot("k0")] },
      {
        id: "gone",
        text: "",
        slots: [readySlot("g0"), failedSlot("gf"), readySlot("g1", false)],
      },
    );
    const next = entryFormReducer(start, { kind: "section-removed", id: "gone" });
    expect(next.sections.map((s) => s.id)).toEqual(["keep"]);
    expect(next.removedPhotoUrls).toEqual([web("g0"), thumb("g0"), web("g1")]);
  });
});

describe("entryFormReducer — the removed-photo queue across restore and prune", () => {
  const queued: EntryFormState = {
    ...blank,
    removedPhotoUrls: [web("a"), thumb("a"), web("b"), thumb("b")],
  };

  it("empties on restore: the restored draft's photos are the ones held now", () => {
    const draft: Draft = {
      tripIri: "",
      slug: "",
      headline: "Back",
      occurred: "",
      offset: "+02:00",
      tagsText: "",
      mode: "",
      status: "draft",
      lat: "",
      long: "",
      precision: "",
      placeName: "",
      locality: "",
      country: "",
      sections: [{ text: "", photos: [] }],
    };
    const context: RestoreContext = { addressFixed: false, tripIris: [], presetPrecision: "" };
    const next = entryFormReducer(queued, { kind: "restore", draft, context });
    expect(next.headline, "the restore did not apply, so the queue proves nothing").toBe("Back");
    expect(next.removedPhotoUrls).toEqual([]);
  });

  it("removes exactly the pruned URLs and keeps the rest, in order", () => {
    const next = entryFormReducer(queued, {
      kind: "removed-photos-pruned",
      urls: [thumb("a"), web("b")],
    });
    expect(next.removedPhotoUrls).toEqual([web("a"), thumb("b")]);
  });

  it("leaves the queue alone for a URL it does not hold", () => {
    const next = entryFormReducer(queued, {
      kind: "removed-photos-pruned",
      urls: [web("never-queued")],
    });
    expect(next.removedPhotoUrls).toEqual(queued.removedPhotoUrls);
  });
});
