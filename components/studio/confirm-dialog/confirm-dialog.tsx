"use client";

import { useEffect, useRef, type JSX } from "react";
import { Button } from "@/components/ui/button";

export interface ConfirmDialogProps {
  open: boolean;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

// Native dialog, focus and double-event guard; see ./notes.md
export default function ConfirmDialog({
  open,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(open);
  const cancelled = useRef(false);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    openRef.current = open;
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      cancelled.current = false;
      dialog.showModal();
      cancelRef.current?.focus();
    } else {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handle = () => {
      if (!openRef.current || cancelled.current) return;
      cancelled.current = true;
      onCancelRef.current();
    };
    dialog.addEventListener("cancel", handle);
    dialog.addEventListener("close", handle);
    return () => {
      dialog.removeEventListener("cancel", handle);
      dialog.removeEventListener("close", handle);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="m-auto max-w-sm border border-hairline bg-surface p-6 text-text backdrop:bg-bg/70"
    >
      <p>{message}</p>
      <div className="mt-6 flex justify-end gap-3">
        <Button ref={cancelRef} variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
