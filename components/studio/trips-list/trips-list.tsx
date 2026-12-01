"use client";

/**
 * The studio's home (Task 3.2): every trip on the Pod, its status, its entry
 * count, and per-trip publish/edit affordances. STUDIO-ONLY.
 * ./notes.md#the-two-phase-load-and-why-it-is-not-one
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { readTripWithEtag, tripUrl } from "@/lib/pod/read";
import { deleteTrip } from "@/lib/pod/delete";
import type { DeleteReport } from "@/lib/pod/delete";
import { describe as describePodError } from "@/lib/pod/result";
import { clearDraft } from "@/lib/studio/drafts";
import { revalidatePublicSite } from "@/lib/studio/revalidate";
import ConfirmDialog from "@/components/studio/confirm-dialog";
import { usePublish } from "@/hooks/studio/use-publish";
import { useStudioTrips } from "@/hooks/studio/use-studio-trips";
import type { StudioTripRow } from "@/hooks/studio/use-studio-trips";
import type { Trip } from "@/lib/pod/schema";
import type { StudioTripListing } from "@/lib/studio/trips";
import type { StudioSessionLike } from "@/lib/studio/session";

export interface TripsListProps {
  session: StudioSessionLike;
  podRoot: string;
}

/** What a row needs to publish: the full trip (not the list summary) and the
 *  ETag it was read at. `null` means the Pod answered with no ETag header —
 *  see ./notes.md#a-null-etag-blocks-publishing-and-is-never-coerced. */
type FullTrip = { trip: Trip; etag: string | null };

export default function TripsList({ session, podRoot }: TripsListProps) {
  const listing = useStudioTrips({ session, podRoot });
  const [full, setFull] = useState<Map<string, FullTrip> | null>(null);
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set());
  const [kept, setKept] = useState(false);

  // Phase 2: each trip's full document + current ETag, which publishing
  // needs and the summary list does not carry.
  // ./notes.md#the-two-phase-load-and-why-it-is-not-one
  useEffect(() => {
    // Not reset to null on a non-ready listing: every branch that reads
    // `full` is itself gated on `listing.status === "ready"`, so stale data
    // here is simply never rendered.
    if (listing.status !== "ready") return;
    let live = true;
    Promise.all(
      listing.trips.map(async (row) => {
        const read = await readTripWithEtag(tripUrl(podRoot, row.slug), { fetch: session.fetch });
        return [row.slug, read] as const;
      }),
    ).then((entries) => {
      if (!live) return;
      const map = new Map<string, FullTrip>();
      for (const [slug, read] of entries) {
        // Never coerced: a null ETag stays null, and PublishAction below
        // refuses to mount on one rather than sending `If-Match: ""`.
        if (read.ok) map.set(slug, { trip: read.value.trip, etag: read.value.etag });
      }
      setFull(map);
    });
    return () => {
      live = false;
    };
    // `listing` is a fresh object each render; its own trips/status are what
    // this effect actually depends on, alongside the session and root.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing.status, podRoot, session]);

  if (listing.status === "pending") {
    return <p className="text-muted-foreground">{"Looking for your trips…"}</p>;
  }
  if (listing.status === "failed") {
    return (
      <p role="alert">
        {"Your trips could not be read. "}
        {describePodError(listing.error)}
      </p>
    );
  }
  if (full === null) {
    return <p className="text-muted-foreground">{"Looking for your trips…"}</p>;
  }

  return (
    <section>
      <p className="mb-4">
        <Link href="/studio/trips/new">{"New trip"}</Link>
      </p>
      <Skipped skipped={listing.skipped} />
      {kept && <p className="mb-4 text-muted-foreground">{MEDIA_KEPT}</p>}
      <ul>
        {listing.trips
          .filter((row) => !deleted.has(row.slug))
          .map((row) => (
            <TripRow
              key={row.slug}
              row={row}
              full={full.get(row.slug)}
              session={session}
              podRoot={podRoot}
              onDeleted={(mediaKept) => {
                setDeleted((prev) => new Set(prev).add(row.slug));
                if (mediaKept) setKept(true);
              }}
            />
          ))}
      </ul>
    </section>
  );
}

function TripRow({
  row,
  full,
  session,
  podRoot,
  onDeleted,
}: {
  row: StudioTripRow;
  full: FullTrip | undefined;
  session: StudioSessionLike;
  podRoot: string;
  onDeleted: (mediaKept: boolean) => void;
}) {
  return (
    <li className="border-b border-hairline py-3">
      <p>
        <Link href={`/studio/trips/${row.slug}`}>{row.name}</Link>
        {" — "}
        <span>{row.status === "published" ? "Published" : "Draft"}</span>
        {" — "}
        <span>{`${row.entryCount} ${row.entryCount === 1 ? "entry" : "entries"}`}</span>
      </p>
      {full !== undefined &&
        (full.etag === null ? (
          // Never a manufactured "" precondition — see
          // ./notes.md#a-null-etag-blocks-publishing-and-is-never-coerced.
          <p className="mt-1 text-muted-foreground">
            {"This trip's version could not be confirmed. Reload to publish."}
          </p>
        ) : (
          <PublishAction
            session={session}
            podRoot={podRoot}
            full={{ trip: full.trip, etag: full.etag }}
          />
        ))}
      <DeleteAction row={row} session={session} podRoot={podRoot} onDeleted={onDeleted} />
    </li>
  );
}

const MEDIA_KEPT = "Deleted. Some photos were kept because part of your Pod could not be read.";

/** Delete behind a confirm dialog. The dialog sits outside the row's `<p>`;
 *  the row stays on failure so the owner can run it again. */
function DeleteAction({
  row,
  session,
  podRoot,
  onDeleted,
}: {
  row: StudioTripRow;
  session: StudioSessionLike;
  podRoot: string;
  onDeleted: (mediaKept: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = row.entryCount;

  async function run() {
    setOpen(false);
    setPending(true);
    setError(null);
    const report: DeleteReport = await deleteTrip({
      fetch: session.fetch,
      podRoot,
      tripSlug: row.slug,
      revalidate: revalidatePublicSite,
    });
    if (report.failed) {
      setPending(false);
      setError(
        `Delete stopped at ${report.failed.step}: ${describePodError(report.failed.error)}. Run it again to finish.`,
      );
      return;
    }
    const webId = session.info.webId;
    for (const scope of report.deletedEntries) {
      if (!webId) break;
      try {
        clearDraft(localStorage, { webId, scope });
      } catch {
        // Blocked storage: the draft is orphaned, nothing else is wrong.
      }
    }
    onDeleted(report.mediaKept);
  }

  return (
    <>
      <p className="mt-1">
        <button
          type="button"
          disabled={pending}
          onClick={() => setOpen(true)}
          className="cursor-pointer border border-hairline bg-surface px-2 py-1 hover:bg-hairline"
        >
          {"Delete"}
        </button>
        {error !== null && <span role="alert">{` ${error}`}</span>}
      </p>
      {open && (
        <ConfirmDialog
          open
          message={`Delete "${row.name}", its ${n} ${n === 1 ? "entry" : "entries"} and their photos?`}
          confirmLabel="Delete"
          onConfirm={() => void run()}
          onCancel={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** The one control that goes through `usePublish` — the wiring this stage
 *  exists to prove, not a fresh call to `publishTrip` of its own. Only ever
 *  mounted with a CONFIRMED etag — see ./notes.md#a-null-etag-blocks-publishing-and-is-never-coerced. */
function PublishAction({
  session,
  podRoot,
  full,
}: {
  session: StudioSessionLike;
  podRoot: string;
  full: { trip: Trip; etag: string };
}) {
  const isPublished = full.trip.status === "published";
  const { pending, error, publish, unpublish } = usePublish({
    session,
    target: { kind: "trip", trip: full.trip, podRoot, etag: full.etag },
  });

  return (
    <p className="mt-1">
      <button
        type="button"
        disabled={pending}
        onClick={() => void (isPublished ? unpublish() : publish())}
        className="cursor-pointer border border-hairline bg-surface px-2 py-1 hover:bg-hairline"
      >
        {isPublished ? "Take offline" : "Publish"}
      </button>
      {error !== null && <span role="alert">{` ${error}`}</span>}
    </p>
  );
}

/** Mirrors `studio-shell.tsx`'s own `Skipped` — a trip the studio could not
 *  read is one the owner cannot write into, and silence leaves them
 *  wondering where it went. */
function Skipped({ skipped }: { skipped: StudioTripListing["skipped"] }) {
  if (skipped.length === 0) return null;
  return (
    <section className="mt-4 border border-hairline p-4">
      <h2 className="text-lg">{"Some trips could not be read"}</h2>
      <ul className="mt-2">
        {skipped.map((skip) => (
          <li key={skip.url} className="text-muted-foreground">
            {`${skip.url} — ${skip.reason}`}
          </li>
        ))}
      </ul>
    </section>
  );
}
