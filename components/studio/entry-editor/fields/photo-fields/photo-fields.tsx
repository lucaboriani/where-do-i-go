/**
 * The picker, and one row per picked file in each of the four states it passes
 * through. Presentational — the pipeline, the uploads and the slot list itself
 * are the editor's. ./notes.md#props-only
 */

import Field, { BUTTON, CONTROL } from "../../field";
import type { PhotoSlot } from "../../state/actions";

export interface PhotoFieldsProps {
  /** This group's own id — unique per section, so `<label htmlFor>` and the
   *  hint's `${id}-hint` do not collide once more than one group is on a page:
   *  ./notes.md#id-is-a-prop-now */
  id: string;
  /** One row each, in the order they were picked. */
  slots: readonly PhotoSlot[];
  /** The visible half of the per-section photo cap (Stage 3a Task 3) — the reducer and
   *  the pipeline are the other two, so this is UX rather than the guarantee. */
  disabled?: boolean;
  /**
   * Every file from ONE pick, in the order the picker delivered them. The input
   * is `multiple`, so this is a list rather than a file: the editor starts them
   * all at once and `lib/media/pipeline.ts` serialises the decodes.
   */
  onPicked: (files: readonly File[]) => void;
  /** Remove a ready or failed row; move a ready row past its ready neighbour. */
  onRemove: (key: string) => void;
  onMove: (key: string, dir: "left" | "right") => void;
  /** A save is running: every row button and the picker hold still. */
  busy: boolean;
}

/** One row's three buttons. Names are visible text plus an `sr-only` span —
 *  never `aria-label`: ./notes.md#the-row-buttons-are-named-by-text */
function RowButtons({
  slot,
  slots,
  busy,
  onRemove,
  onMove,
}: {
  slot: PhotoSlot;
  slots: readonly PhotoSlot[];
  busy: boolean;
  onRemove: (key: string) => void;
  onMove: (key: string, dir: "left" | "right") => void;
}) {
  const ready = slots.filter((s) => s.state === "ready").map((s) => s.key);
  const at = ready.indexOf(slot.key);
  const name = <span className="sr-only">{`photo ${slot.name}`}</span>;
  return (
    <div className="flex gap-2">
      <button
        type="button"
        className={BUTTON}
        disabled={busy || (slot.state !== "ready" && slot.state !== "failed")}
        onClick={() => onRemove(slot.key)}
      >
        {"Remove "}
        {name}
      </button>
      <button
        type="button"
        className={BUTTON}
        disabled={busy || at <= 0}
        onClick={() => onMove(slot.key, "left")}
      >
        {"Move "}
        {name}
        {" left"}
      </button>
      <button
        type="button"
        className={BUTTON}
        disabled={busy || at === -1 || at === ready.length - 1}
        onClick={() => onMove(slot.key, "right")}
      >
        {"Move "}
        {name}
        {" right"}
      </button>
    </div>
  );
}

export default function PhotoFields({
  id,
  slots,
  disabled = false,
  onPicked,
  onRemove,
  onMove,
  busy,
}: PhotoFieldsProps) {
  return (
    <>
      {/* THE PICKER, AND IT UPLOADS AS SOON AS SOMETHING IS PICKED — the bytes
          are on the Pod before Save is pressed. NO `aria-label` ANYWHERE IN THIS
          BLOCK: ./notes.md#the-picker-uploads-as-soon-as-something-is-picked */}
      <Field
        id={id}
        label="Photos"
        hint="Resized in this browser, stripped of their location and their camera metadata, and uploaded to your Pod as soon as you pick them."
      >
        <input
          id={id}
          name={id}
          type="file"
          accept="image/*"
          multiple
          disabled={disabled || busy}
          className={CONTROL}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            // CLEARED, so picking the same file again is another `change` rather
            // than silence: ./notes.md#the-picker-uploads-as-soon-as-something-is-picked
            event.target.value = "";
            onPicked(picked);
          }}
        />
      </Field>

      {/* WHAT EACH PICKED FILE IS DOING, ANNOUNCED STRUCTURALLY — `status` for
          progress, `alert` for a failure, and A PLAIN `<ul>` WITH NO NAMED REGION
          AROUND IT: ./notes.md#what-each-picked-file-is-doing-announced-structurally */}
      {slots.length > 0 && (
        <ul className="grid gap-2">
          {slots.map((slot) => (
            <li key={slot.key} className="flex flex-wrap items-center gap-3">
              {slot.state === "ready" && (
                /* FROM THE POD, NOT FROM `URL.createObjectURL`, and A PLAIN <img>
                   rather than next/image — the disable below is that decision:
                   ./notes.md#the-thumbnail-comes-from-the-pod-and-is-a-plain-img */
                /* eslint-disable-next-line @next/next/no-img-element --
                   PERMANENT: next/image cannot serve a Pod URL. Remove only if that
                   changes. ./notes.md#the-thumbnail-comes-from-the-pod-and-is-a-plain-img */
                <img
                  src={slot.photo.thumbnailUrl ?? slot.photo.contentUrl}
                  alt={slot.name}
                  className="h-16 w-16 border border-hairline object-cover"
                />
              )}
              {slot.state === "failed" ? (
                <p role="alert" className="text-sm">
                  {`${slot.name} was not attached: ${slot.message}`}
                </p>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {slot.state === "decoding"
                    ? `Preparing ${slot.name}…`
                    : slot.state === "uploading"
                      ? `Uploading ${slot.name}…`
                      : `${slot.name} is attached to this entry.`}
                </p>
              )}
              <RowButtons
                slot={slot}
                slots={slots}
                busy={busy}
                onRemove={onRemove}
                onMove={onMove}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
