"use client";

/**
 * The studio's entry editor: one form, and §10's write sequence behind it. IT
 * IMPORTS NO VALUE FROM THE AUTH LIBRARY AND READS NO CONFIG. IT NEVER PUTs —
 * that is `lib/pod/save-entry.ts`'s. §9's FUZZ HAPPENS HERE, before the `Entry`
 * exists. ./notes.md#what-the-editor-is-not-allowed-to-do
 */

import { BUTTON } from "./field";
import DraftBanner, { HOLD_REASON_ID } from "./draft-banner";
import { draftTextOf, useEntryDraft } from "@/hooks/studio/use-entry-draft";
import { useEntryForm } from "@/hooks/studio/use-entry-form";
import { useEntrySave } from "@/hooks/studio/use-entry-save";
import { usePhotoPipeline } from "@/hooks/studio/use-photo-pipeline";
import { useSettingsGate } from "@/hooks/studio/use-settings-gate";
import { UNCONFIRMED, usePublish } from "@/hooks/studio/use-publish";
import type { PublishWrite } from "@/hooks/studio/use-publish";
import { readEntryWithEtag } from "@/lib/pod/read";
import { describe as describePodError } from "@/lib/pod/result";
import { saveEntry } from "@/lib/pod/save-entry";
import { revalidatePublicSite } from "@/lib/studio/revalidate";
import IdentityFields from "./fields/identity-fields";
import WhenFields from "./fields/when-fields";
import WhereFields from "./fields/where-fields";
import SectionsField from "./fields/sections-field";
import ClassificationFields from "./fields/classification-fields";
import type { Pipeline } from "@/lib/media/pipeline";
import type { Entry, Status as EntryStatus } from "@/lib/pod/schema";
import type { Draft, StorageLike } from "@/lib/studio/drafts";
import type { StudioSessionLike } from "@/lib/studio/session";

/* ═══════════════════════════════════════════════════════════════════ props ══ */

/** One trip the owner may write into, resolved by whoever knows where the Pod
 *  is. The container and index URLs are passed rather than derived here: this
 *  component reads no config, and §4's layout is the read layer's to know. */
export interface EditorTrip {
  /** `<…/trip.ttl#it>` — what `dy:trip` points at. */
  iri: string;
  slug: string;
  /** What the owner picks from the list. */
  name: string;
  /** `<…/entries.ttl>`, the trip's index resource (§7.4). */
  indexUrl: string;
  /** `<…/entries/>`, where the entry resource goes. */
  entriesContainer: string;
  /** `dy:status` of the TRIP, not of the entry. Rendered, because a picker that
   *  shows a draft trip and a published one identically invites the one mistake
   *  the editor cannot undo: ./notes.md#the-trips-own-status-is-rendered */
  status?: EntryStatus;
}

export interface EntryEditorProps {
  /** Injected, never constructed here. Its `fetch` is the only authenticated
   *  one in the browser, and every Pod request below goes through it. */
  session: StudioSessionLike;
  trips: EditorTrip[];
  /** `/travel/settings/privacy.ttl` (§7.6), GIVEN rather than derived, and
   *  REQUIRED: optional would fail closed for ever with nothing red anywhere.
   *  A URL and not the settings, because THE READ FAILING IS THE CASE THAT
   *  MATTERS: ./notes.md#settingsurl-and-podroot-are-required-props */
  settingsUrl: string;
  /** The Pod's storage root, where `travel/media/` hangs (§4). REQUIRED, and a
   *  prop, for `settingsUrl`'s reasons:
   *  ./notes.md#settingsurl-and-podroot-are-required-props */
  podRoot: string;
  /** The resize/EXIF pipeline, injected so a test can supply output it knows
   *  byte for byte. OWNERSHIP FOLLOWS CREATION — `dispose()` is not a cancel:
   *  ./notes.md#the-pipeline-is-injected-and-ownership-follows-creation */
  pipeline?: Pipeline;
  /**
   * Absent means CREATE. Present means EDIT, and `etag` is the one from THE
   * READ THAT PRODUCED THIS STATE (§10) — `null` when the server sent none,
   * which is a state this editor refuses to save over rather than papering
   * over with a blind PUT.
   */
  initial?: { entry: Entry; etag: string | null };
  /** Where in-progress text is kept between visits; the browser's own by
   *  default. Injected so Safari's zero-quota throw can be scripted:
   *  ./notes.md#storage-is-injected-so-the-failure-can-be-scripted */
  storage?: StorageLike;
  /** `dy:status` of the entry's OWN TRIP — GIVEN, like `EditorTrip.status`,
   *  and not derived from `trips[]`: ./notes.md#tripstatus-is-given-not-derived */
  tripStatus?: EntryStatus;
}

/* ════════════════════════════════════════════════════════════════ the form ══ */

/** Composition, and the page's own frame. 198 code lines against the 200 bound,
 *  which is why the `max-lines-per-function` exemption is gone:
 *  ./notes.md#the-exemption-went-because-the-directive-became-unused
 *  What the 198 are, and why they stay over the 130 tendency rather than being
 *  forced under it: ./notes.md#what-the-186-are-and-why-they-stay */
export default function EntryEditor({
  session,
  trips,
  settingsUrl,
  podRoot,
  pipeline,
  initial,
  storage,
  tripStatus,
}: EntryEditorProps) {
  const existing = initial?.entry;

  /** THE TWENTY VALUES THE FORM IS, as one reducer, with every seeding decision
   *  in `initialEntryFormState`: ./state/notes.md#guard-inside-the-transition
   *  NOT DESTRUCTURED ANY MORE: hooks/studio/notes.md#the-seventeen-names-came-back-together */
  const tripIris = trips.map((choice) => choice.iri);
  const form = useEntryForm({ existing, tripIris });
  const values = form.values;

  /** WHAT §7.6 DECIDED, and everything downstream of it, read on mount:
   *  hooks/studio/notes.md#the-gate-is-read-on-mount-and-never-again. `form.set` is
   *  memoised with `[]`, which is what keeps `onDefaultPrecision` out of the
   *  read effect's dependency loop — same file, #why-the-seed-is-built-outside-the-render-callback */
  const gate = useSettingsGate({
    settingsUrl,
    session,
    precision: values.precision,
    onDefaultPrecision: form.set.precision,
  });

  /** The fifteen fields the FORM holds, projected out of the reducer's state.
   *  ONE construction, spent by both the draft and the save: two of them is how
   *  `settleDraft`'s two answers drift. */
  const text = draftTextOf(form.values);

  /* ────────────────────────────────────────────────────────── §10's save ── */

  /** The four steps, the six things they can leave to say, and the three values
   *  that make the next save an update. `settle` arrives at the submit handler:
   *  hooks/studio/notes.md#the-save-and-the-draft-meet-at-the-submit-handler */
  const { target, addressFixed, outcome, saving, save, storedStatus, adopt } = useEntrySave({
    session,
    trips,
    initial,
    values: form.values,
    text,
    fuzzed: gate.fuzzed,
    podRoot,
    onPruned: form.prunedPhotos,
    onStatusAdopted: form.set.status,
  });

  /** THE PUBLISH CONTROL's own trip, found the same way `useEntrySave` finds
   *  it: ./notes.md#the-publish-control-reads-existing-not-the-live-draft */
  const trip = trips.find((choice) => choice.iri === values.tripIri);

  /* ────────────────────────────────────────────────────── the local draft ── */

  /** What the browser kept, the debounce that keeps it, and the settle that
   *  stops it being a trap. `entryUrl` is `target`'s, which is the thing that
   *  moves: hooks/studio/notes.md#the-scope-follows-the-target-and-that-was-once-argued-backwards */
  const { offered, storageRefused, markTouched, settleDraft, discard, clearOffer } = useEntryDraft({
    storage,
    webId: session.info.webId,
    entryUrl: target?.url,
    text,
  });

  /* ─────────────────────────────────────────────────── the photo pipeline ── */

  /** Process, upload, hold a `Photo` — never the `File` — and then offer §11.3's
   *  coordinate and §11.5's two time halves. hooks/studio/use-photo-pipeline.ts */
  const { attachAll } = usePhotoPipeline({
    session,
    podRoot,
    pipeline,
    coordinatesLive: gate.coordinatesLive,
    markTouched,
    sections: values.sections,
    form,
  });

  /**
   * The owner accepting the draft. It fills the fields that are TEXT and stops
   * there: `target`, `provenance` and the ETag are untouched, because a restored
   * draft must not resurrect a precondition. What conditions the next write is
   * still the ETag from the read that produced this state (§10).
   */
  function restore(draft: Draft) {
    /* THIRTEEN SETTERS AND A CREDIT CALL, AS ONE ACTION. Their whole argument
       travelled to `applyRestore`, and the ordering hazard that made this the
       reducer's first justification travelled with it (spec §5). What the
       transition cannot read, it is given: */
    form.restore(draft, { addressFixed, tripIris, presetPrecision: gate.presetPrecision });
    // Restored once. Leaving the banner up invites a second click that would
    // overwrite whatever the owner typed after the first.
    clearOffer();
  }

  return (
    <section className="mt-8 border-t border-hairline pt-6">
      <h2 className="text-xl">{initial === undefined ? "New entry" : "Edit entry"}</h2>

      {/* EDIT ONLY — nothing to publish before the entry has ever reached the
          Pod. A null ETag blocks it with a reason, never coerced into
          `If-Match: ""`: ./notes.md#the-publish-control-reads-existing-not-the-live-draft */}
      {existing !== undefined &&
        (target === null ? (
          <p className="mt-2 text-muted-foreground">{UNCONFIRMED("entry")}</p>
        ) : (
          <PublishEntryControl
            session={session}
            url={target.url}
            confirmed={target.etag !== null}
            isPublished={storedStatus === "published"}
            trip={trip}
            tripStatus={tripStatus}
            onWritten={adopt}
          />
        ))}

      {/* WHETHER THERE IS AN OFFER AT ALL IS ASKED HERE, once: the same answer
          holds the fieldset below and describes the Save button, which is why
          the banner takes a non-null `Draft`.
          ./draft-banner/notes.md#what-travelled-and-what-did-not */}
      {offered !== null && (
        <DraftBanner offered={offered} onRestore={() => restore(offered)} onDiscard={discard} />
      )}

      <form
        className="mt-4"
        /* ONE PLACE THAT MARKS THE FORM AS TOUCHED, since React delivers
           `onChange` to ancestors. `restore()` deliberately does NOT come
           through here: ./notes.md#one-place-marks-the-form-as-touched */
        onChange={markTouched}
        onSubmit={(event) => {
          // Prevented, so jsdom and the browser both stay on this page and the
          // save is this component's to run.
          event.preventDefault();
          void save(settleDraft);
        }}
      >
        {/* HELD WHILE A DRAFT IS OFFERED — one storage slot. A `<fieldset disabled>`
            AND NOT A GUARD IN `onChange` OR IN THE AUTOSAVE: both of those lose the
            text silently. THE SAVE BUTTON IS IN HERE TOO:
            ./notes.md#held-while-a-draft-is-offered */}
        <fieldset disabled={offered !== null} className="grid min-w-0 gap-4">
          <IdentityFields
            trips={trips}
            tripIri={values.tripIri}
            onTripChange={form.set.tripIri}
            addressFixed={addressFixed}
            slug={values.slug}
            onSlugChange={form.set.slug}
            headline={values.headline}
            onHeadlineChange={form.set.headline}
          />

          <SectionsField
            sections={values.sections}
            onTextChange={form.setSectionText}
            onAdd={form.addSection}
            onRemove={form.removeSection}
            onMove={form.moveSection}
            onPicked={attachAll}
            busy={saving}
            /* A click is not a form `change`, so these two arm the autosave
               themselves, as a field edit does through `onChange`. */
            onRemovePhoto={(sectionId, key) => {
              form.removePhoto(sectionId, key);
              markTouched();
            }}
            onMovePhoto={(sectionId, key, dir) => {
              form.movePhoto(sectionId, key, dir);
              markTouched();
            }}
          />

          <WhenFields
            occurred={values.occurred}
            onOccurredChange={form.set.occurred}
            occurredSource={form.sources.occurred}
            offset={values.offset}
            onOffsetChange={form.set.offset}
            offsetOptions={form.offsetOptions}
            offsetGuess={values.offsetGuess}
            offsetSource={form.sources.offset}
          />

          <WhereFields
            placeName={values.placeName}
            onPlaceNameChange={form.set.placeName}
            locality={values.locality}
            onLocalityChange={form.set.locality}
            country={values.country}
            onCountryChange={form.set.country}
            lat={values.lat}
            onLatChange={form.set.lat}
            long={values.long}
            onLongChange={form.set.long}
            precision={values.precision}
            onPrecisionChange={form.set.precision}
            precisionOptions={gate.precisionOptions}
            coordinatesLive={gate.coordinatesLive}
            coordinateNote={gate.coordinateNote}
            settingsDetail={gate.settingsDetail}
            coordinateSource={form.sources.coordinate}
            hasStoredCoordinate={existing?.place?.geo !== undefined}
          />

          <ClassificationFields
            tagsText={values.tagsText}
            onTagsTextChange={form.set.tagsText}
            mode={values.mode}
            onModeChange={form.set.mode}
            status={values.status}
            onStatusChange={form.set.status}
          />

          {/* THE SEVENTEENTH CONTROL, HELD BY THE SAME ATTRIBUTE: one unheld click
              on an EDIT deletes the draft that survived the crash. `saving` and
              `aria-busy` COMPOSE WITH THE FIELDSET RATHER THAN REPLACE IT:
              ./notes.md#the-save-button-is-the-seventeenth-control */}
          <div>
            {/* THE REASON IS ON THE BUTTON, NOT ON THE FIELDSET, AND MUST NOT BE
                TIDIED UPWARD: nothing propagates a group's description to its
                members. CONDITIONAL BOTH WAYS, and NO TEST CATCHES THE
                UNCONDITIONAL SPELLING:
                ./notes.md#the-reason-is-on-the-button-not-on-the-fieldset */}
            <button
              type="submit"
              disabled={saving}
              aria-busy={saving}
              aria-describedby={offered === null ? undefined : HOLD_REASON_ID}
              className={BUTTON}
            >
              {"Save entry"}
            </button>
          </div>
        </fieldset>
      </form>

      {/* `role="note"`, WHICH IS NEITHER `status` NOR `alert` AND MUST NOT BECOME
          ONE — those two belong to the save, and this changes nothing about the
          Pod: ./notes.md#the-storage-note-is-a-note-not-a-status-or-an-alert */}
      {storageRefused && (
        <p role="note" className="mt-6 text-sm text-muted-foreground">
          {"This browser is not keeping a local copy of what you type — private browsing, or " +
            "storage that is full or switched off. Saving to your Pod is unaffected, but " +
            "anything you have not saved will not survive closing this tab."}
        </p>
      )}

      {/* `status` for news, `alert` for a decision. THE TECHNICAL DETAIL IS
          DELIBERATELY OUTSIDE THE ANNOUNCED REGION — measured: inside it, keying
          the message off `recovery` alone passed the test meant to catch it.
          ./notes.md#the-outcome-region-and-why-the-detail-sits-outside-it */}
      {outcome !== null &&
        (outcome.tone === "ok" ? (
          <p role="status" className="mt-6">
            {outcome.text}
          </p>
        ) : (
          <>
            <p role="alert" className="mt-6">
              {outcome.text}
            </p>
            {outcome.detail !== undefined && (
              <p className="mt-2 text-sm text-muted-foreground">{outcome.detail}</p>
            )}
          </>
        ))}
    </section>
  );
}

/** Transplanted from `entries-list.tsx`'s own `PublishEntryAction`, for the
 *  standalone entry route that has no entries list around it to hold one.
 *  ./notes.md#the-publish-control-reads-existing-not-the-live-draft */
function PublishEntryControl({
  session,
  url,
  confirmed,
  isPublished,
  trip,
  tripStatus,
  onWritten,
}: {
  session: StudioSessionLike;
  url: string;
  confirmed: boolean;
  isPublished: boolean;
  trip: EditorTrip | undefined;
  tripStatus: EntryStatus | undefined;
  onWritten: (status: EntryStatus, etag: string | null) => void;
}) {
  /** RE-READ, THEN FLIP — fix round 1, Finding #1: flipping the mount-time body
   *  would revert any Save made since. The new ETag goes back via `onWritten`.
   *  ./notes.md#the-publish-control-reads-existing-not-the-live-draft */
  async function write(next: EntryStatus): Promise<PublishWrite> {
    if (trip === undefined) return { ok: false, error: "This entry's trip could not be found." };
    const fresh = await readEntryWithEtag(url, { fetch: session.fetch });
    if (!fresh.ok) return { ok: false, error: describePodError(fresh.error) };
    if (fresh.value.etag === null) return { ok: false, error: UNCONFIRMED("entry") };
    const report = await saveEntry({
      fetch: session.fetch,
      entry: { ...fresh.value.entry, status: next },
      precondition: { etag: fresh.value.etag },
      indexUrl: trip.indexUrl,
      tripIri: trip.iri,
      tripSlug: trip.slug,
      revalidate: revalidatePublicSite,
      webId: session.info.webId,
      tripStatus,
    });
    const written = report.completed.includes("entry") ? { etag: report.etag ?? null } : undefined;
    return report.failed
      ? { ok: false, error: describePodError(report.failed.error), written }
      : { ok: true, written };
  }

  const { pending, error, canPublish, reason, publish, unpublish } = usePublish({
    session,
    target: { kind: "entry", tripStatus, write },
    onWritten,
  });
  const disabled = pending || (!isPublished && !canPublish);

  return (
    <p className="mt-2">
      {/* Tagless: guidance instead of the button, but the alert below survives. */}
      {confirmed ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => void (isPublished ? unpublish() : publish())}
          className="cursor-pointer border border-hairline bg-surface px-2 py-1 hover:bg-hairline"
        >
          {isPublished ? "Take offline" : "Publish"}
        </button>
      ) : (
        <span className="text-muted-foreground">{UNCONFIRMED("entry")}</span>
      )}
      {confirmed && !isPublished && reason !== null && (
        <span className="ml-2 text-muted-foreground">{reason}</span>
      )}
      {error !== null && <span role="alert">{` ${error}`}</span>}
    </p>
  );
}
