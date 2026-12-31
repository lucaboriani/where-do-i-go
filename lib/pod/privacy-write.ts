/** The write half of §7.6. STUDIO ONLY — fenced like write.ts by no-restricted-imports. */
import { DataFactory, Writer, type Literal } from "n3";
import { z } from "zod";
import { DCTERMS, DY, NS, SCHEMA_VERSION } from "@/lib/vocab";
import { dec, dt, int } from "./literals";
import { err, ok, type Result } from "./result";
import { HomeRegion } from "./schema";
import { putDocument, type Precondition } from "./write";
import type { PodFetch } from "./rdf";

const { namedNode, quad } = DataFactory;

const PrivacyInput = z.object({
  home: HomeRegion.optional(),
  defaultPrecisionMeters: z.number().int().positive(),
  modified: z.iso.datetime({ offset: true }),
});
export type PrivacyInput = z.infer<typeof PrivacyInput>;

/** Pure: the caller supplies `modified`. Home is full precision — §9 fuzzing does not apply (§7.6). */
export async function serialisePrivacySettings(
  url: string,
  input: PrivacyInput,
): Promise<Result<string>> {
  const parsed = PrivacyInput.safeParse(input);
  if (!parsed.success)
    return err({ kind: "shape", url, issues: parsed.error.issues.map((i) => i.message) });
  const { home, defaultPrecisionMeters, modified } = parsed.data;

  const it = namedNode(`${url}#it`);
  const pairs: [string, Literal][] = [
    [DY.schemaVersion, int(SCHEMA_VERSION)],
    [DCTERMS.modified, dt(modified)],
    [DY.defaultPrecisionMeters, int(defaultPrecisionMeters)],
  ];
  if (home)
    pairs.push(
      [DY.homeLat, dec(home.lat)],
      [DY.homeLong, dec(home.long)],
      [DY.homeRadiusMeters, int(home.radiusMeters)],
    );

  const writer = new Writer({ prefixes: { xsd: NS.xsd, dcterms: NS.dcterms, dy: NS.dy } });
  for (const [p, o] of pairs) writer.addQuad(quad(it, namedNode(p), o));
  return new Promise((resolve) =>
    writer.end((e, ttl) => resolve(e ? err({ kind: "parse", url, message: e.message }) : ok(ttl))),
  );
}

/** Serialise, then one guarded PUT. Nothing is written if the input is refused. */
export async function savePrivacySettings(opts: {
  fetch: PodFetch;
  url: string;
  input: PrivacyInput;
  precondition: Precondition;
}): Promise<Result<{ etag: string | null }>> {
  const body = await serialisePrivacySettings(opts.url, opts.input);
  if (!body.ok) return body;
  return putDocument(opts.fetch, opts.url, body.value, opts.precondition);
}
