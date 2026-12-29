import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { workspaceRequest } from "@/lib/workspace";
import { useToast } from "@/hooks/use-toast";

interface SharedCase { id: string; title: string; caseNumber: string; court: string; lastDate: string | null; nextDate: string | null }
interface DateHelp { cases: SharedCase[]; support: Array<{ id: string; title: string; until: string }> }
interface SupportCase { until: string; case: SharedCase & { status: string; notes: string | null }; updates: Array<{ message: string; created_at: string }> }

const field = "mt-1 block w-full rounded-lg border border-border bg-background p-3 text-foreground";
const button = "min-h-[44px] rounded-lg bg-primary px-5 font-bold text-primary-foreground disabled:opacity-60";
const time = (value: string) => new Date(value).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", timeStyle: "short" });

function DateRow({ item }: { item: SharedCase }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [lastDate, setLast] = useState(item.lastDate || "");
  const [nextDate, setNext] = useState(item.nextDate || "");
  const save = useMutation({
    mutationFn: () => workspaceRequest(`/api/admin/date-help/${item.id}`, session?.token, { method: "PUT", body: JSON.stringify({ lastDate, nextDate }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["date-help"] });
      toast({ title: "Dates saved", description: "The advocate has been told." });
    },
  });
  const changed = lastDate !== (item.lastDate || "") || nextDate !== (item.nextDate || "");
  return (
    <li className="rounded-2xl border border-border bg-card p-5">
      <h2 className="font-bold text-foreground">{item.title}</h2>
      <p className="text-sm text-muted-foreground">{item.caseNumber} · {item.court}</p>
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }} className="mt-4 grid items-end gap-4 sm:grid-cols-[1fr_1fr_auto]">
        <label className="text-sm font-semibold">Last date (LDOH)<input type="date" className={field} value={lastDate} onChange={(event) => setLast(event.target.value)} /></label>
        <label className="text-sm font-semibold">Next date (NDOH)<input type="date" className={field} value={nextDate} onChange={(event) => setNext(event.target.value)} /></label>
        <button className={button} disabled={!changed || save.isPending}>{save.isPending ? "Saving…" : "Save dates"}</button>
      </form>
      {save.error ? <p role="alert" className="mt-2 text-sm text-destructive">{save.error.message}</p> : null}
    </li>
  );
}

/** The only place LC sees anything from a private chamber case. */
export function AdminDateHelp() {
  const { session } = useAuth();
  const query = useQuery({ queryKey: ["date-help"], queryFn: () => workspaceRequest<DateHelp>("/api/admin/date-help", session?.token) });
  const open = useMutation({ mutationFn: (id: string) => workspaceRequest<SupportCase>(`/api/admin/support-view/${id}`, session?.token) });
  const { cases = [], support = [] } = query.data || {};
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-bold text-foreground">Date help</h1>
        <p className="mt-1 text-muted-foreground">Cases whose advocate asked us to keep the dates updated. Nothing else in a private case is visible to us.</p>
      </div>
      {query.error ? <p role="alert" className="text-destructive">{query.error.message}</p> : null}
      {support.length ? (
        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="font-bold text-foreground">Opened for support</h2>
          <p className="text-sm text-muted-foreground">Each time you open one, your name and the time are shown to the advocate.</p>
          <ul className="mt-3 space-y-2">
            {support.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3">
                <span>{item.title} <span className="text-sm text-muted-foreground">until {time(item.until)}</span></span>
                <button className={button} disabled={open.isPending} onClick={() => open.mutate(item.id)}>Open case</button>
              </li>
            ))}
          </ul>
          {open.error ? <p role="alert" className="mt-2 text-sm text-destructive">{open.error.message}</p> : null}
          {open.data ? (
            <div className="mt-4 border-t border-border pt-4 text-sm">
              <h3 className="font-bold">{open.data.case.title}</h3>
              <p>{open.data.case.caseNumber} · {open.data.case.court} · {open.data.case.status}</p>
              <p className="mt-2 whitespace-pre-wrap">{open.data.case.notes || "No notes."}</p>
              <ul className="mt-2 list-disc pl-5">{open.data.updates.map((item, index) => <li key={index} className="whitespace-pre-wrap">{item.message}</li>)}</ul>
            </div>
          ) : null}
        </section>
      ) : null}
      {query.isLoading ? <p className="text-muted-foreground">Loading…</p> : null}
      {query.data && !cases.length ? <p className="rounded-2xl border border-border bg-card p-8 text-center text-muted-foreground">No advocate has asked for date help.</p> : null}
      <ul className="space-y-4">{cases.map((item) => <DateRow key={`${item.id}${item.lastDate}${item.nextDate}`} item={item} />)}</ul>
    </div>
  );
}
