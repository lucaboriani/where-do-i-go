/**
 * §10's steps as the trip editor spends them: the name+slug pre-flight, the
 * `Trip` this form assembles, and the two facts that make a SECOND save an
 * update rather than a first. Mirrors `use-entry-save.ts`, scaled down: a
 * trip has no draft, no sections, no fuzzed geometry.
 */

import { useState } from "react";
import { describe } from "@/lib/pod/result";
import { tripUrl } from "@/lib/pod/read";
import { publishTrip, saveTrip, unpublishTrip } from "@/lib/pod/save-trip";
import { revalidatePublicSite } from "@/lib/studio/revalidate";
import { SCHEMA_VERSION } from "@/lib/vocab";
import type { PublishTripReport, SaveTripReport } from "@/lib/pod/save-trip";
import type { Status, Trip } from "@/lib/pod/schema";
import type { StudioSessionLike } from "@/lib/studio/session";
import type { TripFormState } from "./use-trip-form";

const LANGUAGE = "en";

/** `dy:tag` is a token, not prose — comma-separated in, trimmed, untagged. */
const parseTags = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

export type TripSaveTarget = { url: string; etag: string | null };
export type TripSaveOutcome = { tone: "ok" | "problem"; text: string; detail?: string };

export interface TripSaveSeed {
  session: StudioSessionLike;
  podRoot: string;
  /** Absent means CREATE. Present means EDIT, from the read that produced
   *  this state — `null` when the server sent no ETag. */
  initial?: { trip: Trip; etag: string | null };
  values: TripFormState;
}

export interface TripSave {
  target: TripSaveTarget | null;
  addressFixed: boolean;
  outcome: TripSaveOutcome | null;
  saving: boolean;
  saved: Trip | null;
  save: () => Promise<void>;
}

/**
 * A create's 412 IS "the slug is already taken"; an update's 412 IS "stale,
 * reload" — the same collision code, two different situations, told apart
 * only by whether this SAVE started with a target (§10, save-trip.ts).
 */
function announce(report: SaveTripReport, creating: boolean): TripSaveOutcome {
  const failure = report.failed;
  if (failure === undefined) {
    return {
      tone: "ok",
      text: creating ? "Saved. The trip is on your Pod." : "Saved. Your changes are on your Pod.",
    };
  }

  const detail = describe(failure.error);
  const is412 = failure.error.kind === "http" && failure.error.status === 412;

  if (failure.step === "trip" && is412) {
    return creating
      ? {
          tone: "problem",
          text:
            "Refused: this slug is already taken by another trip on your Pod. Pick a different " +
            "slug and save again.",
          detail,
        }
      : {
          tone: "problem",
          text:
            "Refused: what is on your Pod at this address is no longer what you started from — " +
            "it changed elsewhere, or in another tab. Reload the trip to see the newer version, " +
            "then apply your change to that.",
          detail,
        };
  }

  switch (failure.step) {
    case "container":
      return {
        tone: "problem",
        text:
          "The trip's container could not be created, so nothing was saved. Everything you " +
          "typed is still on this screen — try again.",
        detail,
      };
    case "trip":
      return {
        tone: "problem",
        text:
          "The trip did not reach your Pod, and nothing there changed. Everything you typed " +
          "is still on this screen — try again.",
        detail,
      };
    case "index":
      return {
        tone: "problem",
        text:
          "The trip is on your Pod, but its entries index could not be created, so entries " +
          "cannot be listed yet.",
        detail,
      };
    case "entriesContainer":
      return {
        tone: "problem",
        text: "The trip is on your Pod, but the folder for its entries could not be created.",
        detail,
      };
    case "revalidate":
      return {
        tone: "problem",
        text:
          "The trip is saved on your Pod. Only the public site's cache could not be cleared, " +
          "so visitors may see the previous version for a few minutes.",
        detail,
      };
  }
}

/** A status change's outcome; the step says how much of it landed. */
function announcePublish(report: PublishTripReport, status: Status): TripSaveOutcome {
  const failure = report.failed;
  if (failure === undefined) {
    return { tone: "ok", text: status === "published" ? "Published." : "Moved to drafts." };
  }
  const detail = describe(failure.error);
  // Unpublish revokes first, so a failure at any step may leave it part-way.
  const unpublishing = status === "draft" && failure.step !== "revalidate";
  if (unpublishing && (failure.step !== "trip" || report.completed.includes("acl"))) {
    if (failure.step === "trip" && report.recovery === "refetch") {
      return {
        tone: "problem",
        text:
          "Unpublishing did not finish, and the trip changed on your Pod since you opened it. " +
          "Reload the trip, then save it as a draft to complete it.",
        detail,
      };
    }
    return {
      tone: "problem",
      text:
        "Unpublishing did not finish: parts of the trip may already be private, but it is not " +
        "fully moved to drafts. Save it as a draft again to complete it.",
      detail,
    };
  }
  switch (failure.step) {
    case "trip":
      return {
        tone: "problem",
        text: "The change did not reach your Pod, and nothing there changed. Try again.",
        detail,
      };
    case "acl":
    case "diary":
      return {
        tone: "problem",
        text:
          "The trip is saved, but its visibility did not finish changing. Save with the same " +
          "status — publish again — to complete it.",
        detail,
      };
    case "revalidate":
      return {
        tone: "problem",
        text: "The trip is saved and its status changed. The public site will update shortly.",
        detail,
      };
  }
}

export function useTripSave({ session, podRoot, initial, values }: TripSaveSeed): TripSave {
  const existing = initial?.trip;
  const [target, setTarget] = useState<TripSaveTarget | null>(
    initial === undefined ? null : { url: tripUrl(podRoot, initial.trip.slug), etag: initial.etag },
  );
  const [storedStatus, setStoredStatus] = useState<Status>(initial?.trip.status ?? "draft");
  const [unfinished, setUnfinished] = useState(false);
  const [saved, setSaved] = useState<Trip | null>(null);
  const [outcome, setOutcome] = useState<TripSaveOutcome | null>(null);
  const [saving, setSaving] = useState(false);
  const addressFixed = target !== null;

  async function save() {
    setOutcome(null);

    const missing = [
      values.name.trim() === "" ? "a name" : null,
      values.slug.trim() === "" ? "a slug" : null,
    ].filter((what): what is string => what !== null);
    if (missing.length > 0) {
      setOutcome({
        tone: "problem",
        text: `This trip needs ${missing.join(", ")} before it can be saved. Nothing has been sent to your Pod.`,
      });
      return;
    }

    let etag: string | undefined;
    if (target !== null) {
      if (target.etag === null) {
        setOutcome({
          tone: "problem",
          text:
            "This trip is on your Pod, but your Pod did not return a version tag for the last " +
            "write, so there is nothing to condition the next one on. Reload the trip before " +
            "editing it further: saving without a precondition would silently overwrite " +
            "whatever is there now.",
        });
        return;
      }
      etag = target.etag;
    }
    const creating = target === null;

    const language = existing?.name.language ?? LANGUAGE;
    const trimmedSlug = values.slug.trim();
    const trip: Trip = {
      iri: existing?.iri ?? `${tripUrl(podRoot, trimmedSlug)}#it`,
      slug: trimmedSlug,
      status: creating ? "draft" : values.status,
      schemaVersion: SCHEMA_VERSION,
      name: { value: values.name.trim(), language },
      description:
        values.description.trim() === ""
          ? undefined
          : {
              value: values.description.trim(),
              language: existing?.description?.language ?? language,
            },
      startDate: values.startDate === "" ? undefined : values.startDate,
      endDate: values.endDate === "" ? undefined : values.endDate,
      index: existing?.index,
      coverImage: values.coverImage === "" ? undefined : values.coverImage,
      track: existing?.track,
      tags: parseTags(values.tagsText),
      origin: existing?.origin,
      created: existing?.created,
      creator: existing?.creator,
      modified: existing?.modified,
    };

    const webId = session.info.webId;
    const changingStatus = etag !== undefined && (unfinished || trip.status !== storedStatus);
    if (changingStatus && !webId) {
      setOutcome({ tone: "problem", text: "Sign in again: your WebID is unknown." });
      return;
    }

    setSaving(true);
    let report: SaveTripReport | PublishTripReport;
    let message: () => TripSaveOutcome;
    try {
      // The visitor's own authenticated fetch, never the ambient one
      // (invariant 4): a trip PUT is a write, and anonymously it is a 401.
      const base = { fetch: session.fetch, trip, podRoot, revalidate: revalidatePublicSite };
      if (etag !== undefined && changingStatus && webId) {
        const run = trip.status === "published" ? publishTrip : unpublishTrip;
        const done = await run({ ...base, etag, webId });
        report = done;
        message = () => announcePublish(done, trip.status);
      } else {
        const done =
          etag !== undefined
            ? await saveTrip({ ...base, etag, storedStatus, webId })
            : await saveTrip({ ...base, webId });
        report = done;
        message = () => announce(done, creating);
      }
    } catch (cause) {
      setOutcome({
        tone: "problem",
        text:
          "The save stopped unexpectedly, so what reached your Pod is unknown. Reload the trip " +
          "to see what is there before saving again.",
        detail: cause instanceof Error ? cause.message : String(cause),
      });
      return;
    } finally {
      setSaving(false);
    }

    // The resource exists from the moment step "trip" succeeds, whatever
    // happened after it — so the next save is an update, with its ETag.
    const step = report.failed?.step;
    const completed: readonly string[] = report.completed;
    const revokedOnly = step === "trip" && completed.includes("acl");
    const unfinishedNow = changingStatus && (step === "acl" || step === "diary" || revokedOnly);
    // A part-way status change routes the next save through publish/unpublish, even with trip.ttl unwritten.
    if (unfinishedNow) setUnfinished(true);
    if (report.completed.includes("trip")) {
      setTarget({ url: report.tripUrl, etag: report.etag ?? null });
      if (!unfinishedNow) {
        setUnfinished(false);
        setStoredStatus(trip.status);
      }
      setSaved(trip);
    }
    setOutcome(message());
  }

  return { target, addressFixed, outcome, saving, saved, save };
}
