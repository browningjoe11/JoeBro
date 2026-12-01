import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ACTIVITY_TYPES,
  CONTACT_METHODS,
  CONTACT_SUMMARY_MAX,
  actorsIn,
  checkContactLog,
  countByType,
  filterActivity,
  isFiltered,
  NO_FILTER,
  SYSTEM_ACTOR,
  type ActivityFilter,
  type ContactDirection,
  type ContactLog,
  type ContactMethod,
} from "../../core/activity";
import type { Person, TicketEvent } from "../../core/tickets";
import { Button, SelectField, Sheet, TextAreaField, TextField } from "../../ui";
import { Timeline } from "./Timeline";

/** Who / what / from / to pickers for an activity list. */
export function ActivityFilters({
  value,
  onChange,
  events,
  people,
  datesRequired = false,
}: {
  value: ActivityFilter;
  onChange: (f: ActivityFilter) => void;
  /** The unfiltered entries, so the pickers only offer people and types that appear. */
  events: TicketEvent[];
  people: Map<string, Person>;
  /** The Activity log page always asks the database for a date range. */
  datesRequired?: boolean;
}) {
  const { ids, hasSystem } = useMemo(() => actorsIn(events), [events]);
  const counts = useMemo(() => countByType(events), [events]);
  const named = ids
    .map((id) => ({ id, name: people.get(id)?.name ?? "A former team member" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Keep a picked person in the list even when the current entries don't include them.
  if (value.actor && value.actor !== SYSTEM_ACTOR && !ids.includes(value.actor)) named.push({ id: value.actor, name: people.get(value.actor)?.name ?? "Someone" });
  const set = (patch: Partial<ActivityFilter>) => onChange({ ...value, ...patch });
  return (
    <div className="toolbar activity-filters" role="group" aria-label="Filter activity">
      <SelectField label="Who" value={value.actor} onChange={(e) => set({ actor: e.target.value })}>
        <option value="">Anyone</option>
        {named.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        {(hasSystem || value.actor === SYSTEM_ACTOR) && <option value={SYSTEM_ACTOR}>The system or the customer</option>}
      </SelectField>
      <SelectField label="What" value={value.type} onChange={(e) => set({ type: e.target.value as ActivityFilter["type"] })}>
        <option value="">Everything</option>
        {ACTIVITY_TYPES.filter((t) => counts[t.id] || value.type === t.id).map((t) => (
          <option key={t.id} value={t.id}>
            {t.label} ({counts[t.id] ?? 0})
          </option>
        ))}
      </SelectField>
      <TextField label="From" type="date" value={value.from} max={value.to || undefined} required={datesRequired} onChange={(e) => set({ from: e.target.value })} />
      <TextField label="To" type="date" value={value.to} min={value.from || undefined} required={datesRequired} onChange={(e) => set({ to: e.target.value })} />
      {!datesRequired && isFiltered(value) && (
        <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTER)}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

/** A ticket's or customer's activity with filters above it. */
export function ActivityLog<E extends TicketEvent>({
  events,
  people,
  context,
  empty,
  previewCount,
}: {
  events: E[];
  people: Map<string, Person>;
  context?: (e: E) => ReactNode;
  empty?: string;
  /** Show only the newest few until "Show all" is pressed (filters always show every match). */
  previewCount?: number;
}) {
  const [filter, setFilter] = useState<ActivityFilter>(NO_FILTER);
  const [all, setAll] = useState(false);
  const matches = useMemo(() => filterActivity(events, filter), [events, filter]);
  const clipped = !!previewCount && !all && !isFiltered(filter) && matches.length > previewCount;
  const shown = clipped ? matches.slice(0, previewCount) : matches;
  return (
    <>
      {events.length > 1 && <ActivityFilters value={filter} onChange={setFilter} events={events} people={people} />}
      {isFiltered(filter) && (
        <p className="settings-help activity-count" aria-live="polite">
          Showing {matches.length} of {events.length} {events.length === 1 ? "entry" : "entries"}.
        </p>
      )}
      <Timeline events={shown} people={people} context={context} empty={isFiltered(filter) ? "Nothing matches these filters." : empty} />
      {clipped && (
        <Button variant="secondary" size="sm" onClick={() => setAll(true)}>
          Show all {matches.length} entries
        </Button>
      )}
    </>
  );
}

/** "2026-11-30T14:05" for a datetime-local field, in the reader's time zone. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Log a call, text, email or visit with the customer. */
export function LogContactSheet({
  open,
  customer,
  onClose,
  onSave,
}: {
  open: boolean;
  customer: string;
  onClose: () => void;
  onSave: (entry: ContactLog) => Promise<void>;
}) {
  const [method, setMethod] = useState<ContactMethod>("call");
  const [direction, setDirection] = useState<ContactDirection>("outgoing");
  const [summary, setSummary] = useState("");
  const [when, setWhen] = useState("");
  const [shownErrors, setShownErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMethod("call");
    setDirection("outgoing");
    setSummary("");
    setWhen(localInput(new Date()));
    setShownErrors(false);
    setError(null);
  }, [open]);

  const openedAt = useMemo(() => (open ? localInput(new Date()) : ""), [open]);
  // Leave "at" off when the time wasn't changed, so the entry's own time is used.
  const entry: ContactLog = { method, direction, summary, ...(when && when !== openedAt ? { at: new Date(when).toISOString() } : {}) };
  const problems = checkContactLog(entry);
  const has = Object.keys(problems).length > 0;

  async function save() {
    setShownErrors(true);
    if (has) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(entry);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Log a customer contact"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save to the log"}
          </Button>
        </>
      }
    >
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="settings-help">Record a call, text, email or visit with {customer || "the customer"} so the whole team can see it on this ticket.</p>
        <SelectField label="How" value={method} onChange={(e) => setMethod(e.target.value as ContactMethod)} error={shownErrors ? problems.method : undefined}>
          {CONTACT_METHODS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </SelectField>
        <SelectField label="Who reached out" value={direction} onChange={(e) => setDirection(e.target.value as ContactDirection)} error={shownErrors ? problems.direction : undefined}>
          <option value="outgoing">We contacted the customer</option>
          <option value="incoming">The customer contacted us</option>
        </SelectField>
        <TextField
          label="When"
          type="datetime-local"
          value={when}
          max={localInput(new Date())}
          onChange={(e) => setWhen(e.target.value)}
          hint="Change it if you're logging this later."
          error={shownErrors ? problems.at : undefined}
        />
        <TextAreaField
          label="What was said"
          rows={4}
          maxLength={CONTACT_SUMMARY_MAX}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="Went over the estimate; she wants to start after the holidays."
          error={shownErrors ? problems.summary : undefined}
        />
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Sheet>
  );
}
