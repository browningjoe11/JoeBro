import type { InvoiceState } from "../../core/invoice";
import type { Tone } from "../../ui";

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
/** "2027-05-03" as "May 3, 2027", the same day wherever the reader is. */
export const formatDay = (d: string) => (d ? day.format(new Date(`${d.slice(0, 10)}T12:00:00`)) : "");

export const STATE_TONES: Record<InvoiceState, Tone> = { void: "neutral", paid: "good", partly_paid: "info", overdue: "bad", open: "warn" };
