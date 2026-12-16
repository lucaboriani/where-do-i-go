# Privacy settings form — spec (2026-12-16)

## Problem

The entry editor holds latitude/longitude/precision until `travel/settings/privacy.ttl` (§7.6)
reads. Nothing in the app writes that document, so on a fresh Pod coordinates can never be
entered and no entry ever gets a map pin. Found during the owner's live check on ESS.

## What to build

A studio screen at **`/studio/settings`** where the owner creates or edits §7.6.

- **Fields:** home latitude, home longitude, home radius (metres, integer > 0), default
  precision (metres, integer > 0; offer the same grid list the entry editor uses).
- **No home region is legitimate (§7.6):** all three home fields empty → write no home triples.
  One or two of the three filled → validation error, no write.
- **Load:** read with the session's authenticated fetch.
  - 404 → empty form; save creates with `If-None-Match: *`.
  - 200 → prefill; save updates with `If-Match: <etag>` from that read.
  - Any other failure (401/403/shape error) → show the error; **no save button**, never a blind
    write over a document we could not read.
  - 412 on save → say it changed elsewhere, reload; never retry blind.
- **Write shape:** exactly §7.6's fixture — `<#it>`, `dy:schemaVersion 2`, `dcterms:modified`
  `xsd:dateTime` with UTC offset, `dy:homeLat`/`dy:homeLong` `xsd:decimal` at **full precision**
  (the one place §9 fuzzing does NOT apply), `dy:homeRadiusMeters`/`dy:defaultPrecisionMeters`
  `xsd:integer`. No `rdf:type`. All IRIs from `lib/vocab.ts`. What we write must round-trip
  through the existing `readPrivacySettings`.
- **Access:** every save (create and update) first calls `initialiseContainers({ fetch,
  podRoot, webId })` from `lib/pod/access.ts`, so `travel/settings/` is owner-only
  (`publicChildren: false`) and, on ACP, the ancestor walk has run before any PUT. If it fails,
  no PUT is issued and the outcome is `failed`. No other ACL/ACR code; the access-control
  interface is unchanged.
- **Navigation:** a "Privacy" link in the studio header; the entry editor's
  "settings could not be read" note links to `/studio/settings`.
- **Route shape (CLAUDE.md):** server page → `"use client"` wrapper → `dynamic(…, {ssr:false})`,
  mirroring the existing studio pages.

## Out of scope

Changing any `dy:` term, the container layout, or the access mechanism.
