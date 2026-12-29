import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { OUTCOMES, PURPOSES, shiftDate, shortDate, ui, useRefreshChamber } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

/** What happened in court, and the next date. */
export function HearingForm({ caseId, title, date: startDate, today, onClose }: { caseId: string; title: string; date: string; today: string; onClose: () => void }) {
  const { session } = useAuth();
  const { toast } = useToast();
  const refresh = useRefreshChamber();
  const [date, setDate] = useState(startDate);
  const [outcome, setOutcome] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [nextPurpose, setNextPurpose] = useState("");
  const [note, setNote] = useState("");
  const disposed = outcome === "disposed";
  const save = useMutation({
    mutationFn: () => workspaceRequest<{ historyOnly: boolean }>(`/api/my-chamber/cases/${caseId}/hearings`, session?.token, {
      method: "POST", body: JSON.stringify({ date, outcome, note, nextDate: disposed ? null : nextDate, nextPurpose: disposed || !nextDate ? null : nextPurpose }),
    }),
    onSuccess: async ({ historyOnly }) => {
      await refresh();
      toast({ title: "Hearing saved", description: historyOnly ? "Added to the history. The current dates did not change." : disposed ? "The case is marked disposed." : nextDate ? `Next date: ${shortDate(nextDate)}` : undefined });
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto border-border bg-card p-6 sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl text-foreground">What happened in court?</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <form className="space-y-5" onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }}>
          <label className="block text-sm font-semibold">Date of hearing<input type="date" required max={today} className={ui.field} value={date} onChange={(event) => setDate(event.target.value)} /></label>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Result</legend>
            <div className="flex flex-wrap gap-2">
              {Object.entries(OUTCOMES).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={outcome === key} onClick={() => setOutcome(key)} className={`${ui.quiet} aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground`}>{label}</button>
              ))}
            </div>
          </fieldset>
          {disposed ? null : (
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-semibold">Next date (NDOH)<input type="date" min={date ? shiftDate(date, 1) : undefined} className={ui.field} value={nextDate} onChange={(event) => setNextDate(event.target.value)} /></label>
              <label className="block text-sm font-semibold">Next date is for
                <select className={ui.field} disabled={!nextDate} value={nextPurpose} onChange={(event) => setNextPurpose(event.target.value)}>
                  <option value="">Not decided</option>
                  {Object.entries(PURPOSES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
            </div>
          )}
          {!disposed && nextDate && new Date(nextDate).getUTCDay() === 0 ? <p role="status" className="text-sm font-semibold text-foreground">{shortDate(nextDate)} is a Sunday. Please check the date.</p> : null}
          <label className="block text-sm font-semibold">Note (optional)<textarea rows={3} maxLength={4000} className={ui.field} value={note} onChange={(event) => setNote(event.target.value)} /></label>
          {save.error ? <p role="alert" className="text-sm text-destructive">{save.error.message}</p> : null}
          <button className={`${ui.main} w-full`} disabled={!outcome || !date || save.isPending}>{save.isPending ? "Saving…" : "Save hearing"}</button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
