/**
 * A calendar invite (.ics, RFC 5545) for a site visit, attached to the
 * confirmation email so the customer can add it to their own calendar.
 */

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Escapes text values: backslash, semicolon, comma and line breaks. */
export const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds lines longer than 75 octets, as the format asks. */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (new TextEncoder().encode(rest).length > 75) {
    let cut = 75;
    while (new TextEncoder().encode(rest.slice(0, cut)).length > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = " " + rest.slice(cut);
  }
  out.push(rest);
  return out.join("\r\n");
}

export interface VisitInvite {
  /** Stable id (the booking id), so a re-sent invite updates the same calendar entry. */
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  location: string;
  description: string;
  /** When the invite was made. */
  stamp?: Date;
}

export function visitIcs(v: VisitInvite): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rays FIXITOL//Site visits//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${v.uid}@joebros-site-visit`,
    `DTSTAMP:${utc(v.stamp ?? new Date())}`,
    `DTSTART:${utc(v.start)}`,
    `DTEND:${utc(v.end)}`,
    `SUMMARY:${icsText(v.summary)}`,
    ...(v.location.trim() ? [`LOCATION:${icsText(v.location.trim())}`] : []),
    ...(v.description.trim() ? [`DESCRIPTION:${icsText(v.description.trim())}`] : []),
    "STATUS:CONFIRMED",
    "TRANSP:OPAQUE",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** UTF-8 safe base64 for the email attachment. */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
