/** "progress" is a daily update photo on a job that runs more than one day. */
export type PhotoTag = "before" | "progress" | "after";

export const PHOTO_TAGS: readonly PhotoTag[] = ["before", "progress", "after"];
export const TAG_LABELS: Record<PhotoTag, string> = { before: "Before", progress: "Daily update", after: "After" };
/** "a before photo", "a daily update photo", "an after photo" */
export const TAG_ARTICLE: Record<PhotoTag, string> = { before: "a before", progress: "a daily update", after: "an after" };
/** Longest caption the table takes. */
export const CAPTION_MAX = 280;

/** One before or after photo on a ticket (a ticket_photos row), with links to show it. */
export interface TicketPhoto {
  id: string;
  ticketId: string;
  tag: PhotoTag;
  caption: string;
  /** Link to the shrunk photo. Signed and short-lived for the real database. */
  url: string;
  /** Link to the small thumbnail used in lists. */
  thumbUrl: string;
  width: number | null;
  height: number | null;
  bytes: number | null;
  takenAt: string | null;
  uploadedBy: string | null;
  createdAt: string;
}

/** A photo already shrunk on the device, ready to upload. */
export interface PreparedPhoto {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
  /** When the picture was taken, if the file says (its last-modified time). */
  takenAt: string | null;
}

export interface NewPhoto extends PreparedPhoto {
  tag: PhotoTag;
  caption?: string;
}

export interface PhotoPatch {
  tag?: PhotoTag;
  caption?: string;
}

export interface PhotosBackend {
  /** A ticket's photos, oldest first. */
  list(ticketId: string): Promise<TicketPhoto[]>;
  /** Uploads both files, then records the photo. Cleans up the files if recording fails. */
  add(ticketId: string, photo: NewPhoto): Promise<TicketPhoto>;
  update(photo: TicketPhoto, patch: PhotoPatch): Promise<TicketPhoto>;
  /** Removes the files and the record. */
  remove(photo: TicketPhoto): Promise<void>;
}

/** Splits a ticket's photos into before, daily update and after, each oldest first. */
export function byTag(photos: TicketPhoto[]): Record<PhotoTag, TicketPhoto[]> {
  const sorted = [...photos].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { before: sorted.filter((p) => p.tag === "before"), progress: sorted.filter((p) => p.tag === "progress"), after: sorted.filter((p) => p.tag === "after") };
}

/** "2 before · 3 after", with "· 6 daily" when there are daily update photos, or "" when there are none. */
export function photoSummary(photos: TicketPhoto[]): string {
  const { before, progress, after } = byTag(photos);
  if (!photos.length) return "";
  return `${before.length} before${progress.length ? ` · ${progress.length} daily` : ""} · ${after.length} after`;
}

/** Jobs are in Delaware, so a photo's day is the day there. */
const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const DAY_LABEL = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" });

/** When a photo was taken: the file's own time when it has a believable one, else when it was uploaded. */
export function photoTime(p: { takenAt: string | null; createdAt: string }): string {
  if (p.takenAt) {
    const t = Date.parse(p.takenAt);
    const up = Date.parse(p.createdAt);
    // A file time in the future or more than 60 days before upload is a wrong clock or a copied file.
    if (Number.isFinite(t) && (!Number.isFinite(up) || (t <= up + 5 * 60_000 && t >= up - 60 * 86_400_000))) return p.takenAt;
  }
  return p.createdAt;
}

/** "2026-12-08", the Delaware date a photo was taken. */
export function photoDay(p: { takenAt: string | null; createdAt: string }): string {
  return DAY_KEY.format(new Date(photoTime(p)));
}

/** "Monday, December 8, 2026" for a "2026-12-08" day. */
export function dayLabel(day: string): string {
  return DAY_LABEL.format(new Date(`${day}T12:00:00Z`));
}

export interface PhotoDay<T> {
  /** "2026-12-08" */
  day: string;
  /** "Monday, December 8, 2026" */
  label: string;
  photos: T[];
}

/** Photos grouped by the day they were taken, oldest day first, each day in the order taken. */
export function photosByDay<T extends { takenAt: string | null; createdAt: string }>(photos: T[]): PhotoDay<T>[] {
  const days = new Map<string, T[]>();
  for (const p of [...photos].sort((a, b) => photoTime(a).localeCompare(photoTime(b)))) {
    const d = photoDay(p);
    days.set(d, [...(days.get(d) ?? []), p]);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ day, label: dayLabel(day), photos: list }));
}

export function normalizeCaption(caption: string | undefined): string {
  return (caption ?? "").replace(/\s+/g, " ").trim().slice(0, CAPTION_MAX);
}
