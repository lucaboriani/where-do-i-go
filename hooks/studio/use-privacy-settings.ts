/** §7.6 read with the owner's session, edited as four strings, and saved with a
 *  precondition every time: 412 is reported, never retried. */

import { useEffect, useState } from "react";
import { initialiseContainers } from "@/lib/pod/access";
import { readPrivacySettingsWithEtag } from "@/lib/pod/read";
import { describe } from "@/lib/pod/result";
import { HomeRegion } from "@/lib/pod/schema";
import { savePrivacySettings } from "@/lib/pod/privacy-write";
import type { PrivacyInput } from "@/lib/pod/privacy-write";
import type { PodFetch } from "@/lib/pod/rdf";
import type { PrivacySettings } from "@/lib/pod/schema";
import type { StudioSessionLike } from "@/lib/studio/session";

export type PrivacyField = "lat" | "long" | "radiusMeters" | "defaultPrecisionMeters";
export type PrivacyValues = Record<PrivacyField, string>;

export type PrivacyState =
  | { kind: "loading" }
  | { kind: "ready"; mode: "create" }
  | { kind: "ready"; mode: "update"; etag: string }
  | { kind: "unreadable"; detail: string };

export type PrivacyOutcome =
  | { kind: "saved" }
  | { kind: "invalid"; issues: string[] }
  | { kind: "conflict" }
  | { kind: "failed"; detail: string };

const EMPTY: PrivacyValues = { lat: "", long: "", radiusMeters: "", defaultPrecisionMeters: "" };

const valuesOf = ({ home, defaultPrecisionMeters }: PrivacySettings): PrivacyValues => ({
  lat: home ? String(home.lat) : "",
  long: home ? String(home.long) : "",
  radiusMeters: home ? String(home.radiusMeters) : "",
  defaultPrecisionMeters: String(defaultPrecisionMeters),
});

/** 404 is "none yet"; anything else unreadable — including a 200 with no ETag. */
async function load(url: string, fetch: PodFetch) {
  const read = await readPrivacySettingsWithEtag(url, { fetch });
  if (!read.ok) {
    if (read.error.kind === "http" && read.error.status === 404)
      return { state: { kind: "ready", mode: "create" } as PrivacyState, values: EMPTY };
    return { state: { kind: "unreadable", detail: describe(read.error) } as PrivacyState };
  }
  const { settings, etag } = read.value;
  if (etag === null)
    return {
      state: {
        kind: "unreadable",
        detail: `${url} returned no ETag, so there is nothing to update it against`,
      } as PrivacyState,
    };
  return {
    state: { kind: "ready", mode: "update", etag } as PrivacyState,
    values: valuesOf(settings),
  };
}

const numberOf = (text: string) => (text.trim() === "" ? NaN : Number(text));

/** The form's strings as `savePrivacySettings` input, or what is wrong with them. */
export function inputOf(
  values: PrivacyValues,
): { ok: true; value: Omit<PrivacyInput, "modified"> } | { ok: false; issues: string[] } {
  const issues: string[] = [];
  const homeText = [values.lat, values.long, values.radiusMeters];
  const filled = homeText.filter((t) => t.trim() !== "").length;
  let home: HomeRegion | undefined;
  if (filled === 3) {
    const [lat, long, radiusMeters] = homeText.map(numberOf);
    const parsed = HomeRegion.safeParse({ lat, long, radiusMeters });
    if (parsed.success) home = parsed.data;
    else
      issues.push(
        "Home region: latitude must be between -90 and 90, longitude between -180 and 180, " +
          "and the radius a whole number of metres above 0.",
      );
  } else if (filled > 0) {
    issues.push("Home region needs latitude, longitude and radius together, or none of them.");
  }
  const precision = numberOf(values.defaultPrecisionMeters);
  if (!Number.isInteger(precision) || precision <= 0)
    issues.push("Choose a default precision: a whole number of metres above 0.");
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { home, defaultPrecisionMeters: precision } };
}

export function usePrivacySettings({
  session,
  settingsUrl,
  podRoot,
  webId,
}: {
  session: StudioSessionLike;
  settingsUrl: string;
  podRoot: string;
  /** The owner, kept with Control in the containers' ACLs. */
  webId: string;
}) {
  const [state, setState] = useState<PrivacyState>({ kind: "loading" });
  const [values, setValues] = useState<PrivacyValues>(EMPTY);
  const [outcome, setOutcome] = useState<PrivacyOutcome | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void load(settingsUrl, session.fetch).then((loaded) => {
      if (!live) return;
      setState(loaded.state);
      if (loaded.values) setValues(loaded.values);
    });
    return () => {
      live = false;
    };
  }, [settingsUrl, session]);

  const setField = (field: PrivacyField, value: string) =>
    setValues((prev) => ({ ...prev, [field]: value }));

  const canSave = state.kind === "ready" && !saving;

  async function save() {
    if (state.kind !== "ready" || saving) return;
    const input = inputOf(values);
    if (!input.ok) {
      setOutcome({ kind: "invalid", issues: input.issues });
      return;
    }
    setSaving(true);
    setOutcome(null);
    try {
      // Every save re-asserts the §4 containers, ACP ancestor walk included; see
      // ../../components/studio/privacy-settings/notes.md#every-save-initialises-the-containers-first
      const ensured = await initialiseContainers({ fetch: session.fetch, podRoot, webId });
      if (!ensured.ok) {
        setOutcome({ kind: "failed", detail: describe(ensured.error) });
        return;
      }
      const result = await savePrivacySettings({
        fetch: session.fetch,
        url: settingsUrl,
        input: { ...input.value, modified: new Date().toISOString().replace("Z", "+00:00") },
        precondition: state.mode === "create" ? { create: true } : { etag: state.etag },
      });
      if (!result.ok) {
        const conflict = result.error.kind === "http" && result.error.status === 412;
        setOutcome(
          conflict ? { kind: "conflict" } : { kind: "failed", detail: describe(result.error) },
        );
        return;
      }
      setOutcome({ kind: "saved" });
      // No ETag back: re-read for one rather than update blind or create twice.
      const { etag } = result.value;
      setState(
        etag !== null
          ? { kind: "ready", mode: "update", etag }
          : (await load(settingsUrl, session.fetch)).state,
      );
    } finally {
      setSaving(false);
    }
  }

  return { state, values, setField, canSave, save, outcome, saving };
}
