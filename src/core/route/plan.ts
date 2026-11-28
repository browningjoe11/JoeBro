import type { GeoPoint } from "../map/types";

/**
 * Pure rules for route optimizing and arrival windows (chunk O4). A crew's
 * stops for one day are put in the order with the least driving, re-timed so
 * each job starts when the crew gets there (the job before's end plus the
 * drive), and given a 2 to 4 hour arrival window for the customer.
 */

/** Drive times in whole minutes: minutes[i][j] is from point i to point j. */
export interface DriveTimes {
  minutes: number[][];
  /** True when the times come from real roads (OpenRouteService), false for the straight-line estimate. */
  roads: boolean;
}

/** Miles of road per straight-line mile, and average speed, for the estimate when no road service is set up. */
export const ROAD_FACTOR = 1.3;
export const AVERAGE_MPH = 35;
/** Drive used for a stop whose address isn't on the map. */
export const UNKNOWN_DRIVE_MINUTES = 30;
/** Job start times are rounded up to this many minutes. */
export const START_STEP_MINUTES = 15;
/** Up to this many stops the best order is found by trying every order; above it, a fast heuristic. */
const EXACT_LIMIT = 8;

/** Straight-line distance in miles. */
export function milesBetween(a: GeoPoint, b: GeoPoint): number {
  const R = 3958.8;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Estimated drive in whole minutes: straight line × road factor at the average speed. */
export function estimateMinutes(a: GeoPoint, b: GeoPoint): number {
  return Math.ceil(((milesBetween(a, b) * ROAD_FACTOR) / AVERAGE_MPH) * 60);
}

/** Estimated drive times between every pair of points. */
export function estimateDriveTimes(points: readonly GeoPoint[]): DriveTimes {
  return { minutes: points.map((a) => points.map((b) => (a === b ? 0 : estimateMinutes(a, b)))), roads: false };
}

/** Total drive along a path of point indexes, starting from `from` when given. */
export function pathMinutes(order: readonly number[], m: readonly (readonly number[])[], from: number | null = null): number {
  let total = 0;
  let at = from;
  for (const i of order) {
    if (at !== null) total += m[at][i];
    at = i;
  }
  return total;
}

/**
 * The order of `stops` (indexes into the matrix) with the least driving, as an
 * open path (the crew doesn't have to come back). When `from` is given (the
 * shop), the path starts there. Ties keep the current order, so re-optimizing
 * an already good day changes nothing.
 */
export function bestOrder(stops: readonly number[], m: readonly (readonly number[])[], from: number | null = null): number[] {
  if (stops.length <= 2 && from === null) return [...stops];
  if (stops.length <= 1) return [...stops];
  return stops.length <= EXACT_LIMIT ? exact(stops, m, from) : twoOpt(nearest(stops, m, from), m, from);
}

function exact(stops: readonly number[], m: readonly (readonly number[])[], from: number | null): number[] {
  let best = [...stops];
  let bestCost = pathMinutes(best, m, from);
  const used = new Array<boolean>(stops.length).fill(false);
  const path: number[] = [];
  const walk = (cost: number) => {
    if (cost >= bestCost) return;
    if (path.length === stops.length) {
      best = [...path];
      bestCost = cost;
      return;
    }
    for (let k = 0; k < stops.length; k++) {
      if (used[k]) continue;
      const i = stops[k];
      const prev = path.length ? path[path.length - 1] : from;
      used[k] = true;
      path.push(i);
      walk(cost + (prev === null ? 0 : m[prev][i]));
      path.pop();
      used[k] = false;
    }
  };
  walk(0);
  return best;
}

function nearest(stops: readonly number[], m: readonly (readonly number[])[], from: number | null): number[] {
  const left = [...stops];
  const out: number[] = [];
  let at = from ?? left.shift()!;
  if (from === null) out.push(at);
  while (left.length) {
    let k = 0;
    for (let j = 1; j < left.length; j++) if (m[at][left[j]] < m[at][left[k]]) k = j;
    at = left.splice(k, 1)[0];
    out.push(at);
  }
  return out;
}

function twoOpt(order: number[], m: readonly (readonly number[])[], from: number | null): number[] {
  let best = order;
  let cost = pathMinutes(best, m, from);
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const next = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
        const c = pathMinutes(next, m, from);
        if (c < cost) {
          best = next;
          cost = c;
          improved = true;
        }
      }
    }
  }
  return best;
}

/** Width of the arrival window for the nth stop (0-based): 2 hours for the first two, 3 for the next two, then 4. */
export function windowHours(index: number): number {
  return Math.min(4, 2 + Math.floor(index / 2));
}

/** The customer's arrival window: from the planned arrival rounded down to the hour, 2 to 4 hours wide. */
export function arrivalWindow(arrival: Date, index: number): { start: Date; end: Date } {
  const start = new Date(arrival);
  start.setMinutes(0, 0, 0);
  const end = new Date(start);
  end.setHours(end.getHours() + windowHours(index));
  return { start, end };
}

/** "8 – 10 AM", "11 AM – 1 PM". */
export function formatWindow(start: Date, end: Date): string {
  const part = (d: Date) => {
    const h = d.getHours() % 12 || 12;
    const m = d.getMinutes();
    return m ? `${h}:${String(m).padStart(2, "0")}` : String(h);
  };
  const ampm = (d: Date) => (d.getHours() < 12 ? "AM" : "PM");
  return ampm(start) === ampm(end) ? `${part(start)} – ${part(end)} ${ampm(end)}` : `${part(start)} ${ampm(start)} – ${part(end)} ${ampm(end)}`;
}

/** "45 min", "1 h 10 min". */
export function formatDrive(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** One booking to place in the route. */
export interface RouteStopInput {
  id: string;
  start: Date;
  end: Date;
  /** Null when the address isn't on the map: it goes last, with a guessed drive. */
  point: GeoPoint | null;
}

export interface PlannedStop {
  id: string;
  /** 1, 2, 3… */
  order: number;
  start: Date;
  end: Date;
  /** Drive from the stop before (or the shop). */
  driveMinutes: number;
  /** True when the drive is a guess because an address isn't on the map. */
  driveGuessed: boolean;
  arrivalStart: Date;
  arrivalEnd: Date;
}

export interface RoutePlan {
  stops: PlannedStop[];
  /** Driving in the new order, and in the current (start time) order, over the stops on the map. */
  driveMinutes: number;
  driveMinutesBefore: number;
  /** When the last job now ends. */
  finish: Date;
  /** True when the last job ends after the crew's day end. */
  overtime: boolean;
  /** Ids of stops whose address isn't on the map. */
  unplaced: string[];
}

export interface PlanOptions {
  /** When the crew's day starts and ends (the crew's hours on that day). */
  dayStart: Date;
  dayEnd: Date;
  /** Drive times between the shop (when known, it comes first) and the stops on the map, in the order given. */
  times: DriveTimes;
  /** True when times[0] is the shop. */
  fromShop: boolean;
}

/**
 * Plans a crew's day. `stops` should be in their current (start time) order;
 * the ones on the map come first in `times` after the shop, in that order.
 * The first job starts at the crew's day start plus the drive from the shop
 * (or at the day start), each next job when the crew gets there, rounded up to
 * a quarter hour, and each keeps its length.
 */
export function planRoute(stops: readonly RouteStopInput[], opts: PlanOptions): RoutePlan {
  const placed = stops.filter((s) => s.point);
  const unplaced = stops.filter((s) => !s.point);
  const offset = opts.fromShop ? 1 : 0;
  const from = opts.fromShop ? 0 : null;
  const m = opts.times.minutes;
  const current = placed.map((_, i) => i + offset);
  const order = bestOrder(current, m, from);
  const sequence = [...order.map((i) => ({ stop: placed[i - offset], matrix: i })), ...unplaced.map((stop) => ({ stop, matrix: null as number | null }))];

  const out: PlannedStop[] = [];
  let clock = new Date(opts.dayStart);
  let prev: number | null = from;
  sequence.forEach(({ stop, matrix }, k) => {
    const guessed = matrix === null || (prev === null && k > 0);
    const drive = matrix !== null && prev !== null ? m[prev][matrix] : k === 0 && !opts.fromShop ? 0 : UNKNOWN_DRIVE_MINUTES;
    const arrival = roundUp(new Date(clock.getTime() + drive * 60_000));
    const length = stop.end.getTime() - stop.start.getTime();
    const end = new Date(arrival.getTime() + length);
    const win = arrivalWindow(arrival, k);
    out.push({ id: stop.id, order: k + 1, start: arrival, end, driveMinutes: drive, driveGuessed: guessed && !(k === 0 && !opts.fromShop), arrivalStart: win.start, arrivalEnd: win.end });
    clock = end;
    prev = matrix;
  });

  const finish = out.length ? out[out.length - 1].end : new Date(opts.dayStart);
  return {
    stops: out,
    driveMinutes: pathMinutes(order, m, from),
    driveMinutesBefore: pathMinutes(current, m, from),
    finish,
    overtime: finish > opts.dayEnd,
    unplaced: unplaced.map((s) => s.id),
  };
}

function roundUp(d: Date): Date {
  const step = START_STEP_MINUTES * 60_000;
  return new Date(Math.ceil(d.getTime() / step) * step);
}
