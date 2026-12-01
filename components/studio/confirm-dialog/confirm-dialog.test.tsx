// @vitest-environment jsdom

/**
 * `ConfirmDialog` — RED. jsdom 30 has no `showModal`/`close` on
 * HTMLDialogElement, so both are stubbed here; the stub `close` dispatches
 * `close` as a browser does. `queryByRole` would skip a closed <dialog>, so
 * the dialog is found by tag.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";

interface Props {
  open: boolean;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

const showModal = vi.fn(function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
});
const close = vi.fn(function (this: HTMLDialogElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new Event("close"));
});

const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
let saved: { showModal: unknown; close: unknown };

beforeEach(() => {
  saved = { showModal: proto.showModal, close: proto.close };
  proto.showModal = showModal;
  proto.close = close;
});

afterEach(() => {
  cleanup();
  proto.showModal = saved.showModal;
  proto.close = saved.close;
  showModal.mockClear();
  close.mockClear();
});

const importModule = (specifier: string): Promise<unknown> =>
  import(/* @vite-ignore */ specifier);

async function loadDialog() {
  const mod = (await importModule("@/components/studio/confirm-dialog").catch(
    (cause: unknown) => {
      throw new Error(
        "components/studio/confirm-dialog/confirm-dialog.tsx does not exist yet — this is the red step of the TDD loop, not a broken test.",
        { cause },
      );
    },
  )) as { default?: unknown };
  if (typeof mod.default !== "function") {
    throw new Error("confirm-dialog exists but default-exports no component — still the red step.");
  }
  return mod.default as (props: Props) => JSX.Element;
}

const MESSAGE = "Delete 2026-japan and its 2 entries?";

function setup(open = true) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const props: Props = { open, message: MESSAGE, confirmLabel: "Delete", onConfirm, onCancel };
  return { props, onConfirm, onCancel };
}

const dialogOf = (container: HTMLElement) => {
  const el = container.querySelector("dialog");
  if (!el) throw new Error("no <dialog> rendered");
  return el;
};

describe("ConfirmDialog", () => {
  it("on open calls showModal once, shows the message, and focuses Cancel", async () => {
    const Dialog = await loadDialog();
    const { props } = setup();
    render(<Dialog {...props} />);

    expect(showModal).toHaveBeenCalledTimes(1);
    expect(screen.getByText(MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("puts Cancel before the confirm button in the DOM", async () => {
    const Dialog = await loadDialog();
    const { props } = setup();
    render(<Dialog {...props} />);

    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Cancel", "Delete"]);
  });

  it("Cancel calls onCancel and not onConfirm", async () => {
    const Dialog = await loadDialog();
    const { props, onConfirm, onCancel } = setup();
    render(<Dialog {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("the confirm button calls onConfirm and not onCancel", async () => {
    const Dialog = await loadDialog();
    const { props, onConfirm, onCancel } = setup();
    render(<Dialog {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("a `cancel` event (Esc) calls onCancel", async () => {
    const Dialog = await loadDialog();
    const { props, onCancel } = setup();
    const { container } = render(<Dialog {...props} />);

    fireEvent(dialogOf(container), new Event("cancel", { cancelable: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  // RF4: Chrome's close-watcher may fire `close` without `cancel`.
  it("a `close` event while open calls onCancel", async () => {
    const Dialog = await loadDialog();
    const { props, onCancel } = setup();
    const { container } = render(<Dialog {...props} />);

    fireEvent(dialogOf(container), new Event("close"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("`cancel` then `close` in one opening calls onCancel exactly once", async () => {
    const Dialog = await loadDialog();
    const { props, onCancel } = setup();
    const { container } = render(<Dialog {...props} />);
    const dialog = dialogOf(container);

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    fireEvent(dialog, new Event("close"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("open going false calls close, and that close does not call onCancel", async () => {
    const Dialog = await loadDialog();
    const { props, onCancel } = setup();
    const { rerender } = render(<Dialog {...props} />);
    expect(close).not.toHaveBeenCalled();

    rerender(<Dialog {...props} open={false} />);
    expect(close).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("does not call showModal while open is false", async () => {
    const Dialog = await loadDialog();
    const { props } = setup(false);
    render(<Dialog {...props} />);

    expect(showModal).not.toHaveBeenCalled();
  });
});
