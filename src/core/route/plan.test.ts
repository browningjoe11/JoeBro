import { arrivalWindow, bestOrder, estimateDriveTimes, estimateMinutes, formatDrive, formatWindow, pathMinutes, planRoute, windowHours } from "./plan";
import { orsDriveTimes, parseOrsMatrix } from "./ors";

const DOVER = { lat: 39.1582, lng: -75.5244 };
const CAMDEN = { lat: 39.0946, lng: -75.5593 };
const MILFORD = { lat: 38.9126, lng: -75.428 };
const LEWES = { lat: 38.7746, lng: -75.1393 };
const REHOBOTH = { lat: 38.7209, lng: -75.076 };

const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m);

describe("drive estimate", () => {
  it("is about the straight line times a road factor at 35 mph", () => {
    // Dover to Lewes is about 34 miles in a straight line; roads run about an hour and a quarter.
    const mins = estimateMinutes(DOVER, LEWES);
    expect(mins).toBeGreaterThan(60);
    expect(mins).toBeLessThan(90);
    expect(estimateDriveTimes([DOVER, LEWES]).minutes[0][0]).toBe(0);
  });
});

describe("best order", () => {
  const points = [DOVER, LEWES, CAMDEN, REHOBOTH, MILFORD];
  const m = estimateDriveTimes(points).minutes;

  it("visits towns along the way instead of zigzagging", () => {
    const order = bestOrder([0, 1, 2, 3, 4], m);
    expect(pathMinutes(order, m)).toBeLessThan(pathMinutes([0, 1, 2, 3, 4], m));
    // A straight run down Route 1: Dover end to Rehoboth end, in either direction.
    const names = order.map((i) => ["Dover", "Lewes", "Camden", "Rehoboth", "Milford"][i]);
    expect([names.join(" > "), [...names].reverse().join(" > ")]).toContain("Dover > Camden > Milford > Lewes > Rehoboth");
  });

  it("starts from the shop when there is one", () => {
    const withShop = estimateDriveTimes([REHOBOTH, DOVER, LEWES, MILFORD]).minutes;
    expect(bestOrder([1, 2, 3], withShop, 0)).toEqual([2, 3, 1]);
  });

  it("keeps the current order when nothing is better", () => {
    expect(bestOrder([0, 2, 4, 1, 3], m)).toEqual([0, 2, 4, 1, 3]);
    expect(bestOrder([3, 0], m)).toEqual([3, 0]);
  });

  it("finds a short path for a long day too", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ lat: 38.7 + i * 0.04, lng: -75.3 + (i % 2) * 0.01 }));
    const shuffled = [5, 0, 11, 3, 8, 1, 10, 6, 2, 9, 4, 7];
    const mm = estimateDriveTimes(many).minutes;
    const order = bestOrder(shuffled, mm);
    expect(order).toHaveLength(12);
    expect(new Set(order).size).toBe(12);
    expect(pathMinutes(order, mm)).toBeLessThanOrEqual(pathMinutes([...Array(12).keys()], mm) + 2);
  });
});

describe("arrival windows", () => {
  it("are 2 hours for the first two stops, then 3, then 4", () => {
    expect([0, 1, 2, 3, 4, 5].map(windowHours)).toEqual([2, 2, 3, 3, 4, 4]);
  });

  it("open at the planned arrival rounded down to the hour", () => {
    const w = arrivalWindow(at(8, 25), 0);
    expect(w.start).toEqual(at(8));
    expect(w.end).toEqual(at(10));
    expect(formatWindow(w.start, w.end)).toBe("8 – 10 AM");
    expect(formatWindow(at(11), at(13))).toBe("11 AM – 1 PM");
    expect(formatDrive(70)).toBe("1 h 10 min");
    expect(formatDrive(25)).toBe("25 min");
  });
});

describe("plan a crew's day", () => {
  const stops = [
    { id: "lewes", start: at(8), end: at(10), point: LEWES },
    { id: "dover", start: at(10, 30), end: at(12), point: DOVER },
    { id: "milford", start: at(13), end: at(14), point: MILFORD },
    { id: "nowhere", start: at(15), end: at(16), point: null },
  ];

  it("orders, re-times and gives every job a window", () => {
    const times = estimateDriveTimes([DOVER, LEWES, DOVER, MILFORD]); // shop in Dover
    const plan = planRoute(stops, { dayStart: at(7), dayEnd: at(16), times, fromShop: true });
    expect(plan.stops.map((s) => s.id)).toEqual(["dover", "milford", "lewes", "nowhere"]);
    expect(plan.stops.map((s) => s.order)).toEqual([1, 2, 3, 4]);
    expect(plan.driveMinutes).toBeLessThan(plan.driveMinutesBefore);

    const [first, second, third, last] = plan.stops;
    expect(first.driveMinutes).toBe(0);
    expect(first.start).toEqual(at(7));
    expect(first.end).toEqual(at(8, 30)); // keeps its 1.5 hours
    expect(second.start.getTime()).toBeGreaterThanOrEqual(first.end.getTime() + second.driveMinutes * 60_000);
    expect(second.start.getMinutes() % 15).toBe(0);
    expect(third.arrivalEnd.getTime() - third.arrivalStart.getTime()).toBe(3 * 3600_000);
    for (const s of plan.stops) {
      expect(s.arrivalStart.getTime()).toBeLessThanOrEqual(s.start.getTime());
      expect(s.arrivalEnd.getTime()).toBeGreaterThan(s.start.getTime());
    }
    expect(last).toMatchObject({ driveMinutes: 30, driveGuessed: true });
    expect(plan.unplaced).toEqual(["nowhere"]);
    expect(plan.finish).toEqual(last.end);
  });

  it("starts at the crew's day start with no shop, and flags a day that runs late", () => {
    const times = estimateDriveTimes([LEWES, DOVER, MILFORD]);
    const plan = planRoute(stops.slice(0, 3), { dayStart: at(8), dayEnd: at(12), times, fromShop: false });
    expect(plan.stops[0]).toMatchObject({ driveMinutes: 0, driveGuessed: false, start: at(8) });
    expect(plan.overtime).toBe(true);
  });
});

describe("OpenRouteService drive times", () => {
  it("reads minutes from the answer and falls back to the estimate without a key or on failure", async () => {
    expect(parseOrsMatrix({ durations: [[0, 610], [590, 0]] }, 2)).toEqual([[0, 11], [10, 0]]);
    expect(parseOrsMatrix({ durations: [[0, null], [1, 0]] }, 2)).toBeNull();

    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ durations: [[0, 1200], [1260, 0]] }) }));
    const roads = await orsDriveTimes("key", { fetch })([DOVER, LEWES]);
    expect(roads).toEqual({ minutes: [[0, 20], [21, 0]], roads: true });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).locations[0]).toEqual([DOVER.lng, DOVER.lat]);

    expect((await orsDriveTimes(undefined)([DOVER, LEWES])).roads).toBe(false);
    const down = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    expect((await orsDriveTimes("key", { fetch: down })([DOVER, LEWES])).roads).toBe(false);
  });
});
