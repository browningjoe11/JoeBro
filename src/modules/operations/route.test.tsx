import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { addDays, memoryCalendar, startOfWeek, toDateKey } from "../../core/calendar";
import { memoryCrews, SAMPLE_CREW_IDS } from "../../core/crews";
import type { JobMapProps } from "../../core/map/JobMap";
import { memoryGeo } from "../../core/map";
import { memorySettings } from "../../core/settings";

vi.mock("../../core/map/JobMap", () => ({
  default: ({ days }: JobMapProps) => (
    <ol aria-label="Pins">
      {days.flatMap((d) => d.stops.filter((s) => s.point).map((s) => <li key={s.event.id}>{`${s.n} ${s.event.ticketLabel}`}</li>))}
    </ol>
  ),
}));

const thursday = addDays(startOfWeek(new Date()), 3);
const at = (h: number, m = 0) => {
  const d = new Date(thursday);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

/** Thursday for the remodel crew: Rehoboth (sample), then Dover, Lewes and Milford, which zigzags up and down Route 1. */
async function zigzagDay() {
  const cal = memoryCalendar();
  const job = { kind: "job" as const, status: "tentative" as const, crewId: SAMPLE_CREW_IDS.remodel };
  await cal.backend.create({ ...job, title: "Deck", start: at(13), end: at(14), ticketId: "t1" }, null);
  await cal.backend.create({ ...job, title: "Porch", start: at(14, 30), end: at(15, 30), ticketId: "t5" }, null);
  await cal.backend.create({ ...job, title: "Siding", start: at(16), end: at(17), ticketId: "t2" }, null);
  render(
    <MemoryRouter initialEntries={[`/operations?view=map&date=${toDateKey(thursday)}`]}>
      <App initialRole="operations" settings={memorySettings().backend} calendar={cal.backend} crews={memoryCrews().backend} geo={memoryGeo().backend} />
    </MemoryRouter>,
  );
  return cal;
}

const order = (region: HTMLElement) => within(region).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));

beforeEach(() => localStorage.clear());

describe("route optimizing", () => {
  it("previews a shorter order, then saves new times and an arrival window on every job", async () => {
    const cal = await zigzagDay();
    const remodel = await screen.findByRole("region", { name: "Remodel crew" });
    // Four addresses are looked up one after another; a busy CI runner can take over a second.
    await screen.findByText(/4 on the map/, {}, { timeout: 5000 });
    expect(order(remodel)).toEqual(["1. #1003 Bathroom refresh at rental", "2. #1001 Rebuild 12×16 back deck", "3. #1005 Screened porch addition", "4. #1002 Replace storm-damaged siding"]);

    await userEvent.click(screen.getByRole("button", { name: "Optimize day" }));
    const bar = await screen.findByRole("region", { name: "New route" });
    expect(bar).toHaveTextContent(/New route for 1 crew, 4 stops\. Driving .* \(was .*\)/);
    expect(bar).toHaveTextContent("Drive times are estimated from distance.");
    expect(order(remodel)).toEqual(["1. #1003 Bathroom refresh at rental", "2. #1005 Screened porch addition", "3. #1002 Replace storm-damaged siding", "4. #1001 Rebuild 12×16 back deck"]);
    expect(within(screen.getByRole("list", { name: "Pins" })).getAllByRole("listitem")[1]).toHaveTextContent("2 #1005");
    expect(within(remodel).getByText(/Runs past the crew's 4:30 PM finish/)).toBeInTheDocument();
    expect(within(remodel).getByRole("listitem", { name: /^1\. #1003/ })).toHaveTextContent("Arrival window 8 – 10 AM");
    // Nothing is saved until it's applied.
    expect(cal.all().some((e) => e.arrivalStart)).toBe(false);

    await userEvent.click(within(bar).getByRole("button", { name: "Apply new route" }));
    expect(await screen.findByText("New route saved. Every job has its arrival window.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "New route" })).not.toBeInTheDocument();
    const saved = cal.all().filter((e) => e.crewId === SAMPLE_CREW_IDS.remodel && e.routeOrder);
    expect(saved).toHaveLength(4);
    for (const e of saved) {
      expect(e.arrivalStart! <= e.start && e.start < e.arrivalEnd!).toBe(true);
    }
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Remodel crew" })).getAllByText(/^Arrival window/)).toHaveLength(4));
    expect(order(screen.getByRole("region", { name: "Remodel crew" }))[1]).toBe("2. #1005 Screened porch addition");
  });

  it("cancels without saving, and offers nothing to optimize on a day with no crew jobs", async () => {
    const cal = await zigzagDay();
    // Four addresses are looked up one after another; a busy CI runner can take over a second.
    await screen.findByText(/4 on the map/, {}, { timeout: 5000 });
    await userEvent.click(screen.getByRole("button", { name: "Optimize day" }));
    await userEvent.click(within(await screen.findByRole("region", { name: "New route" })).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "New route" })).not.toBeInTheDocument();
    expect(cal.all().some((e) => e.routeOrder)).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Previous day" }));
    await userEvent.click(screen.getByRole("button", { name: "Previous day" }));
    await userEvent.click(screen.getByRole("button", { name: "Previous day" }));
    expect(await screen.findByText("Nothing booked at a job site this day.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Optimize day" })).toBeDisabled();
  });
});
