/**
 * §5's publish/unpublish in one place: a trip is never guarded; an entry is
 * guarded on its trip's own status, `undefined` reading exactly like a draft.
 * ./notes.md#why-undefined-fails-closed
 */

import { useState } from "react";
import { describe } from "@/lib/pod/result";
import { publishTrip, unpublishTrip } from "@/lib/pod/save-trip";
import { revalidatePublicSite } from "@/lib/studio/revalidate";
import type { Status, Trip } from "@/lib/pod/schema";
import type { StudioSessionLike } from "@/lib/studio/session";

/** The one thing that differs between a trip and an entry: a trip is always
 *  writable, an entry needs `write` injected — Stage 4's editor supplies it. */
export type PublishTarget =
  | { kind: "trip"; trip: Trip; podRoot: string; etag: string | null }
  | {
      kind: "entry";
      tripStatus: Status | undefined;
      write: (next: Status) => Promise<PublishWrite>;
    };

/** `written` is present once the document itself was PUT, even if a later step
 *  failed: its ETag has moved. ./notes.md#the-new-etag-is-fed-back */
export type PublishWrite = { ok: boolean; error?: string; written?: { etag: string | null } };

export interface PublishSeed {
  session: StudioSessionLike;
  target: PublishTarget;
  /** The status and ETag the Pod now holds, after any write that reached it. */
  onWritten?: (status: Status, etag: string | null) => void;
}

export interface Publish {
  pending: boolean;
  error: string | null;
  canPublish: boolean;
  reason: string | null;
  publish: () => Promise<void>;
  unpublish: () => Promise<void>;
}

const ENTRY_GUARD_REASON =
  "This entry's trip is not published yet, so the entry cannot be published either.";

/** A null ETag is never coerced into `If-Match: ""`; the owner reloads instead. */
export const UNCONFIRMED = (what: "trip" | "entry") =>
  `This ${what}'s version could not be confirmed. Reload to publish.`;

export function usePublish({ session, target, onWritten }: PublishSeed): Publish {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canPublish = target.kind === "trip" ? true : target.tripStatus === "published";
  const reason = canPublish ? null : ENTRY_GUARD_REASON;

  /** The trip path: never guarded, always through publishTrip/unpublishTrip. */
  async function runTrip(status: Status): Promise<void> {
    if (target.kind !== "trip") return;
    const webId = session.info.webId;
    if (!webId) return setError("Sign in again: your WebID is unknown.");
    if (target.etag === null) return setError(UNCONFIRMED("trip"));
    setPending(true);
    setError(null);
    const run = status === "published" ? publishTrip : unpublishTrip;
    const report = await run({
      fetch: session.fetch,
      trip: target.trip,
      podRoot: target.podRoot,
      etag: target.etag,
      webId,
      revalidate: revalidatePublicSite,
    });
    setPending(false);
    if (report.completed.includes("trip")) onWritten?.(status, report.etag ?? null);
    if (report.failed) setError(describe(report.failed.error));
  }

  /** The entry path: `publish("published")` is refused unless the trip is
   *  already published; `unpublish` carries none of that guard (§5). */
  async function runEntry(status: Status): Promise<void> {
    if (target.kind !== "entry") return;
    if (status === "published" && !canPublish) return;
    setPending(true);
    setError(null);
    const result = await target.write(status);
    setPending(false);
    if (result.written) onWritten?.(status, result.written.etag);
    if (!result.ok) setError(result.error ?? "The write did not succeed.");
  }

  const publish = () => (target.kind === "trip" ? runTrip("published") : runEntry("published"));
  const unpublish = () => (target.kind === "trip" ? runTrip("draft") : runEntry("draft"));

  return { pending, error, canPublish, reason, publish, unpublish };
}
