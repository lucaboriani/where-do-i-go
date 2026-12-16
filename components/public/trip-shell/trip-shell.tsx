"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import MapSheet from "@/components/public/map-sheet";

/** The map pane and the sheet as siblings. On an entry route the pane is
 *  minimised behind a toggle, by CSS only: it is never unmounted. ./notes.md */
export default function TripShell({
  map,
  children,
}: {
  map: React.ReactNode;
  children: React.ReactNode;
}) {
  const segment = useSelectedLayoutSegment();
  const paneId = useId();
  const pane = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(false);
  // Minimised on arrival from the trip page only. ./notes.md#minimised-on-arrival-from-the-trip
  const [seen, setSeen] = useState(segment);
  if (seen !== segment) {
    setSeen(segment);
    if (seen === null) setShown(false);
  }
  const onEntry = segment !== null;
  const hidden = onEntry && !shown;

  // Focus must not stay in a hidden pane. ./notes.md#focus-leaves-a-hidden-pane
  useEffect(() => {
    if (hidden && pane.current?.contains(document.activeElement)) button.current?.focus();
  }, [hidden]);

  return (
    <div className="trip-shell" data-map={onEntry ? (shown ? "shown" : "minimised") : undefined}>
      {onEntry && (
        <button
          ref={button}
          type="button"
          className="trip-map-toggle rounded-full border border-hairline bg-surface px-4 py-2 text-sm text-text"
          aria-expanded={shown}
          aria-controls={paneId}
          onClick={() => setShown(!shown)}
        >
          {shown ? "Hide map" : "Show map"}
        </button>
      )}
      <div ref={pane} id={paneId} className="trip-map-pane">
        {map}
      </div>
      <MapSheet>{children}</MapSheet>
    </div>
  );
}
