"use client";

import { useState } from "react";
import type { DeleteReport } from "@/lib/pod/delete";
import { describe } from "@/lib/pod/result";
import { clearDraft } from "@/lib/studio/drafts";

export const MEDIA_KEPT =
  "Deleted. Some photos were kept because part of your Pod could not be read.";

/** Confirm/pending/error state for a row's Delete; drafts of deleted entries
 *  are cleared best effort. ./notes.md#use-row-delete */
export function useRowDelete(
  run: () => Promise<DeleteReport>,
  webId: string | undefined,
  onDeleted: (mediaKept: boolean) => void,
) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setOpen(false);
    setPending(true);
    setError(null);
    let report: DeleteReport;
    try {
      report = await run();
    } catch (cause) {
      setPending(false);
      setError(
        `Delete failed: ${cause instanceof Error ? cause.message : String(cause)}. Run it again to finish.`,
      );
      return;
    }
    if (report.failed) {
      setPending(false);
      setError(
        `Delete stopped at ${report.failed.step}: ${describe(report.failed.error)}. Run it again to finish.`,
      );
      return;
    }
    if (webId) {
      for (const scope of report.deletedEntries) {
        try {
          clearDraft(localStorage, { webId, scope });
        } catch {
          // Blocked storage: the draft is orphaned, nothing else is wrong.
        }
      }
    }
    onDeleted(report.mediaKept);
  }

  return { open, setOpen, pending, error, confirm };
}
