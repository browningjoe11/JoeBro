import type { CalendarEvent, EventColor } from "../calendar/types";
import type { Stage } from "../tickets";
import type { DayOwner } from "./myDay";

/**
 * Offline My Day (chunk L2d). Each day My Day loads (today, and tomorrow in the
 * background) is saved on the phone, so a tech with no signal can still read
 * every stop: times, customer, phone, address, site notes, scope and the
 * office's notes. Kept in localStorage per login; cleared on sign-out.
 */

/** Everything a tech needs at one stop: the booking, plus the ticket's customer, scope and site. */
export interface Stop {
  event: CalendarEvent;
  title: string;
  customer: string;
  phone: string;
  address: string;
  accessNotes: string;
  scope: string;
  ticketNumber: number | null;
  /** The ticket's id, for its photos and added work. */
  ticketId: string | null;
  /** The ticket's stage and trade, for onsite upsells. */
  stage: Stage | null;
  trade: string;
}

/** The crew a day belongs to, kept so the chip still shows when crews can't load. */
export interface SavedCrew {
  id: string;
  name: string;
  color: EventColor;
}

/** One saved day for one owner. */
export interface SavedDay {
  v: 1;
  owner: string;
  /** YYYY-MM-DD. */
  day: string;
  /** When the copy was taken (ISO). */
  savedAt: string;
  stops: Stop[];
}

/** The last crew My Day showed for this login, so it opens on the right crew with no signal. */
export interface RememberedOwner {
  crewId: string | null;
  crew: SavedCrew | null;
}

export interface OfflineDayStore {
  load(owner: DayOwner, day: string): SavedDay | null;
  /** Saves the day and drops saved days before `today`. Never throws (a full phone just skips saving). */
  save(owner: DayOwner, day: string, stops: Stop[], now?: Date, today?: string): SavedDay | null;
  lastOwner(): RememberedOwner | null;
  rememberOwner(owner: RememberedOwner): void;
}

/** All My Day keys start with this, so sign-out can clear them. */
export const OFFLINE_PREFIX = "joebros.myday.v1.";

/** Stable key for whose day it is. */
export function ownerKey(owner: DayOwner): string {
  return `${owner.crewId ?? "-"}~${owner.profileId ?? "-"}`;
}

function dayKeyOf(user: string, owner: DayOwner, day: string): string {
  return `${OFFLINE_PREFIX}${user}.day.${ownerKey(owner)}.${day}`;
}

function isSavedDay(x: unknown): x is SavedDay {
  const d = x as SavedDay;
  return !!d && d.v === 1 && typeof d.day === "string" && typeof d.savedAt === "string" && Array.isArray(d.stops);
}

/** Saved days for one login (`userId` null = preview mode). */
export function localDayStore(userId: string | null, storage: Storage | null = safeLocalStorage()): OfflineDayStore {
  const user = userId ?? "preview";
  const ownerKeyName = `${OFFLINE_PREFIX}${user}.owner`;
  const read = (key: string): unknown => {
    try {
      const raw = storage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };
  return {
    load(owner, day) {
      const d = read(dayKeyOf(user, owner, day));
      return isSavedDay(d) && d.day === day && d.owner === ownerKey(owner) ? d : null;
    },
    save(owner, day, stops, now = new Date(), today) {
      if (!storage) return null;
      const saved: SavedDay = { v: 1, owner: ownerKey(owner), day, savedAt: now.toISOString(), stops };
      try {
        if (today) pruneBefore(storage, `${OFFLINE_PREFIX}${user}.day.`, today);
        storage.setItem(dayKeyOf(user, owner, day), JSON.stringify(saved));
        return saved;
      } catch {
        return null;
      }
    },
    lastOwner() {
      const o = read(ownerKeyName) as RememberedOwner | null;
      return o && typeof o === "object" && "crewId" in o ? o : null;
    },
    rememberOwner(owner) {
      try {
        storage?.setItem(ownerKeyName, JSON.stringify(owner));
      } catch {
        // Nothing to do: the next load tries again.
      }
    },
  };
}

/** Drops saved days older than `today` (YYYY-MM-DD) under one login's prefix. */
function pruneBefore(storage: Storage, prefix: string, today: string) {
  const old: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k?.startsWith(prefix)) continue;
    const day = k.slice(k.lastIndexOf(".") + 1);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < today) old.push(k);
  }
  old.forEach((k) => storage.removeItem(k));
}

/** Removes every saved day and remembered crew on this phone (sign-out). Customer details shouldn't outlive the login. */
export function clearOfflineDays(storage: Storage | null = safeLocalStorage()) {
  if (!storage) return;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(OFFLINE_PREFIX)) keys.push(k);
  }
  keys.forEach((k) => storage.removeItem(k));
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const SAVED_TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const SAVED_DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });

/** "7:42 AM today", "6:05 PM yesterday", or "3:10 PM Mon, Dec 8". */
export function savedWhen(savedAt: string, now: Date = new Date()): string {
  const at = new Date(savedAt);
  if (Number.isNaN(at.getTime())) return "at an unknown time";
  const time = SAVED_TIME.format(at);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff === 0) return `${time} today`;
  if (diff === 1) return `${time} yesterday`;
  return `${time} ${SAVED_DAY.format(at)}`;
}
