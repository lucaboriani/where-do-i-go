# Entry photo layout by orientation — spec (2026-12-16)

Owner request during the live check. Applies to a section with 2+ photos
(`components/public/entry-section`); a single photo keeps today's full-bleed plate.

Walk the photos in `dy:sortOrder` order — never reorder:

- **Landscape** (width > height): full width of the grid.
- **Portrait followed by a portrait**: the two sit side by side, one row.
- **Lone portrait** (next photo is landscape, or it is last): alone in the left column, the
  right column left empty.
- **Unknown dimensions**: treat as portrait.
- Phones (<40rem): one column, as today.

Replaces the "odd count's last photo spans if landscape" rule (`spansLast`).
