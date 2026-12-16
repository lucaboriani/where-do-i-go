"use client";

/**
 * THE IMPORT MUST STAY INSIDE THE EFFECT — at module scope Next prerenders
 * maplibre-gl into the eager chunk, which is 252.8 kB against a 190 kB budget.
 * Same trap, same shape as studio-client.tsx's auth import.
 * ./notes.md#why-a-bare-dynamic-import-and-not-nextdynamic
 */

import { useEffect, useRef, useState, type RefObject } from "react";
import { buildBasemapStyle } from "@/lib/map/style";
import { fitOptions, GLOBE_PROJECTION, PROJECTION, type Bbox } from "@/lib/map/view";

type MapLibreMap = import("maplibre-gl").Map;

// Re-served by app/(public)/maplibre-gl-worker.mjs/route.ts: maplibre-gl's own
// import.meta.url guess is "" under Turbopack — see that route's notes.md.
const WORKER_URL = "/maplibre-gl-worker.mjs";

export type MapStatus = "idle" | "loading" | "ready" | "failed";

export type MapInstanceOptions = {
  container: RefObject<HTMLDivElement | null>;
  active: boolean;
  bbox?: Bbox;
  styleUrl?: string;
  projection?: typeof PROJECTION | typeof GLOBE_PROJECTION;
};

export function useMapInstance({
  container,
  active,
  bbox,
  styleUrl,
  projection,
}: MapInstanceOptions): {
  status: MapStatus;
  map: MapLibreMap | null;
  styleLoaded: boolean;
} {
  const [outcome, setOutcome] = useState<"pending" | "ready" | "failed">("pending");
  const [instance, setInstance] = useState<MapLibreMap | null>(null);
  // NOT map.isStyleLoaded() — see use-map-layers.ts's gate on this value.
  const [styleLoaded, setStyleLoaded] = useState(false);
  const map = useRef<MapLibreMap | null>(null);

  // Ref, not effect deps: see ./notes.md#why-the-effect-depends-on-activation-alone
  const latest = useRef({ bbox, styleUrl, projection });
  useEffect(() => {
    latest.current = { bbox, styleUrl, projection };
  });

  useEffect(() => {
    if (!active || map.current !== null) return;
    const node = container.current;
    if (node === null) return;

    let live = true;

    void import("maplibre-gl")
      .then(({ Map, AttributionControl, setWorkerUrl }) => {
        if (!live) return;
        setWorkerUrl(WORKER_URL);
        const instance = new Map({
          container: node,
          style: latest.current.styleUrl ?? buildBasemapStyle(),
          attributionControl: false,
        });
        // Never conditional: OpenStreetMap requires it and CLAUDE.md forbids removing it.
        instance.addControl(new AttributionControl({ compact: true }));
        const fit = fitter(instance, node, () => latest.current.bbox);
        instance.on("style.load", () => {
          instance.setProjection(latest.current.projection ?? PROJECTION);
          fit.always();
          setStyleLoaded(true);
        });
        // Refit only when the pane's size changed. ./notes.md#why-the-camera-refits-on-resize
        instance.on("resize", fit.ifResized);
        instance.once("load", () => setOutcome("ready"));
        map.current = instance;
        setInstance(instance);
      })
      .catch(() => {
        if (live) setOutcome("failed");
      });

    return () => {
      live = false;
    };
  }, [active, container]);

  useEffect(
    () => () => {
      map.current?.remove();
      map.current = null;
    },
    [],
  );

  return {
    status: !active ? "idle" : outcome === "pending" ? "loading" : outcome,
    map: instance,
    styleLoaded,
  };
}

/** Fits the bbox, remembering the container size it was fitted at. */
function fitter(map: MapLibreMap, node: HTMLElement, bbox: () => Bbox | undefined) {
  let fittedAt: string | null = null;
  const size = () => `${node.clientWidth}x${node.clientHeight}`;
  const always = () => {
    const box = bbox();
    if (box === undefined) return;
    fittedAt = size();
    const { bounds, ...camera } = fitOptions(box);
    map.fitBounds(bounds, camera);
  };
  const ifResized = () => {
    if (fittedAt !== null && fittedAt !== size()) always();
  };
  return { always, ifResized };
}
