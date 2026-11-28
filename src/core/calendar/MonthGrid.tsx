import { useRef, useState, type DragEvent, type MouseEvent } from "react";
import { eventsOnDay, formatTime, formatTimeRange, monthWeeks, moveTimes, sameDay, startOfDay, toDateKey } from "./time";
import { eventColor, type CalendarEvent, type EventColor } from "./types";

export interface MonthGridProps {
  /** Any day in the month to show. Also the selected day (highlighted; listed under the grid on phones). */
  anchor: Date;
  events: readonly CalendarEvent[];
  /** Turns on dragging a booking to another day (PC). */
  editable: boolean;
  /** Bookings listed in a day before "+N more". */
  maxPerDay?: number;
  /** A booking clicked or opened with the keyboard. */
  onOpen?: (event: CalendarEvent) => void;
  /** The date number or "+N more" clicked: open that day. */
  onOpenDay?: (day: Date) => void;
  /** Empty space in a day clicked. */
  onPickDay?: (day: Date) => void;
  /** A booking dropped on another day; times of day and length are kept. */
  onChange?: (event: CalendarEvent, times: { start: Date; end: Date }) => void;
  colorFor?: (event: CalendarEvent) => EventColor;
  /** Short extra line, such as the crew's name. Read out, and shown in the phone list. */
  detailFor?: (event: CalendarEvent) => string | undefined;
}

const DAY_MS = 86_400_000;
const LONG = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
const HEADS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayDiff = (a: Date, b: Date) => Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / DAY_MS);

/** "9 AM" when it starts that day, "Cont." when it began the day before. */
function startLabel(e: CalendarEvent, day: Date) {
  const s = new Date(e.start);
  return s < startOfDay(day) ? "Cont." : formatTime(s);
}

/**
 * A month of Monday-to-Sunday weeks with each day's bookings, colored and
 * striped like the time grid. On PC a booking can be dragged to another day.
 * On phones each day shows colored dots, and the selected day's bookings are
 * listed under the grid.
 */
export function MonthGrid({ anchor, events, editable, maxPerDay = 3, onOpen, onOpenDay, onPickDay, onChange, colorFor = (e) => eventColor(e), detailFor }: MonthGridProps) {
  const weeks = monthWeeks(anchor);
  const month = anchor.getMonth();
  const today = new Date();
  const drag = useRef<{ event: CalendarEvent; from: Date } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const selected = eventsOnDay(events, anchor);

  const label = (e: CalendarEvent) => {
    const detail = detailFor?.(e);
    return `${e.title}, ${formatTimeRange(new Date(e.start), new Date(e.end))}${e.status === "tentative" ? ", tentative" : ""}${detail ? `, ${detail}` : ""}`;
  };
  const classes = (e: CalendarEvent, extra: string) => ["ev", extra, `ev--${colorFor(e)}`, e.status === "tentative" ? "ev--tentative" : "", editable ? "ev--editable" : ""].filter(Boolean).join(" ");

  const drop = (ev: DragEvent, day: Date) => {
    ev.preventDefault();
    setOver(null);
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const delta = dayDiff(day, d.from);
    if (delta !== 0) onChange?.(d.event, moveTimes(new Date(d.event.start), new Date(d.event.end), delta, 0));
  };

  return (
    <div className="mg-wrap">
      <div className="mg" aria-label="Month">
        <div className="mg-head" aria-hidden="true">
          {HEADS.map((h) => (
            <div key={h} className="mg-dow">
              <span className="mg-dow-long">{h}</span>
              <span className="mg-dow-short">{h[0]}</span>
            </div>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={toDateKey(week[0])} className="mg-week">
            {week.map((day) => {
              const key = toDateKey(day);
              const list = eventsOnDay(events, day);
              const shown = list.length > maxPerDay ? list.slice(0, maxPerDay - 1) : list;
              const more = list.length - shown.length;
              const name = LONG.format(day);
              return (
                <div
                  key={key}
                  role="group"
                  aria-label={`${name}, ${list.length} booking${list.length === 1 ? "" : "s"}`}
                  className={[
                    "mg-day",
                    day.getMonth() !== month ? "is-other" : "",
                    sameDay(day, today) ? "is-today" : "",
                    sameDay(day, anchor) ? "is-selected" : "",
                    over === key ? "is-over" : "",
                    day.getDay() === 0 || day.getDay() === 6 ? "is-weekend" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={(e: MouseEvent) => {
                    // On a phone the date and dots let taps through to the day; on PC only empty space picks it.
                    if (!(e.target as HTMLElement).closest("button, [role=button]")) onPickDay?.(day);
                  }}
                  onDragOver={(e) => {
                    if (!drag.current) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (over !== key) setOver(key);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === key ? null : o));
                  }}
                  onDrop={(e) => drop(e, day)}
                >
                  <button type="button" className="mg-date" onClick={() => onOpenDay?.(day)} aria-label={`Open ${name}`}>
                    {day.getDate() === 1 ? `${new Intl.DateTimeFormat("en-US", { month: "short" }).format(day)} 1` : day.getDate()}
                  </button>
                  <div className="mg-events">
                    {shown.map((e) => (
                      <div
                        key={e.id}
                        className={classes(e, "mg-ev ev--short")}
                        role="button"
                        tabIndex={0}
                        aria-label={label(e)}
                        title={label(e)}
                        draggable={editable}
                        onDragStart={(d) => {
                          drag.current = { event: e, from: day };
                          d.dataTransfer.effectAllowed = "move";
                          d.dataTransfer.setData("text/plain", e.id);
                        }}
                        onDragEnd={() => {
                          drag.current = null;
                          setOver(null);
                        }}
                        onClick={() => onOpen?.(e)}
                        onKeyDown={(k) => {
                          if (k.key === "Enter" || k.key === " ") {
                            k.preventDefault();
                            onOpen?.(e);
                          }
                        }}
                      >
                        <span className="ev-time">{startLabel(e, day)}</span>
                        <span className="ev-title">{e.title}</span>
                      </div>
                    ))}
                    {more > 0 && (
                      <button type="button" className="mg-more" onClick={() => onOpenDay?.(day)} aria-label={`${more} more on ${name}`}>
                        +{more} more
                      </button>
                    )}
                  </div>
                  {list.length > 0 && (
                    <div className="mg-dots" aria-hidden="true">
                      {list.slice(0, 4).map((e) => (
                        <i key={e.id} className={`mg-dot ev--${colorFor(e)}${e.status === "tentative" ? " ev--tentative" : ""}`} />
                      ))}
                      {list.length > 4 && <span className="mg-dot-more">+{list.length - 4}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <section className="mg-agenda" aria-label={`Bookings on ${LONG.format(anchor)}`}>
        <h3 className="mg-agenda-title">
          {LONG.format(anchor)}
          <button type="button" className="mg-agenda-open" onClick={() => onOpenDay?.(anchor)}>
            Open day
          </button>
        </h3>
        {selected.length === 0 ? (
          <p className="muted mg-agenda-empty">No bookings.</p>
        ) : (
          <ul className="mg-agenda-list">
            {selected.map((e) => {
              const detail = detailFor?.(e);
              return (
                <li key={e.id}>
                  <button type="button" className={classes(e, "mg-agenda-ev")} onClick={() => onOpen?.(e)} aria-label={label(e)}>
                    <span className="ev-time">{formatTimeRange(new Date(e.start), new Date(e.end))}</span>
                    <span className="ev-title">{e.title}</span>
                    {(detail || e.site) && <span className="ev-meta">{[detail, e.site].filter(Boolean).join(" · ")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
