import { combine, type CalendarEventPatch } from "../calendar";
import type { CrewDay, MapStop } from "../map/geo";
import type { GeoPoint } from "../map/types";
import { planRoute, type DriveTimes, type RoutePlan } from "./plan";

/** One crew's optimized day. */
export interface CrewPlan {
  key: string;
  plan: RoutePlan;
  /** True when drive times came from real roads. */
  roads: boolean;
  /** The crew's day end as "HH:MM", for the overtime note. */
  dayEnd: string;
}

/** Hours used for a crew whose hours aren't set. */
const DEFAULT_START = "08:00";
const DEFAULT_END = "17:00";

/**
 * Optimizes every crew's day on the map (bookings with no crew aren't routed:
 * they're usually different people). Each crew's route starts from the shop
 * when its position is known, at the crew's day start.
 */
export async function optimizeDay(
  days: readonly CrewDay[],
  dateKey: string,
  opts: { shop: GeoPoint | null; driveTimes: (points: readonly GeoPoint[]) => Promise<DriveTimes> },
): Promise<CrewPlan[]> {
  const out: CrewPlan[] = [];
  for (const d of days) {
    if (!d.crew || d.stops.length === 0) continue;
    const stops = d.stops.map((s) => ({ id: s.event.id, start: new Date(s.event.start), end: new Date(s.event.end), point: s.point }));
    const points = [...(opts.shop ? [opts.shop] : []), ...stops.flatMap((s) => (s.point ? [s.point] : []))];
    const times = await opts.driveTimes(points);
    const dayEnd = d.crew.dayEnd || DEFAULT_END;
    const plan = planRoute(stops, {
      dayStart: combine(dateKey, d.crew.dayStart || DEFAULT_START) ?? stops[0].start,
      dayEnd: combine(dateKey, dayEnd) ?? stops[stops.length - 1].end,
      times,
      fromShop: !!opts.shop,
    });
    out.push({ key: d.key, plan, roads: times.roads, dayEnd });
  }
  return out;
}

/** The saves that apply a plan: new times plus the route order, drive and arrival window on each booking. */
export function planPatches(plan: RoutePlan): { id: string; patch: CalendarEventPatch }[] {
  return plan.stops.map((s) => ({
    id: s.id,
    patch: {
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      routeOrder: s.order,
      driveMinutes: s.driveMinutes,
      arrivalStart: s.arrivalStart.toISOString(),
      arrivalEnd: s.arrivalEnd.toISOString(),
    },
  }));
}

/** The map's crew days as they would look with the plans applied (new order, numbers, times and windows). */
export function previewDays(days: readonly CrewDay[], plans: readonly CrewPlan[]): CrewDay[] {
  const byKey = new Map(plans.map((p) => [p.key, p.plan]));
  return days.map((d) => {
    const plan = byKey.get(d.key);
    if (!plan) return d;
    const byId = new Map(d.stops.map((s) => [s.event.id, s]));
    const stops: MapStop[] = plan.stops.flatMap((p) => {
      const s = byId.get(p.id);
      if (!s) return [];
      const event = {
        ...s.event,
        start: p.start.toISOString(),
        end: p.end.toISOString(),
        routeOrder: p.order,
        driveMinutes: p.driveMinutes,
        arrivalStart: p.arrivalStart.toISOString(),
        arrivalEnd: p.arrivalEnd.toISOString(),
      };
      return [{ ...s, event, n: p.order }];
    });
    return { ...d, stops };
  });
}
