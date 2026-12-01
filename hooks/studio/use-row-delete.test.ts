// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { describe as describePodError } from "@/lib/pod/result";
import { useRowDelete } from "./use-row-delete";

const clear = vi.hoisted(() => vi.fn());
vi.mock("@/lib/studio/drafts", () => ({ clearDraft: clear }));

beforeEach(() => clear.mockReset());

describe("useRowDelete", () => {
  it("clears each deleted entry's draft and reports success", async () => {
    const run = vi.fn().mockResolvedValue({ failed: null, deletedEntries: ["a", "b"], mediaKept: false });
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useRowDelete(run, "https://me/#me", onDeleted));
    await act(() => result.current.confirm());
    expect(clear).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenCalledWith(expect.anything(), { webId: "https://me/#me", scope: "a" });
    expect(onDeleted).toHaveBeenCalledWith(false);
    expect(result.current.error).toBeNull();
  });

  it("on failure sets the message, re-enables, and does not report", async () => {
    const error = { kind: "http" as const, url: "u", status: 500 };
    const run = vi.fn().mockResolvedValue({ failed: { step: "entry", url: "u", error } });
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useRowDelete(run, "w", onDeleted));
    await act(() => result.current.confirm());
    expect(result.current.error).toBe(
      `Delete stopped at entry: ${describePodError(error)}. Run it again to finish.`,
    );
    expect(result.current.pending).toBe(false);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("passes mediaKept through, and skips drafts without a webId", async () => {
    const run = vi.fn().mockResolvedValue({ failed: null, deletedEntries: ["a"], mediaKept: true });
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useRowDelete(run, undefined, onDeleted));
    await act(() => result.current.confirm());
    expect(onDeleted).toHaveBeenCalledWith(true);
    expect(clear).not.toHaveBeenCalled();
  });

  it("a rejecting run resets pending and shows an error", async () => {
    const run = vi.fn().mockRejectedValue(new Error("boom"));
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useRowDelete(run, "w", onDeleted));
    await act(() => result.current.confirm());
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toMatch(/boom/);
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
