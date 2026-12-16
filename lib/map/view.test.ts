import { describe, expect, it } from "vitest";
import { CLUSTER_THRESHOLD, fitOptions, GLOBE_PROJECTION, PROJECTION, shouldCluster } from "@/lib/map/view";

describe("shouldCluster", () => {
  it("does not cluster at the threshold, only above it", () => {
    expect(shouldCluster(CLUSTER_THRESHOLD)).toBe(false);
    expect(shouldCluster(CLUSTER_THRESHOLD + 1)).toBe(true);
  });

  it("does not cluster an empty trip", () => {
    expect(shouldCluster(0)).toBe(false);
  });
});

describe("fitOptions", () => {
  it("turns a bbox into the [[w,s],[e,n]] MapLibre wants", () => {
    expect(fitOptions({ west: 1, south: 2, east: 3, north: 4 }).bounds).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("never animates, so the first paint is already the trip", () => {
    expect(fitOptions({ west: 1, south: 2, east: 3, north: 4 }).animate).toBe(false);
  });

  // A one-entry trip has west==east, south==north; uncapped, MapLibre fits it at max zoom.
  it("caps a trip fit at zoom 9, so a single-point bbox is not fitted at street level", () => {
    const point = { west: 135.8048, south: 34.6851, east: 135.8048, north: 34.6851 };
    expect(fitOptions(point).maxZoom).toBe(9);
    expect(fitOptions({ west: 1, south: 2, east: 3, north: 4 }).maxZoom).toBe(9);
  });
});

describe("projections", () => {
  it("offers a globe projection distinct from the flat default", () => {
    expect(PROJECTION).toEqual({ type: "mercator" });
    // "globe" is MapLibre's shorthand: globe below z11, mercator above z12, so
    // it flattens as the reader zooms in. "vertical-perspective" never does.
    expect(GLOBE_PROJECTION).toEqual({ type: "globe" });
  });
});
