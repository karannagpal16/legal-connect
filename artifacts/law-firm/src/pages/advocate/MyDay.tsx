import { useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Link } from "wouter";
import { HearingForm } from "@/components/chamber/HearingForm";
import { CaseDialog } from "@/components/forms/CaseDialog";
import { useAuth } from "@/lib/auth";
import { useChamberIdentity } from "@/lib/chamberIdentity";
import { longDate, OUTCOMES, place, shiftDate, shortDate, ui, useRefreshChamber, type CaseBrief, type MyDayData } from "@/lib/chamberWork";
import { greetingFor, workspaceRequest } from "@/lib/workspace";

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className={ui.card}><div><h2 className="text-lg font-bold text-foreground">{title}</h2>{note ? <p className="text-sm text-muted-foreground">{note}</p> : null}</div>{children}</section>;
}

function CaseRow({ item, extra, action }: { item: CaseBrief; extra?: string; action?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
      <div className="min-w-0 flex-1 basis-60">
        <Link href={item.mine ? `/advocate/cases/${item.id}` : "/advocate/updates"} className="font-bold text-foreground underline-offset-4 hover:underline">{item.title}</Link>
        <p className="text-sm text-muted-foreground">{[place(item), item.mine ? "" : "Legal Connect case"].filter(Boolean).join(" · ")}</p>
        {extra ? <p className="text-sm font-semibold text-foreground">{extra}</p> : null}
      </div>
      {action}
    </li>
  );
}

/** The advocate's home page: today's hearings, what still needs a result, what is coming, and to-dos. */
export function MyDay() {
  const { session } = useAuth();
  const refresh = useRefreshChamber();
  const look = useChamberIdentity();
  const [date, setDate] = useState("");
  const [recording, setRecording] = useState<{ item: CaseBrief; date: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const { data, error } = useQuery({
    queryKey: ["my-day", session?.user.id, date],
    queryFn: () => workspaceRequest<MyDayData>(`/api/my-chamber/day?date=${date}`, session?.token),
    placeholderData: keepPreviousData,
  });
  const finish = useMutation({
    mutationFn: (task: MyDayData["tasks"][number]) => (task.caseId
      ? workspaceRequest(`/api/my-chamber/cases/${task.caseId}/tasks/${task.id}`, session?.token, { method: "PATCH", body: JSON.stringify({ done: true }) })
      : workspaceRequest(`/api/chamber/tasks/${task.id}/status`, session?.token, { method: "PATCH", body: JSON.stringify({ status: "completed" }) })),
    onSuccess: refresh,
  });

  const heading = <h1 className="font-serif text-3xl font-bold text-foreground">{greetingFor()}, {session?.user.name || "Counsel"}</h1>;
  if (error) return <div className="space-y-4">{heading}<p role="alert" className="text-destructive">{error.message}</p></div>;
  if (!data) return <div className="space-y-4">{heading}<p className="text-muted-foreground">Loading your day…</p></div>;

  const isToday = data.date === data.today;
  const record = (item: CaseBrief, on: string) => (item.mine ? <button type="button" className={ui.main} onClick={() => setRecording({ item, date: on })}>Record result</button> : null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>{heading}<p className="mt-1 text-muted-foreground">{longDate(data.date)}</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={ui.quiet} aria-label="Previous day" onClick={() => setDate(shiftDate(data.date, -1))}><ChevronLeft className="h-5 w-5" /></button>
          {isToday ? null : <button type="button" className={ui.quiet} onClick={() => setDate("")}>Today</button>}
          <input type="date" aria-label="Choose a day" className="min-h-[44px] rounded-lg border border-border bg-card px-3 text-foreground" value={data.date} onChange={(event) => event.target.value && setDate(event.target.value)} />
          <button type="button" className={ui.quiet} aria-label="Next day" onClick={() => setDate(shiftDate(data.date, 1))}><ChevronRight className="h-5 w-5" /></button>
          <button type="button" className={ui.main} onClick={() => setAdding(true)}><Plus className="h-5 w-5" /> Add case</button>
        </div>
      </div>

      {look.data && !look.identity ? (
        <section className={`${ui.card} sm:flex sm:items-center sm:justify-between sm:gap-6 sm:space-y-0`}>
          <div><h2 className="text-lg font-bold text-foreground">Make this your own chamber</h2><p className="text-muted-foreground">Add your visiting card. The app takes your firm's name, logo and colours, and so do your letters and invoices.</p></div>
          <Link href="/advocate/look" className={`${ui.main} shrink-0`}>Add my card</Link>
        </section>
      ) : null}

      {data.overdue.length ? (
        <Section title={`Needs a result (${data.overdue.length})`} note="The date has passed. Record what happened to set the next date.">
          <ul className="space-y-3">{data.overdue.map((item) => <CaseRow key={item.id} item={item} extra={`Was listed on ${shortDate(item.nextDate!)}`} action={record(item, item.nextDate!)} />)}</ul>
        </Section>
      ) : null}

      <Section title={isToday ? "Hearings today" : `Hearings on ${shortDate(data.date)}`}>
        {data.hearings.length ? (
          <ul className="space-y-3">{data.hearings.map((item) => (
            <CaseRow key={item.id} item={item} extra={item.outcome ? `${OUTCOMES[item.outcome] || item.outcome}${item.nextDate ? `. Next date ${shortDate(item.nextDate)}` : ""}` : undefined} action={!item.outcome && data.date <= data.today ? record(item, data.date) : null} />
          ))}</ul>
        ) : <p className="text-muted-foreground">{data.caseCount ? "No hearings on this day." : "Add your first case and its next date. It will appear here on the day."}</p>}
        {data.hasTeam ? <Link href="/advocate/court-day" className="inline-block font-semibold text-foreground underline underline-offset-4">Give hearings to your team</Link> : null}
      </Section>

      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Section title="Next 7 days">
          {data.coming.length ? <ul className="space-y-3">{data.coming.map((item) => <CaseRow key={item.id} item={item} extra={longDate(item.nextDate!)} />)}</ul> : <p className="text-muted-foreground">Nothing listed.</p>}
        </Section>
        <Section title="To do" note="Add to-dos from a case.">
          {finish.error ? <p role="alert" className="text-sm text-destructive">{finish.error.message}</p> : null}
          {data.tasks.length ? <ul className="space-y-1">{data.tasks.map((task) => (
            <li key={task.id}><label className="flex min-h-[44px] items-start gap-3 py-2">
              <input type="checkbox" className="mt-0.5 h-5 w-5" checked={false} disabled={finish.isPending} onChange={() => finish.mutate(task)} />
              <span><span className="font-semibold text-foreground">{task.title}</span><span className="block text-sm text-muted-foreground">{[task.caseTitle, task.due && `${task.due < data.today ? "Was due" : "Due"} ${shortDate(task.due)}`].filter(Boolean).join(" · ")}</span></span>
            </label></li>
          ))}</ul> : <p className="text-muted-foreground">Nothing to do.</p>}
        </Section>
      </div>

      {data.undated.length ? (
        <Section title={`No next date (${data.undated.length})`} note="These cases will not appear on any day until you add a date.">
          <ul className="space-y-3">{data.undated.map((item) => <CaseRow key={item.id} item={item} extra={item.lastDate ? `Last date ${shortDate(item.lastDate)}` : undefined} />)}</ul>
        </Section>
      ) : null}

      {recording ? <HearingForm caseId={recording.item.id} title={recording.item.title} date={recording.date} today={data.today} onClose={() => setRecording(null)} /> : null}
      <CaseDialog open={adding} onOpenChange={(open: boolean) => { setAdding(open); if (!open) refresh(); }} editingCase={null} />
    </div>
  );
}
