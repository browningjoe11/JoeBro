import { useMemo, useState } from "react";
import type { CompletionReport } from "../../core/completion";
import { useCurrentUser } from "../../core/currentUser";
import { logoAsPng } from "../../core/estimate";
import { buildJobReport, downloadJobReportPdf, jobReportFileName, loadReportImages, reportPhotos, type JobReportOptions } from "../../core/jobReport";
import { photoDay, TAG_LABELS, type TicketPhoto } from "../../core/photos";
import { useSettings } from "../../core/settings";
import type { Person } from "../../core/tickets";
import { Button, Sheet, TextAreaField } from "../../ui";
import "./jobReport.css";

const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

export interface JobReportTicket {
  number: number;
  title: string;
  customer: string;
  site: string;
  phone?: string;
  email?: string;
}

/** The office makes the customer report; techs fill in the completion report it comes from. */
export const canMakeJobReport = (role: string) => role !== "technician";

/**
 * "Customer report": the finished job written up for the customer as a PDF, from the
 * completion report and the before and after photos. The office can add a note, leave
 * photos off and choose whether unfinished items print. The tech's office notes never do.
 */
export function JobReportSheet({
  report,
  photos,
  ticket,
  people = [],
  onClose,
  download = downloadJobReportPdf,
}: {
  report: CompletionReport;
  photos: TicketPhoto[];
  ticket: JobReportTicket;
  people?: Person[];
  onClose: () => void;
  /** Swapped in tests. */
  download?: typeof downloadJobReportPdf;
}) {
  const { company } = useSettings();
  const [note, setNote] = useState("");
  const [showNotDone, setShowNotDone] = useState(true);
  const [leaveOut, setLeaveOut] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState("");

  const shown = useMemo(() => reportPhotos(report, photos), [report, photos]);
  const notDone = report.scope.filter((i) => !i.done);
  const technician = report.completedBy ? (people.find((p) => p.id === report.completedBy)?.name ?? "") : "";
  const options: JobReportOptions = { note, showNotDone, leaveOut: [...leaveOut] };
  const picked = shown.filter((p) => !leaveOut.has(p.id)).length;

  const toggle = (id: string) =>
    setLeaveOut((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function make() {
    setBusy(true);
    setError("");
    setMade("");
    try {
      const doc = buildJobReport({ report, photos, ticket, company, technician, options });
      const [logo, images] = await Promise.all([logoAsPng(company.logoDataUrl), loadReportImages(doc)]);
      const name = jobReportFileName(doc);
      await download(doc, name, { logo, images });
      const missing = picked - images.size;
      setMade(missing > 0 ? `Saved ${name}. ${missing} photo${missing === 1 ? "" : "s"} couldn't be loaded and show as a note.` : `Saved ${name} to your downloads.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Customer job report"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button variant="primary" onClick={() => void make()} disabled={busy}>
            {busy ? "Making the PDF…" : "Download PDF"}
          </Button>
        </>
      }
    >
      <div className="jobreport">
        <p className="settings-help">
          A PDF for {ticket.customer || "the customer"}: the job details, the work completed{report.number > 1 ? ` (from report ${report.number})` : ""}, the scope of work, the before and after photos and any daily update photos, day by day. Prices and the
          tech's notes for the office are left off.
        </p>

        <TextAreaField
          label="Note to the customer (optional)"
          hint="Printed under the work list. For example: care tips, warranty, or what happens next."
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
        />

        {notDone.length > 0 && (
          <label className="jobreport-check">
            <input type="checkbox" checked={showNotDone} onChange={(e) => setShowNotDone(e.target.checked)} />
            <span>
              Show what's still to do ({notDone.length} item{notDone.length === 1 ? "" : "s"} not done)
            </span>
          </label>
        )}

        <fieldset className="jobreport-photos">
          <legend>
            Photos on the report <span className="jobreport-count">{shown.length ? `${picked} of ${shown.length}` : ""}</span>
          </legend>
          {shown.length ? (
            <ul>
              {shown.map((p) => (
                <li key={p.id}>
                  <label className={`jobreport-photo${leaveOut.has(p.id) ? " jobreport-photo--off" : ""}`}>
                    <input type="checkbox" checked={!leaveOut.has(p.id)} onChange={() => toggle(p.id)} aria-label={`Include ${TAG_LABELS[p.tag].toLowerCase()} photo${p.caption ? `: ${p.caption}` : ""}`} />
                    <img src={p.thumbUrl || p.url} alt="" loading="lazy" />
                    <span className="jobreport-tag">
                      {TAG_LABELS[p.tag]}
                      {p.tag === "progress" && <span className="jobreport-day"> · {SHORT_DAY.format(new Date(`${photoDay(p)}T12:00:00Z`))}</span>}
                    </span>
                    {p.caption && <span className="jobreport-cap">{p.caption}</span>}
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings-help">No photos were on the job when it was marked complete, so the report has none.</p>
          )}
        </fieldset>

        {made && (
          <p className="jobreport-done" role="status">
            {made}
          </p>
        )}
        {error && (
          <p className="settings-error" role="alert">
            Couldn't make the PDF: {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** The button that opens the sheet, shown to office roles next to a completion report. */
export function JobReportButton(props: { report: CompletionReport; photos: TicketPhoto[]; ticket: JobReportTicket; people?: Person[] }) {
  const user = useCurrentUser();
  const [open, setOpen] = useState(false);
  if (!canMakeJobReport(user.role)) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        Customer report (PDF)
      </Button>
      {open && <JobReportSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
