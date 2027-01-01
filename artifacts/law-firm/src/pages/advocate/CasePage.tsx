import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { Link, useParams } from "wouter";
import { ClientCard } from "@/components/chamber/ClientCard";
import { HearingForm } from "@/components/chamber/HearingForm";
import { CaseDialog } from "@/components/forms/CaseDialog";
import { CasePrivacyDialog } from "@/components/forms/CasePrivacyDialog";
import { useAuth } from "@/lib/auth";
import { OUTCOMES, PAPER_KINDS, place, PURPOSES, shortDate, ui, useRefreshChamber, type CasePageData } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

type Paper = CasePageData["papers"][number];
const TYPES: Record<string, string> = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const size = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const stamp = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className={ui.card}><h2 className="text-lg font-bold text-foreground">{title}</h2>{children}</section>;
}

/** Everything about one private case on one page. */
export function CasePage() {
  const { id = "" } = useParams<{ id: string }>();
  const { session } = useAuth();
  const token = session?.token;
  const refresh = useRefreshChamber();
  const [open, setOpen] = useState<"hearing" | "edit" | "privacy" | null>(null);
  const [kind, setKind] = useState("Order");
  const [note, setNote] = useState("");
  const [task, setTask] = useState("");
  const [due, setDue] = useState("");
  const base = `/api/my-chamber/cases/${id}`;
  const { data, error } = useQuery({ queryKey: ["case-page", id, session?.user.id], queryFn: () => workspaceRequest<CasePageData>(base, token) });

  const post = (url: string, method: string, body?: unknown) => workspaceRequest(url, token, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const addNote = useMutation({ mutationFn: () => post(`/api/cases/${id}/updates`, "POST", { message: note, updateType: "note" }), onSuccess: () => { setNote(""); return refresh(); } });
  const addTask = useMutation({ mutationFn: () => post(`${base}/tasks`, "POST", { title: task, due }), onSuccess: () => { setTask(""); setDue(""); return refresh(); } });
  const tick = useMutation({ mutationFn: (item: { id: string; done: boolean }) => post(`${base}/tasks/${item.id}`, "PATCH", { done: item.done }), onSuccess: refresh });
  const removePaper = useMutation({ mutationFn: (paper: Paper) => post(`${base}/papers/${paper.id}`, "DELETE"), onSuccess: refresh });
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} is larger than 10 MB.`);
        // The file name decides the type: some computers send none for Word files.
        const type = TYPES[file.name.split(".").pop()?.toLowerCase() || ""] || file.type;
        await workspaceRequest(`${base}/papers`, token, { method: "POST", body: file, headers: { "Content-Type": type, "X-File-Name": encodeURIComponent(file.name), "X-Paper-Kind": kind } });
      }
    },
    onSettled: refresh,
  });
  const openPaper = useMutation({
    mutationFn: async (paper: Paper) => {
      const response = await fetch(`${base}/papers/${paper.id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("This paper could not be opened. Please try again.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = paper.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    },
  });

  const back = <Link href="/advocate/cases" className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-foreground"><ArrowLeft className="h-4 w-4" /> My cases</Link>;
  if (error) return <div className="space-y-4">{back}<h1 className="font-serif text-2xl font-bold">This case could not be opened</h1><p role="alert" className="text-destructive">{error.message}</p></div>;
  if (!data) return <div className="space-y-4">{back}<h1 className="font-serif text-2xl font-bold">Case</h1><p className="text-muted-foreground">Loading…</p></div>;

  const { brief } = data;
  const hearingDate = brief.nextDate && brief.nextDate <= data.today ? brief.nextDate : data.today;
  const alert = (problem: Error | null) => (problem ? <p role="alert" className="text-sm text-destructive">{problem.message}</p> : null);

  return (
    <div className="space-y-6">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="font-serif text-3xl font-bold text-foreground">{brief.title}</h1>
          <p className="mt-1 text-muted-foreground">{[place(brief), data.case.judgeName ? `Before ${data.case.judgeName}` : "", data.closed ? "Disposed" : ""].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={ui.main} onClick={() => setOpen("hearing")}>Record hearing</button>
          {data.role === "owner" ? <><button type="button" className={ui.quiet} onClick={() => setOpen("edit")}>Edit</button><button type="button" className={ui.quiet} onClick={() => setOpen("privacy")}><LockKeyhole className="h-4 w-4" /> Private</button></> : null}
        </div>
      </div>

      <dl className="grid gap-4 sm:grid-cols-2">
        {([["Last date (LDOH)", brief.lastDate], ["Next date (NDOH)", brief.nextDate]] as const).map(([label, date]) => (
          <div key={label} className="rounded-2xl border border-border bg-card p-5"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="text-xl font-bold text-foreground">{date ? shortDate(date) : "Not fixed"}</dd></div>
        ))}
      </dl>

      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Card title="Hearings">
          {data.hearings.length ? <ol className="space-y-3">{data.hearings.map((item) => (
            <li key={item.date} className="border-t border-border pt-3">
              <p className="font-bold text-foreground">{shortDate(item.date)}: {OUTCOMES[item.outcome] || item.outcome}</p>
              {item.nextDate ? <p className="text-sm text-muted-foreground">Next date given: {shortDate(item.nextDate)}{item.nextPurpose ? `, for ${(PURPOSES[item.nextPurpose] || item.nextPurpose).toLowerCase()}` : ""}</p> : null}
              {[item.directions, item.note].filter(Boolean).map((line) => <p key={line} className="whitespace-pre-wrap text-foreground">{line}</p>)}
            </li>
          ))}</ol> : <p className="text-muted-foreground">No hearing recorded yet. You can add past hearings too.</p>}
        </Card>

        <Card title="Papers">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm font-semibold">Kind<select className={ui.field} value={kind} onChange={(event) => setKind(event.target.value)}>{PAPER_KINDS.map((item) => <option key={item}>{item}</option>)}</select></label>
            <label className={`${ui.quiet} cursor-pointer focus-within:ring-2 focus-within:ring-ring`}>{upload.isPending ? "Adding…" : "Add papers"}
              <input type="file" multiple className="sr-only" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" disabled={upload.isPending} onChange={(event: ChangeEvent<HTMLInputElement>) => { const files = [...(event.target.files || [])]; event.target.value = ""; if (files.length) upload.mutate(files); }} />
            </label>
          </div>
          <p className="text-sm text-muted-foreground">PDF, Word or photo, up to 10 MB each. Stored encrypted. Keep your originals.</p>
          {alert(upload.error || openPaper.error || removePaper.error)}
          <ul className="space-y-3">{data.papers.map((paper) => (
            <li key={paper.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <div className="min-w-0 flex-1 basis-48"><p className="break-words font-semibold text-foreground">{paper.name}</p><p className="text-sm text-muted-foreground">{paper.kind} · {size(paper.size)} · {stamp(paper.at)}</p></div>
              <div className="flex gap-2">
                <button type="button" className={ui.quiet} disabled={openPaper.isPending} onClick={() => openPaper.mutate(paper)}>Download</button>
                {data.role === "owner" ? <button type="button" className={ui.quiet} disabled={removePaper.isPending} onClick={() => confirm(`Delete "${paper.name}"? This cannot be undone.`) && removePaper.mutate(paper)}>Delete</button> : null}
              </div>
            </li>
          ))}</ul>
        </Card>

        {data.role === "owner" ? <ClientCard caseId={id} papers={data.papers} /> : null}

        <Card title="To do">
          <form className="flex flex-wrap items-end gap-3" onSubmit={(event: FormEvent) => { event.preventDefault(); addTask.mutate(); }}>
            <label className="flex-1 basis-48 text-sm font-semibold">What needs doing<input required maxLength={200} className={ui.field} value={task} onChange={(event) => setTask(event.target.value)} /></label>
            <label className="text-sm font-semibold">By<input type="date" className={ui.field} value={due} onChange={(event) => setDue(event.target.value)} /></label>
            <button className={ui.main} disabled={addTask.isPending}>Add</button>
          </form>
          {alert(addTask.error || tick.error)}
          <ul className="space-y-1">{data.tasks.map((item) => (
            <li key={item.id}><label className="flex min-h-[44px] items-start gap-3 py-2"><input type="checkbox" className="mt-0.5 h-5 w-5" checked={item.done} disabled={tick.isPending} onChange={(event) => tick.mutate({ id: item.id, done: event.target.checked })} />
              <span><span className={item.done ? "text-muted-foreground line-through" : "font-semibold text-foreground"}>{item.title}</span>{item.due ? <span className="block text-sm text-muted-foreground">Due {shortDate(item.due)}</span> : null}</span></label></li>
          ))}</ul>
        </Card>

        <Card title="Notes">
          <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); addNote.mutate(); }}>
            <label className="block text-sm font-semibold">New note<textarea required minLength={3} maxLength={8000} rows={3} className={ui.field} value={note} onChange={(event) => setNote(event.target.value)} /></label>
            {alert(addNote.error)}
            <button className={ui.main} disabled={addNote.isPending}>Save note</button>
          </form>
          <ul className="space-y-3">{data.notes.map((item) => <li key={item.id} className="border-t border-border pt-3"><p className="whitespace-pre-wrap break-words text-foreground">{item.message}</p><p className="text-sm text-muted-foreground">{stamp(item.at)}</p></li>)}</ul>
        </Card>
      </div>

      {open === "hearing" ? <HearingForm caseId={id} title={brief.title} date={hearingDate} today={data.today} onClose={() => setOpen(null)} /> : null}
      {open === "privacy" ? <CasePrivacyDialog caseId={id} title={brief.title} onClose={() => setOpen(null)} /> : null}
      <CaseDialog open={open === "edit"} onOpenChange={(next: boolean) => { if (!next) { setOpen(null); refresh(); } }} editingCase={open === "edit" ? { ...data.case, status: data.closed ? "Disposed" : data.case.status } : null} />
    </div>
  );
}
