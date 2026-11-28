import type { GeoPoint } from "../map/types";
import { estimateDriveTimes, type DriveTimes } from "./plan";

type Fetch = (url: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>;

export const ORS_MATRIX_URL = "https://api.openrouteservice.org/v2/matrix/driving-car";

/** Request body for OpenRouteService's matrix service (positions are [longitude, latitude]). */
export function orsMatrixRequest(points: readonly GeoPoint[]): { locations: number[][]; metrics: string[] } {
  return { locations: points.map((p) => [p.lng, p.lat]), metrics: ["duration"] };
}

/** Whole minutes from an OpenRouteService matrix answer (seconds), or null when it's malformed or a pair has no road. */
export function parseOrsMatrix(body: unknown, size: number): number[][] | null {
  const rows = (body as { durations?: unknown } | null)?.durations;
  if (!Array.isArray(rows) || rows.length !== size) return null;
  const out: number[][] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== size) return null;
    const mins: number[] = [];
    for (const v of row) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
      mins.push(Math.ceil(v / 60));
    }
    out.push(mins);
  }
  return out;
}

/**
 * Drive times on real roads from OpenRouteService's free plan (a free key,
 * 500 matrix requests a day: one per crew each time a day is optimized). When
 * there's no key, or the service fails, the straight-line estimate is used so
 * optimizing always works.
 */
export function orsDriveTimes(key: string | undefined, opts: { fetch?: Fetch } = {}) {
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  return async function driveTimes(points: readonly GeoPoint[]): Promise<DriveTimes> {
    if (!key || points.length < 2) return estimateDriveTimes(points);
    try {
      const res = await doFetch(ORS_MATRIX_URL, {
        method: "POST",
        headers: { Authorization: key, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(orsMatrixRequest(points)),
      });
      if (!res.ok) return estimateDriveTimes(points);
      const minutes = parseOrsMatrix(await res.json(), points.length);
      return minutes ? { minutes, roads: true } : estimateDriveTimes(points);
    } catch {
      return estimateDriveTimes(points);
    }
  };
}
