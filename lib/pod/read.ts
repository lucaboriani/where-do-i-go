/**
 * Unauthenticated Pod reads, imported by BOTH the public site and the studio.
 * Every function returns a typed object or a structured error — never a thrown
 * exception and never raw triples (§11), so a caller renders a fallback for the
 * failure instead of losing the whole page.
 */
import * as z from "zod";
import {
  DCTERMS,
  DY,
  DY_CLASS,
  PROFILE,
  SCHEMA,
  SCHEMA_VERSION,
  STATUS,
  TRAVEL_MODE,
} from "@/lib/vocab";
import {
  date,
  decimal,
  fetchTurtle,
  integer,
  itOf,
  offsetDateTime,
  viewOf,
  type ReadOptions,
  type View,
} from "./rdf";
import { describe, err, ok, type PodError, type Result } from "./result";
import {
  Diary,
  Entry,
  IndexEntry,
  OwnerProfile,
  Place,
  PrivacySettings,
  Trip,
  TripIndex,
  type LangText,
} from "./schema";
import type { Quad } from "n3";

/* ------------------------------------------------------------------ helpers */

/** Unwrap a Result or bail. Keeps extraction readable without exceptions. */
class Bail extends Error {
  constructor(readonly podError: PodError) {
    super(describe(podError));
  }
}
const take = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Bail(r.error);
  return r.value;
};

function guard<T>(fn: () => T): Result<T> {
  try {
    return ok(fn());
  } catch (e) {
    if (e instanceof Bail) return err(e.podError);
    throw e;
  }
}

function langText(view: View, predicate: string): LangText | undefined {
  const lit = view.typed(predicate);
  if (!lit) return undefined;
  return { value: lit.value, language: lit.language || undefined };
}

function statusOf(view: View, url: string): "draft" | "published" {
  const iri = view.one(DY.status);
  if (iri === STATUS.Published) return "published";
  if (iri === STATUS.Draft) return "draft";
  throw new Bail({
    kind: "shape",
    url,
    issues: [`dy:status is ${iri ?? "(absent)"}, expected dy:Published or dy:Draft`],
  });
}

function travelModeOf(view: View): string | undefined {
  const iri = view.one(DY.travelModeFrom);
  if (!iri) return undefined;
  const known = Object.entries(TRAVEL_MODE).find(([, v]) => v === iri);
  // An unknown mode is not fatal: the route renderer skips legs it cannot
  // resolve (§7.3), so a newer app's vocabulary degrades instead of breaking.
  return known?.[0];
}

/** dy:schemaVersion, checked on every top-level read including entries (§11). */
function schemaVersionOf(view: View, url: string): number {
  const lit = view.typed(DY.schemaVersion);
  const n = take(integer(view, DY.schemaVersion, url));
  if (n === undefined || n !== SCHEMA_VERSION) {
    throw new Bail({ kind: "schemaVersion", url, found: lit?.value, expected: SCHEMA_VERSION });
  }
  return n;
}

function validate<S extends z.ZodType>(schema: S, raw: unknown, url: string): z.infer<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Bail({
      kind: "shape",
      url,
      issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    });
  }
  return parsed.data;
}

function placeOf(quads: Quad[], placeIri: string | undefined, url: string) {
  if (!placeIri) return undefined;
  const v = viewOf(quads, placeIri);
  if (!v.exists) return undefined;
  const geoIri = v.one(SCHEMA.geo);
  const addressIri = v.one(SCHEMA.address);
  const g = geoIri ? viewOf(quads, geoIri) : undefined;
  const a = addressIri ? viewOf(quads, addressIri) : undefined;

  const lat = g ? take(decimal(g, SCHEMA.latitude, url)) : undefined;
  const long = g ? take(decimal(g, SCHEMA.longitude, url)) : undefined;
  const precision = g ? take(integer(g, DY.precisionMeters, url)) : undefined;

  return validate(
    Place,
    {
      name: langText(v, SCHEMA.name),
      locality: a?.typed(SCHEMA.addressLocality)?.value,
      country: a?.one(SCHEMA.addressCountry),
      geo:
        lat !== undefined && long !== undefined
          ? { lat, long, precisionMeters: precision }
          : undefined,
    },
    url,
  );
}

/**
 * §7.3's `<#photo-n>` shape. The image IRIs come from the caller — `<#it>`'s
 * `schema:image` links — as `placeOf` takes the place IRI: the document picks
 * the subject, the parser reads what hangs off it. Raw, not `Photo`-validated;
 * the whole `Entry` is validated in one pass (§6.4's blur budget included).
 */
export function photosOf(quads: Quad[], imageIris: string[], url: string) {
  return guard(() =>
    imageIris
      .map((iri) => viewOf(quads, iri))
      .filter((p) => p.exists)
      .map((p) => ({
        contentUrl: p.one(SCHEMA.contentUrl),
        thumbnailUrl: p.one(SCHEMA.thumbnailUrl),
        caption: langText(p, SCHEMA.caption),
        width: take(integer(p, SCHEMA.width, url)),
        height: take(integer(p, SCHEMA.height, url)),
        sortOrder: take(integer(p, DY.sortOrder, url)),
        // Plain literals, both of them: a media type is a code and base64 is
        // not prose, so neither carries a language tag and `langText` would be
        // the wrong reader for either.
        encodingFormat: p.typed(SCHEMA.encodingFormat)?.value,
        dateCreated: take(offsetDateTime(p, SCHEMA.dateCreated, url)),
        blurDataUrl: p.typed(DY.blurDataUrl)?.value,
      }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
  );
}

/**
 * §7.3's `<#section-n>` shape (spec §3): schema:text, nested schema:image
 * photos, dy:sortOrder. Raw like photosOf — the whole Entry is validated in one
 * pass. ./notes.md#sections-supersede-articlebody-and-photos
 */
export function sectionsOf(quads: Quad[], sectionIris: string[], url: string) {
  return guard(() =>
    sectionIris
      .map((iri) => viewOf(quads, iri))
      .filter((s) => s.exists)
      .map((s) => ({
        text: langText(s, SCHEMA.text),
        photos: take(photosOf(quads, s.all(SCHEMA.image), url)),
        sortOrder: take(integer(s, DY.sortOrder, url)),
      }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
  );
}

/* -------------------------------------------------------------------- slugs */

/** The container segment IS the slug — that is what makes /trips/[slug]
 *  resolvable without a lookup (§4). Asserted on read; a mismatch makes a trip
 *  unreachable from the web even though it is intact in the Pod. */
export function assertSlug(url: string, slug: string): Result<string> {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  const segment = segments[segments.length - 2];
  return segment === slug
    ? ok(slug)
    : err({ kind: "slugMismatch", url, slug, segment: segment ?? "" });
}

/**
 * Entries are files, not containers, so their slug must match the FILENAME
 * rather than the containing directory. Asserted for the same reason as the
 * trip invariant: a mismatch reaches the index, the sitemap and the feed, and
 * every link built from it is dead while the resource looks intact in the Pod.
 */
export function assertEntrySlug(url: string, slug: string): Result<string> {
  const file = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
  const segment = file.replace(/\.ttl$/, "");
  return segment === slug ? ok(slug) : err({ kind: "slugMismatch", url, slug, segment });
}

/** Slugs come from route params, so they are attacker-controlled. Unencoded, a
 *  slug containing `#` or `?` silently addresses a different resource:
 *  new URL("travel/trips/a#b/trip.ttl", root) fetches the container
 *  travel/trips/a. Encoding costs nothing and closes it. */
export const tripUrl = (podRoot: string, slug: string) =>
  new URL(`travel/trips/${encodeURIComponent(slug)}/trip.ttl`, podRoot).toString();
export const tripIndexUrl = (podRoot: string, slug: string) =>
  new URL(`travel/trips/${encodeURIComponent(slug)}/entries.ttl`, podRoot).toString();
/** The container `listContainer` enumerates (§4) — never the published-only
 *  index above. Trailing slash: a container without one is a different LDP
 *  resource. */
export const entriesContainerUrl = (podRoot: string, tripSlug: string) =>
  new URL(`travel/trips/${encodeURIComponent(tripSlug)}/entries/`, podRoot).toString();
export const entryUrl = (podRoot: string, tripSlug: string, slug: string) =>
  `${entriesContainerUrl(podRoot, tripSlug)}${encodeURIComponent(slug)}.ttl`;
export const diaryUrl = (podRoot: string) => new URL("travel/diary.ttl", podRoot).toString();

/**
 * The owner-only privacy settings (§7.6), and NOT the public type index (§4).
 * THIS ONE NORMALISES THE ROOT and the others above do not: without the
 * trailing slash it addresses a stranger's storage.
 * ./notes.md#privacyttl-is-not-the-type-index-and-its-url-is-normalised
 */
export const privacySettingsUrl = (podRoot: string) =>
  new URL(
    "travel/settings/privacy.ttl",
    podRoot.endsWith("/") ? podRoot : `${podRoot}/`,
  ).toString();

/* --------------------------------------------------------------------- read */

/** The `<#it>` parse, throwing form — mirrors `tripIndexOf`. */
function tripOf(quads: Quad[], url: string): Trip {
  const v = viewOf(quads, itOf(url));
  if (!v.exists) throw new Bail({ kind: "shape", url, issues: ["no <#it> subject"] });
  if (!v.types().includes(DY_CLASS.Trip)) {
    throw new Bail({ kind: "shape", url, issues: [`<#it> is not a ${DY_CLASS.Trip}`] });
  }
  const slug = v.typed(DY.slug)?.value ?? "";
  take(assertSlug(url, slug));

  return validate(
    Trip,
    {
      iri: itOf(url),
      slug,
      status: statusOf(v, url),
      schemaVersion: schemaVersionOf(v, url),
      name: langText(v, SCHEMA.name),
      description: langText(v, SCHEMA.description),
      startDate: take(date(v, DY.startDate, url)),
      endDate: take(date(v, DY.endDate, url)),
      index: v.one(DY.index),
      coverImage: v.one(DY.coverImage),
      track: v.one(DY.track),
      tags: v.all(DY.tag),
      origin: placeOf(quads, v.one(SCHEMA.tripOrigin), url),
      created: take(offsetDateTime(v, DCTERMS.created, url)),
      modified: take(offsetDateTime(v, DCTERMS.modified, url)),
      creator: v.one(DCTERMS.creator),
    },
    url,
  );
}

/** `readTrip`, plus the ETag: the studio's publish action needs a
 *  precondition (§10), and `readTrip` alone discards it. Mirrors
 *  `readTripIndexWithEtag`. */
export async function readTripWithEtag(
  url: string,
  opts?: ReadOptions,
): Promise<Result<{ trip: Trip; etag: string | null }>> {
  const fetched = await fetchTurtle(url, opts);
  if (!fetched.ok) return fetched;
  const { quads, etag } = fetched.value;
  const parsed = guard(() => tripOf(quads, url));
  return parsed.ok ? ok({ trip: parsed.value, etag }) : parsed;
}

export async function readTrip(url: string, opts?: ReadOptions): Promise<Result<Trip>> {
  const read = await readTripWithEtag(url, opts);
  return read.ok ? ok(read.value.trip) : read;
}

/** The `<#it>` parse, throwing form — mirrors `tripOf`. */
function entryOf(quads: Quad[], url: string): Entry {
  const v = viewOf(quads, itOf(url));
  if (!v.exists) throw new Bail({ kind: "shape", url, issues: ["no <#it> subject"] });

  const sections = take(sectionsOf(quads, v.all(SCHEMA.hasPart), url));

  if (!v.types().includes(DY_CLASS.Entry)) {
    throw new Bail({ kind: "shape", url, issues: [`<#it> is not a ${DY_CLASS.Entry}`] });
  }
  const slug = v.typed(DY.slug)?.value ?? "";
  take(assertEntrySlug(url, slug));

  return validate(
    Entry,
    {
      iri: itOf(url),
      slug,
      status: statusOf(v, url),
      schemaVersion: schemaVersionOf(v, url),
      headline: langText(v, SCHEMA.headline),
      trip: v.one(DY.trip),
      occurredAt: take(offsetDateTime(v, DY.occurredAt, url)),
      datePublished: take(offsetDateTime(v, SCHEMA.datePublished, url)),
      travelModeFrom: travelModeOf(v),
      place: placeOf(quads, v.one(SCHEMA.contentLocation), url),
      sections,
      tags: v.all(DY.tag),
      // Read even though nothing renders them: an edit that rewrites this
      // resource without carrying them forward destroys them (§7.3, and the
      // note on Entry in schema.ts). readTrip has always read `created`.
      created: take(offsetDateTime(v, DCTERMS.created, url)),
      creator: v.one(DCTERMS.creator),
      modified: take(offsetDateTime(v, DCTERMS.modified, url)),
    },
    url,
  );
}

/** `readEntry`, plus the ETag: the studio's publish action needs a
 *  precondition (§10), and `readEntry` alone discards it. Mirrors
 *  `readTripWithEtag`. */
export async function readEntryWithEtag(
  url: string,
  opts?: ReadOptions,
): Promise<Result<{ entry: Entry; etag: string | null }>> {
  const fetched = await fetchTurtle(url, opts);
  if (!fetched.ok) return fetched;
  const { quads, etag } = fetched.value;
  const parsed = guard(() => entryOf(quads, url));
  return parsed.ok ? ok({ entry: parsed.value, etag }) : parsed;
}

export async function readEntry(url: string, opts?: ReadOptions): Promise<Result<Entry>> {
  const read = await readEntryWithEtag(url, opts);
  return read.ok ? ok(read.value.entry) : read;
}

/**
 * §7.4's `<#e-slug>` row shape, validated one row at a time. The IRIs are the
 * caller's — `<#it>`'s `dy:entry` links — as `photosOf` takes the image IRIs.
 * Flat, and reading `dy:` geo terms rather than `schema:` ones, deliberately:
 * §7.4 is a private read model with no interop obligations.
 */
export function indexRowsOf(quads: Quad[], entryIris: string[], url: string): Result<IndexEntry[]> {
  return guard(() =>
    entryIris
      .map((iri) => viewOf(quads, iri))
      .filter((e) => e.exists)
      .map((e) =>
        validate(
          IndexEntry,
          {
            iri: e.subject,
            entryResource: e.one(DY.entryResource),
            title: langText(e, DCTERMS.title),
            slug: e.typed(DY.slug)?.value,
            occurredAt: take(offsetDateTime(e, DY.occurredAt, url)),
            lat: take(decimal(e, DY.lat, url)),
            long: take(decimal(e, DY.long, url)),
            precisionMeters: take(integer(e, DY.precisionMeters, url)),
            thumbnail: e.one(DY.thumbnail),
            travelModeFrom: travelModeOf(e),
            // No default: §6 forbids relying on parse order, and a silent 0
            // does exactly that. Absent becomes a shape error via the schema.
            sortOrder: take(integer(e, DY.sortOrder, url)),
          },
          url,
        ),
      )
      // Parse order carries no meaning; dy:sortOrder is why it exists (§6).
      .sort((a, b) => a.sortOrder - b.sortOrder),
  );
}

/**
 * §7.4's derived half, less the count: bbox and centre are functions of the
 * entry set, which is why they live on the index. All four corners or no bbox —
 * a half-written one would fit the map to a lie, and `rebuildIndex` is what
 * regenerates the lot. Both sit on `<#it>`, so this takes its view.
 */
export function boundsOf(view: View, url: string) {
  return guard(() => {
    const bboxParts = {
      west: take(decimal(view, DY.bboxWest, url)),
      south: take(decimal(view, DY.bboxSouth, url)),
      east: take(decimal(view, DY.bboxEast, url)),
      north: take(decimal(view, DY.bboxNorth, url)),
    };
    const centerLat = take(decimal(view, DY.centerLat, url));
    const centerLong = take(decimal(view, DY.centerLong, url));

    return {
      bbox: Object.values(bboxParts).every((n) => n !== undefined) ? bboxParts : undefined,
      center:
        centerLat !== undefined && centerLong !== undefined
          ? { lat: centerLat, long: centerLong }
          : undefined,
    };
  });
}

/**
 * §7.4 parsed out of quads — the index's `<#it>`, with the row shape and the
 * derived half each behind their own parser. Named rather than an anonymous
 * arrow inside `readTripIndexWithEtag`, so that it can be cited, tested
 * directly and reported by name; it was "Arrow function" until 2026-09-08.
 */
function tripIndexOf(quads: Quad[], url: string): TripIndex {
  const v = viewOf(quads, itOf(url));
  if (!v.exists) throw new Bail({ kind: "shape", url, issues: ["no <#it> subject"] });

  if (!v.types().includes(DY_CLASS.TripIndex)) {
    throw new Bail({ kind: "shape", url, issues: [`<#it> is not a ${DY_CLASS.TripIndex}`] });
  }

  // Rows before bounds before `<#it>`'s own fields, which is the order the one
  // inline block had: on a document with two faults, the error reported is
  // still the first of them rather than a new one.
  const entries = take(indexRowsOf(quads, v.all(DY.entry), url));
  const bounds = take(boundsOf(v, url));

  return validate(
    TripIndex,
    {
      iri: itOf(url),
      indexOf: v.one(DY.indexOf),
      schemaVersion: schemaVersionOf(v, url),
      entryCount: take(integer(v, DY.entryCount, url)),
      bbox: bounds.bbox,
      center: bounds.center,
      entries,
      modified: take(offsetDateTime(v, DCTERMS.modified, url)),
    },
    url,
  );
}

/** The same parse, as the Result this module promises its callers — nothing
 *  here throws, so the Bail-throwing form above stays private and this is what
 *  a caller holding a parsed body rather than a URL reaches for. */
export function parseTripIndex(quads: Quad[], url: string): Result<TripIndex> {
  return guard(() => tripIndexOf(quads, url));
}

/**
 * The index, plus the ETag of the response it was parsed from — ONE request
 * returns both, because a HEAD and a GET can disagree (§10 step 3).
 * ./notes.md#one-request-returns-the-index-and-its-etag
 */
export async function readTripIndexWithEtag(
  url: string,
  opts?: ReadOptions,
): Promise<Result<{ index: TripIndex; etag: string | null }>> {
  const fetched = await fetchTurtle(url, opts);
  if (!fetched.ok) return fetched;
  const { quads, etag } = fetched.value;

  const parsed = parseTripIndex(quads, url);
  return parsed.ok ? ok({ index: parsed.value, etag }) : parsed;
}

export async function readTripIndex(url: string, opts?: ReadOptions): Promise<Result<TripIndex>> {
  const read = await readTripIndexWithEtag(url, opts);
  return read.ok ? ok(read.value.index) : read;
}

function diaryOf(quads: Quad[], url: string): Diary {
  const v = viewOf(quads, itOf(url));
  if (!v.exists) throw new Bail({ kind: "shape", url, issues: ["no <#it> subject"] });
  if (!v.types().includes(DY_CLASS.Diary)) {
    throw new Bail({ kind: "shape", url, issues: [`<#it> is not a ${DY_CLASS.Diary}`] });
  }
  return validate(
    Diary,
    {
      iri: itOf(url),
      schemaVersion: schemaVersionOf(v, url),
      title: langText(v, DCTERMS.title),
      description: langText(v, DCTERMS.description),
      creator: v.one(DCTERMS.creator),
      trips: v.all(DY.trip),
      modified: take(offsetDateTime(v, DCTERMS.modified, url)),
    },
    url,
  );
}

/** The same parse, as the Result this module promises its callers — mirrors
 *  `parseTripIndex`. */
export function parseDiary(quads: Quad[], url: string): Result<Diary> {
  return guard(() => diaryOf(quads, url));
}

/** The diary, plus the ETag of the response it was parsed from — for
 *  `lib/pod/diary.ts`'s read-modify-write, mirroring `readTripIndexWithEtag`. */
export async function readDiaryWithEtag(
  url: string,
  opts?: ReadOptions,
): Promise<Result<{ diary: Diary; etag: string | null }>> {
  const fetched = await fetchTurtle(url, opts);
  if (!fetched.ok) return fetched;
  const { quads, etag } = fetched.value;

  const parsed = parseDiary(quads, url);
  return parsed.ok ? ok({ diary: parsed.value, etag }) : parsed;
}

export async function readDiary(url: string, opts?: ReadOptions): Promise<Result<Diary>> {
  const read = await readDiaryWithEtag(url, opts);
  return read.ok ? ok(read.value.diary) : read;
}

/**
 * The owner's privacy settings (§7.6), read before any coordinate is written
 * (§9). NO DEFAULTS, ANYWHERE: absent, unreadable or half-written is an error
 * and the caller then publishes no coordinate. Five deliberate differences:
 * ./notes.md#readprivacysettings-against-readownerprofile-five-differences-all-deliberate
 */
export async function readPrivacySettings(
  url: string,
  opts?: ReadOptions,
): Promise<Result<PrivacySettings>> {
  const read = await readPrivacySettingsWithEtag(url, opts);
  return read.ok ? ok(read.value.settings) : read;
}

/** `readPrivacySettings`, plus the ETag the studio's settings form updates with
 *  (§10). Mirrors `readTripWithEtag`. */
export async function readPrivacySettingsWithEtag(
  url: string,
  opts?: ReadOptions,
): Promise<Result<{ settings: PrivacySettings; etag: string | null }>> {
  const fetched = await fetchTurtle(url, opts);
  if (!fetched.ok) return fetched;
  const { quads, etag } = fetched.value;
  const parsed = guard(() => privacySettingsOf(quads, url));
  return parsed.ok ? ok({ settings: parsed.value, etag }) : parsed;
}

/** The §7.6 parse, throwing form — mirrors `tripOf`. */
function privacySettingsOf(quads: Quad[], url: string): PrivacySettings {
  const v = viewOf(quads, itOf(url));
  if (!v.exists) throw new Bail({ kind: "shape", url, issues: ["no <#it> subject"] });

  const lat = take(decimal(v, DY.homeLat, url));
  const long = take(decimal(v, DY.homeLong, url));
  const radiusMeters = take(integer(v, DY.homeRadiusMeters, url));

  // ALL THREE OR NONE, decided here rather than in the schema because Zod
  // cannot tell "absent" from "absent" once the object is built. ANY of them
  // present commits to a home region, so a missing sibling is a shape error
  // rather than a silent downgrade to no protection.
  // ./notes.md#readprivacysettings-against-readownerprofile-five-differences-all-deliberate
  const declaresHome = lat !== undefined || long !== undefined || radiusMeters !== undefined;

  return validate(
    PrivacySettings,
    {
      iri: itOf(url),
      schemaVersion: schemaVersionOf(v, url),
      home: declaresHome ? { lat, long, radiusMeters } : undefined,
      defaultPrecisionMeters: take(integer(v, DY.defaultPrecisionMeters, url)),
      modified: take(offsetDateTime(v, DCTERMS.modified, url)),
    },
    url,
  );
}

/**
 * The owner's WebID profile, read unauthenticated (§7.5) — where the studio
 * discovers `solid:oidcIssuer`, since there is deliberately no OIDC_ISSUER env
 * var. THREE THINGS HERE ARE DELIBERATELY UNLIKE EVERY OTHER READ IN THIS FILE
 * and each looks like an omission: ./notes.md#readownerprofile-three-things-unlike-every-other-read-here
 */
export async function readOwnerProfile(
  webId: string,
  opts?: ReadOptions,
): Promise<Result<OwnerProfile>> {
  let doc: string;
  let subject: string;
  try {
    const u = new URL(webId);
    subject = u.href;
    // Fetch the document, not the fragment. Servers ignore fragments, but the
    // caller-supplied fetch is observable and the base IRI used for parsing has
    // to be the document, or every relative IRI in the profile resolves wrong.
    u.hash = "";
    doc = u.href;
  } catch {
    // A WebID reaches this from configuration, so a malformed one is a value to
    // report, not a throw escaping a read that promises never to throw.
    return err({ kind: "shape", url: webId, issues: [`webId is not an absolute IRI: ${webId}`] });
  }

  const fetched = await fetchTurtle(doc, opts);
  if (!fetched.ok) return fetched;
  const { quads } = fetched.value;

  return guard(() => {
    const v = viewOf(quads, subject);
    if (!v.exists) {
      // Mirrors readDiary's "no <#it> subject": the document parsed, it just
      // does not describe the WebID it was reached through. `url` is the
      // document, as it is for every other error on this path.
      throw new Bail({ kind: "shape", url: doc, issues: [`no <${subject}> subject`] });
    }
    return validate(
      OwnerProfile,
      {
        oidcIssuer: v.one(PROFILE.oidcIssuer),
        // §7.5: the Pod root comes from pim:storage and never from the WebID's
        // origin — on ESS identity and storage are different hosts entirely.
        storage: v.one(PROFILE.storage),
        seeAlso: v.one(PROFILE.seeAlso),
      },
      doc,
    );
  });
}

export { describe } from "./result";
export type { PodError, Result } from "./result";
export type { ReadOptions } from "./rdf";
