import { useEffect, useState } from "react";
import {
  overrideCaveats,
  overrideNeedsReason,
  overrideTargets,
  STAGE_LABELS,
  type Stage,
} from "../../core/tickets";
import { Button, SelectField, Sheet, TextAreaField } from "../../ui";

/** Admin escape hatch: put a ticket in any status without the usual step. */
export function StageOverrideSheet({
  open,
  from,
  onClose,
  onSave,
}: {
  open: boolean;
  from: Stage;
  onClose: () => void;
  onSave: (to: Stage, reason: string) => Promise<void>;
}) {
  const targets = overrideTargets(from);
  const [to, setTo] = useState<Stage>(targets[0]);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTo(overrideTargets(from)[0]);
      setReason("");
      setMissing(false);
      setError(null);
    }
  }, [open, from]);

  const caveats = overrideCaveats(from, to);
  async function save() {
    if (overrideNeedsReason(to) && !reason.trim()) return setMissing(true);
    setBusy(true);
    setError(null);
    try {
      await onSave(to, reason);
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
      title="Change status"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : `Move to ${STAGE_LABELS[to]}`}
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
        <p className="settings-help">
          Now at <strong>{STAGE_LABELS[from]}</strong>. This sets the status directly and skips the usual step. The
          activity log shows it as an admin change.
        </p>
        <SelectField label="New status" value={to} onChange={(e) => setTo(e.target.value as Stage)}>
          {targets.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </SelectField>
        {caveats.length > 0 && (
          <ul className="override-caveats" aria-label="Skipped by this change">
            {caveats.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        )}
        <TextAreaField
          label={overrideNeedsReason(to) ? "Why was it lost?" : "Reason (optional)"}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          hint="Shown with the change in the activity log."
          error={missing ? "Say why the job was lost." : (error ?? undefined)}
        />
      </form>
    </Sheet>
  );
}
