"use client";

/** The /studio/settings form for §7.6. It never PUTs — `usePrivacySettings` does. */

import Field, { BUTTON, CONTROL } from "@/components/studio/entry-editor/field";
import { usePrivacySettings } from "@/hooks/studio/use-privacy-settings";
import { precisionLabel } from "@/lib/place/precision";
import { PRECISION_GRIDS, gridOf } from "@/lib/studio/place/place";
import type { PrivacyField, PrivacyOutcome } from "@/hooks/studio/use-privacy-settings";
import type { StudioSessionLike } from "@/lib/studio/session";

export interface PrivacySettingsProps {
  session: StudioSessionLike;
  /** `travel/settings/privacy.ttl` (§7.6), resolved by the shell. */
  settingsUrl: string;
  /** Where `travel/settings/` hangs; every save re-checks it owner-only first. */
  podRoot: string;
  /** The owner, kept with Control in that container's ACL. */
  webId: string;
}

const COORDINATES: { field: PrivacyField; id: string; label: string; hint?: string }[] = [
  {
    field: "lat",
    id: "privacy-home-lat",
    label: "Home latitude",
    hint: "Stored exactly as typed, on your Pod only. Leave all three home fields empty for no home region.",
  },
  { field: "long", id: "privacy-home-long", label: "Home longitude" },
  { field: "radiusMeters", id: "privacy-home-radius", label: "Home radius (metres)" },
];

export default function PrivacySettings({
  session,
  settingsUrl,
  podRoot,
  webId,
}: PrivacySettingsProps) {
  const { state, values, setField, canSave, save, outcome } = usePrivacySettings({
    session,
    settingsUrl,
    podRoot,
    webId,
  });

  if (state.kind === "loading")
    return <p className="mt-8 text-muted-foreground">{"Reading your privacy settings…"}</p>;

  if (state.kind === "unreadable")
    return (
      <div role="alert" className="mt-8">
        <p>{"Your privacy settings could not be read, so they cannot be saved from here."}</p>
        <p className="mt-2 text-muted-foreground">{state.detail}</p>
      </div>
    );

  const held = gridOf(values.defaultPrecisionMeters);
  const options = [...new Set<number>([...PRECISION_GRIDS, ...(held === null ? [] : [held])])];
  options.sort((a, b) => a - b);

  return (
    <section className="mt-8 border-t border-hairline pt-6">
      <h2 className="text-xl">{"Privacy settings"}</h2>
      <form
        className="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {COORDINATES.map(({ field, id, label, hint }) => (
          <Field key={id} id={id} label={label} hint={hint}>
            <input
              id={id}
              type="number"
              step="any"
              inputMode="decimal"
              className={CONTROL}
              value={values[field]}
              aria-describedby={hint === undefined ? undefined : `${id}-hint`}
              onChange={(event) => setField(field, event.target.value)}
            />
          </Field>
        ))}

        <Field
          id="privacy-default-precision"
          label="Default precision"
          hint="The grid a new entry's coordinate is published in."
        >
          <select
            id="privacy-default-precision"
            className={CONTROL}
            value={values.defaultPrecisionMeters}
            aria-describedby="privacy-default-precision-hint"
            onChange={(event) => setField("defaultPrecisionMeters", event.target.value)}
          >
            {held === null && <option value="">{"Choose…"}</option>}
            {options.map((metres) => (
              <option key={metres} value={String(metres)}>
                {precisionLabel(metres)}
              </option>
            ))}
          </select>
        </Field>

        <div>
          <button type="submit" className={BUTTON} disabled={!canSave}>
            {"Save"}
          </button>
        </div>
      </form>
      <Outcome outcome={outcome} />
    </section>
  );
}

function Outcome({ outcome }: { outcome: PrivacyOutcome | null }) {
  if (outcome === null) return null;
  if (outcome.kind === "saved")
    return (
      <p role="status" className="mt-4">
        {"Saved."}
      </p>
    );
  return (
    <div role="alert" className="mt-4">
      {outcome.kind === "conflict" && (
        <p>
          {
            "Your privacy settings changed elsewhere since this page read them. Reload, then save again."
          }
        </p>
      )}
      {outcome.kind === "failed" && <p>{`Not saved: ${outcome.detail}`}</p>}
      {outcome.kind === "invalid" && (
        <ul>
          {outcome.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
