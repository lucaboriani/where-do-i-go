// @vitest-environment jsdom
/** One pick, four slot states, two offers and one worker: what `attach` does in
 *  order, what it refuses, and who disposes the pipeline.
 *  ./notes.md#what-use-photo-pipeline-is-tested-for */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { ok } from "@/lib/pod/result";
import { attachedOf, usePhotoPipeline } from "./use-photo-pipeline";
import type { PhotoPipelineSeed } from "./use-photo-pipeline";
import type { Pipeline, PipelineResult } from "@/lib/media/pipeline";
import type { Photo } from "@/lib/pod/schema";
import type { PhotoSlot, SectionDraft } from "@/components/studio/entry-editor/state/actions";
import type { StudioSessionLike } from "@/lib/studio/session";

const upload = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/media/upload", () => ({ uploadPhoto: upload }));
vi.mock("@/lib/media/pipeline", () => ({ createPipeline: create }));

afterEach(cleanup);

const POD = "https://pod.example/";
/** The section a pick attaches to — every `attachAll` below names it. */
const SECTION = "sec-0";
const session = { fetch: vi.fn(), info: { isLoggedIn: true, webId: "u" } } as unknown as
  StudioSessionLike;

const stored = (hash: string): Photo => ({
  contentUrl: `${POD}travel/media/${hash}/web.jpg`,
  sortOrder: 1,
});

/** What the worker hands back. `metadata` is the only part this hook reads. */
function derived(metadata: PipelineResult["metadata"] = {}): PipelineResult {
  const blob = new Blob(["x"], { type: "image/webp" });
  return {
    web: { blob, width: 1600, height: 1067 },
    thumb: { blob, width: 400, height: 267 },
    blurDataUrl: "data:image/webp;base64,AA",
    metadata,
  };
}

function fakePipeline(over: { result?: PipelineResult; throws?: Error } = {}) {
  const processed: Blob[] = [];
  let disposals = 0;
  const pipeline: Pipeline = {
    async process(file) {
      processed.push(file);
      if (over.throws !== undefined) throw over.throws;
      return over.result ?? derived();
    },
    dispose() {
      disposals += 1;
    },
  };
  return { pipeline, processed, disposals: () => disposals };
}

/** The four transitions a pick may dispatch, and nothing else — a group that
 *  held `dispatch` could invent one. */
function formSpy() {
  const calls: string[] = [];
  return {
    calls,
    slots: [] as PhotoSlot[],
    addSlot: vi.fn((_sectionId: string, slot: PhotoSlot) => {
      calls.push(`add:${slot.key}:${slot.state}`);
    }),
    settleSlot: vi.fn((_sectionId: string, key: string, slot: PhotoSlot) => {
      calls.push(`settle:${key}:${slot.state}`);
    }),
    offerCoordinate: vi.fn((name: string, lat: string, long: string) => {
      calls.push(`coordinate:${name}:${lat},${long}`);
    }),
    offerTimestamp: vi.fn((offer: { key: string; name: string }) => {
      calls.push(`timestamp:${offer.key}:${offer.name}`);
    }),
  };
}

/** The section a pick lands in, as the hook must see it to enforce the
 *  per-section photo cap — restored slots on an EDIT count exactly like ones this
 *  session just added, so the cap reads the live section rather than a
 *  counter the hook keeps itself. ./notes.md#the-cap-seam-sections-on-photopipelineseed */
function seed(over: Partial<PhotoPipelineSeed> = {}): PhotoPipelineSeed {
  return {
    session,
    podRoot: POD,
    pipeline: fakePipeline().pipeline,
    coordinatesLive: true,
    markTouched: vi.fn(),
    form: formSpy(),
    sections: [],
    ...over,
  } as PhotoPipelineSeed;
}

const jpeg = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" });

/** Props built once, outside the render callback. */
function mount(over: Partial<PhotoPipelineSeed> = {}) {
  const props = seed(over);
  const rendered = renderHook(() => usePhotoPipeline(props), {});
  return { ...rendered, props };
}

beforeEach(() => {
  upload.mockReset();
  create.mockReset();
  upload.mockResolvedValue(ok(stored("aa")));
});

describe("attachedOf", () => {
  it("is the fence: `ready` only, in pick order", () => {
    const slots: PhotoSlot[] = [
      { key: "photo-0", name: "a.jpg", state: "ready", photo: stored("a") },
      { key: "photo-1", name: "b.jpg", state: "decoding" },
      { key: "photo-2", name: "c.jpg", state: "failed", message: "no" },
      { key: "photo-3", name: "d.jpg", state: "ready", photo: stored("d") },
    ];
    expect(attachedOf(slots).map((p) => p.contentUrl)).toEqual([
      stored("a").contentUrl,
      stored("d").contentUrl,
    ]);
  });
});

describe("usePhotoPipeline — one photo, in order", () => {
  it("walks decoding → uploading → ready, then makes both offers", async () => {
    const form = formSpy();
    const markTouched = vi.fn();
    const { result } = mount({
      form,
      markTouched,
      pipeline: fakePipeline({
        result: derived({
          gps: { lat: 35.6938, long: 139.7034 },
          dateTimeOriginal: "2026:04:11 07:05:33",
          offsetTimeOriginal: "+09:00",
        }),
      }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("first.jpg")]);
    });
    expect(form.calls).toEqual([
      "add:photo-0:decoding",
      "settle:photo-0:uploading",
      "settle:photo-0:ready",
      "coordinate:first.jpg:35.6938,139.7034",
      "timestamp:photo-0:first.jpg",
    ]);
    expect(markTouched, "a settle and two fills are all changes to the form").toHaveBeenCalled();
  });

  it("offers the coordinate AT FULL PRECISION and as a string", async () => {
    const form = formSpy();
    const { result } = mount({
      form,
      pipeline: fakePipeline({ result: derived({ gps: { lat: 35.69381234, long: 139.7034 } }) })
        .pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    expect(form.offerCoordinate).toHaveBeenCalledWith("a.jpg", "35.69381234", "139.7034");
  });

  it("hands the SLOT KEY to the timestamp offer and only the name to the coordinate", async () => {
    // Two cameras both call their first photo IMG_0001.jpg, so the cross-half
    // guard is on the key. The coordinate displays the name and never compares it.
    const form = formSpy();
    const { result } = mount({
      form,
      pipeline: fakePipeline({
        result: derived({ gps: { lat: 1, long: 2 }, dateTimeOriginal: "2026:04:11 07:05:33" }),
      }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("IMG_0001.jpg")]);
    });
    expect(form.offerTimestamp).toHaveBeenCalledWith({
      key: "photo-0",
      name: "IMG_0001.jpg",
      wall: "2026:04:11 07:05:33",
      offset: undefined,
    });
  });

  it("gives every slot its own key, and never the file name", async () => {
    const form = formSpy();
    const { result } = mount({ form });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("same.jpg"), jpeg("same.jpg")]);
    });
    const added = form.addSlot.mock.calls.map(([, slot]) => slot.key);
    expect(new Set(added).size, "two files of one name are two slots").toBe(2);
    expect(added).toEqual(["photo-0", "photo-1"]);
  });
});

describe("usePhotoPipeline — what it refuses", () => {
  it("makes NO offer at all when the upload failed", async () => {
    // A coordinate from a photo that is not on the entry has nothing on screen
    // to explain it, and its note names a file the form no longer holds.
    upload.mockResolvedValue({
      ok: false,
      error: { kind: "http", url: `${POD}travel/media/aa/web.jpg`, status: 507 },
    });
    const form = formSpy();
    const { result } = mount({
      form,
      pipeline: fakePipeline({ result: derived({ gps: { lat: 1, long: 2 } }) }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    expect(form.calls).toEqual(["add:photo-0:decoding", "settle:photo-0:uploading", "settle:photo-0:failed"]);
    expect(form.settleSlot.mock.calls.at(-1)?.[2]).toMatchObject({
      state: "failed",
      message: expect.stringContaining("507"),
    });
  });

  it("catches a pipeline REJECTION rather than leaving a slot decoding for ever", async () => {
    const form = formSpy();
    const { result } = mount({
      form,
      pipeline: fakePipeline({ throws: new Error("the decoder gave up") }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    expect(form.settleSlot).toHaveBeenCalledWith(SECTION, "photo-0", {
      key: "photo-0",
      name: "a.jpg",
      state: "failed",
      message: "the decoder gave up",
    });
  });

  it("refuses the coordinate when §9's gate is not open, and still offers the clock", async () => {
    const form = formSpy();
    const { result } = mount({
      form,
      coordinatesLive: false,
      pipeline: fakePipeline({
        result: derived({ gps: { lat: 1, long: 2 }, dateTimeOriginal: "2026:04:11 07:05:33" }),
      }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    expect(form.offerCoordinate, "§9 fails closed, and a photo is not an exception").not
      .toHaveBeenCalled();
    expect(form.offerTimestamp, "the two offers are independent").toHaveBeenCalled();
  });

  it("offers nothing for a coordinate the file does not carry", async () => {
    // `readMetadata` answers `{}` for a screenshot or a scan, and
    // `String(undefined)` would write "undefined" into a number box.
    const form = formSpy();
    const { result } = mount({ form, pipeline: fakePipeline({ result: derived({}) }).pipeline });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("scan.jpg")]);
    });
    expect(form.offerCoordinate).not.toHaveBeenCalled();
    expect(form.offerTimestamp, "still asked, with both tags absent").toHaveBeenCalledWith({
      key: "photo-0",
      name: "scan.jpg",
      wall: undefined,
      offset: undefined,
    });
  });
});

describe("usePhotoPipeline — the per-section 10-photo cap", () => {
  /** A section as the hook must see it to answer "how many does it already
   *  hold" — the count `attachAll` cannot get from `form`, which only carries
   *  action functions (Stage 3a Task 3: the cap needs a live read, not a
   *  write). */
  const sectionWith = (...slots: PhotoSlot[]): SectionDraft[] => [
    { id: SECTION, text: "", slots },
  ];
  const ready = (key: string): PhotoSlot => ({
    key,
    name: `${key}.jpg`,
    state: "ready",
    photo: stored(key),
  });
  const readyRun = (n: number) => Array.from({ length: n }, (_, i) => ready(`existing-${i}`));
  const picks = (n: number) => Array.from({ length: n }, (_, i) => jpeg(`p${i}.jpg`));
  const addedNames = (form: ReturnType<typeof formSpy>) =>
    form.addSlot.mock.calls.map(([, slot]) => slot.name);

  it("refuses an 11th pick for a section that already holds 10, and adds no slot for it", async () => {
    const form = formSpy();
    const { result } = mount({ form, sections: sectionWith(...readyRun(10)) });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("eleventh.jpg")]);
    });
    expect(form.addSlot, "the section is already at the 10-photo cap").not.toHaveBeenCalled();
  });

  it("attaches a 10th pick to a section holding 9 — the allow-case at the edge", async () => {
    const form = formSpy();
    const { result } = mount({ form, sections: sectionWith(...readyRun(9)) });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("tenth.jpg")]);
    });
    expect(addedNames(form)).toEqual(["tenth.jpg"]);
  });

  it("takes only the first 10 of a 12-file pick from empty", async () => {
    const form = formSpy();
    const { result } = mount({ form, sections: sectionWith() });
    await act(async () => {
      result.current.attachAll(SECTION, picks(12));
    });
    // THE ALLOW-CASE lives inside this same assertion: exactly ten attach, not
    // zero and not two — the old cap passes "the 11th was refused" too.
    expect(addedNames(form), "only the first ten of the twelve fit the cap").toEqual(
      picks(10).map((f) => f.name),
    );
  });

  it("takes only the room left: 7 held, 5 picked, the first 3 attach", async () => {
    const form = formSpy();
    const { result } = mount({ form, sections: sectionWith(...readyRun(7)) });
    await act(async () => {
      result.current.attachAll(SECTION, picks(5));
    });
    expect(addedNames(form)).toEqual(["p0.jpg", "p1.jpg", "p2.jpg"]);
  });

  it("does not count a FAILED slot toward the cap, so a freed place still attaches", async () => {
    const form = formSpy();
    const { result } = mount({
      form,
      sections: sectionWith(...readyRun(9), {
        key: "existing-failed",
        name: "f.jpg",
        state: "failed",
        message: "boom",
      }),
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("c.jpg"), jpeg("d.jpg")]);
    });
    // One place was free (9 ready + 1 failed = 9 counted), so of the two
    // newly picked files exactly one fits — the failed row does not also
    // block it, and the cap still holds at 10 total.
    expect(addedNames(form)).toEqual(["c.jpg"]);
  });
});

describe("usePhotoPipeline — the worker", () => {
  it("creates nothing until the first pick", () => {
    mount({ pipeline: undefined });
    expect(create, "a worker at mount is a thread and a chunk for nothing").not.toHaveBeenCalled();
  });

  it("creates ONE, however many files are picked, and disposes it on unmount", async () => {
    const own = fakePipeline();
    create.mockReturnValue(own.pipeline);
    const { result, unmount } = mount({ pipeline: undefined });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg"), jpeg("b.jpg")]);
    });
    expect(create).toHaveBeenCalledTimes(1);
    unmount();
    expect(own.disposals(), "a decoded bitmap is 200 MB for a 50 MP photo").toBe(1);
  });

  it("NEVER disposes a pipeline the caller injected", async () => {
    const theirs = fakePipeline();
    const { result, unmount } = mount({ pipeline: theirs.pipeline });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    unmount();
    // `dispose()` is not a cancel: it terminates the worker and rejects
    // everything pending, so disposing a caller's instance breaks a photo it is
    // still processing. Whoever creates, disposes.
    expect(theirs.disposals()).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it("uploads the ORIGINAL bytes' hash and the DERIVATIVES, never the metadata", async () => {
    const { result } = mount({
      pipeline: fakePipeline({ result: derived({ gps: { lat: 1, long: 2 } }) }).pipeline,
    });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    const call = upload.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(call).sort()).toEqual(
      ["blurDataUrl", "derivatives", "fetch", "podRoot", "source", "webId"].sort(),
    );
    expect(call, "stripping means the derivatives are re-encoded without it").not.toHaveProperty(
      "metadata",
    );
  });

  it("use-photo-pipeline passes session.info.webId to uploadPhoto", async () => {
    const { result } = mount({ pipeline: fakePipeline().pipeline });
    await act(async () => {
      result.current.attachAll(SECTION, [jpeg("a.jpg")]);
    });
    expect(upload.mock.calls[0][0]).toMatchObject({ webId: "u" });
  });
});
