import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { dayRange, daysBefore, filterActivity, localDay, SYSTEM_ACTOR, type ActivityFilter, type ActivityType } from "../../core/activity";
import { ModulePage } from "../../core/ModulePage";
import type { ModuleDefinition } from "../../core/modules";
import { useTickets, type ActivityEntry, type Person } from "../../core/tickets";
import { ActivityFilters } from "../tickets/ActivityLog";
import { Timeline } from "../tickets/Timeline";

const LIMIT = 1000;

/** L3: every ticket's activity in one list, filtered by who, what and when. Filters live in the URL so a view can be shared. */
function ActivityPage() {
  const backend = useTickets();
  const [params, setParams] = useSearchParams();
  const today = localDay(new Date().toISOString());
  const filter: ActivityFilter = {
    actor: params.get("who") ?? "",
    type: (params.get("type") ?? "") as ActivityType | "",
    from: params.get("from") || daysBefore(today, 6),
    to: params.get("to") || today,
  };
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<Map<string, Person>>(new Map());

  useEffect(() => {
    backend
      .people()
      .then((p) => setPeople(new Map(p.map((x) => [x.id, x]))))
      .catch(() => setPeople(new Map()));
  }, [backend]);

  const validRange = !!filter.from && !!filter.to && filter.from <= filter.to;
  useEffect(() => {
    if (!validRange) return;
    let live = true;
    setEntries(null);
    backend
      .activity({ ...dayRange(filter.from, filter.to), limit: LIMIT })
      .then((rows) => {
        if (!live) return;
        setEntries(rows);
        setError(null);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [backend, filter.from, filter.to, validRange]);

  const shown = useMemo(() => (entries ? filterActivity(entries, filter) : []), [entries, filter.actor, filter.type, filter.from, filter.to]); // eslint-disable-line react-hooks/exhaustive-deps

  function change(f: ActivityFilter) {
    const next = new URLSearchParams();
    if (f.actor) next.set("who", f.actor);
    if (f.type) next.set("type", f.type);
    if (f.from) next.set("from", f.from);
    if (f.to) next.set("to", f.to);
    setParams(next, { replace: true });
  }

  const who = filter.actor === SYSTEM_ACTOR ? "the system or customers" : filter.actor ? (people.get(filter.actor)?.name ?? "this person") : null;

  return (
    <ModulePage title="Activity log" description="Everything that happened on every ticket: who did it and when.">
      <ActivityFilters value={filter} onChange={change} events={entries ?? []} people={people} datesRequired />
      {!validRange ? (
        <p className="settings-error" role="alert">
          Pick a From date on or before the To date.
        </p>
      ) : error ? (
        <p className="settings-error" role="alert">
          Couldn't load the activity: {error}
        </p>
      ) : entries === null ? (
        <p className="settings-help">Loading…</p>
      ) : (
        <>
          <p className="settings-help activity-count" aria-live="polite">
            {shown.length} {shown.length === 1 ? "entry" : "entries"}
            {who ? ` by ${who}` : ""}.
            {entries.length >= LIMIT && " Only the newest 1,000 in these dates are loaded; pick fewer days to see the rest."}
          </p>
          <Timeline
            events={shown}
            people={people}
            empty="Nothing happened in these dates with these filters."
            context={(e) =>
              e.ticketNumber ? (
                <>
                  on <Link to={`/tickets/${e.ticketNumber}`}>#{e.ticketNumber} {e.ticketTitle}</Link>
                </>
              ) : null
            }
          />
        </>
      )}
    </ModulePage>
  );
}

export const activityModule: ModuleDefinition = {
  id: "activity",
  label: "Activity log",
  description: "Everything that happened on every ticket: who did it and when.",
  icon: "activity",
  group: "admin",
  order: 82,
  roles: ["admin"],
  Page: ActivityPage,
};
