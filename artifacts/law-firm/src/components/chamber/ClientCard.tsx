import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/lib/auth";
import { stamp, type ClientShare } from "@/lib/chamberClients";
import { ui, type CasePageData } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

/** Exactly what the client of this case can see, and the controls for it. */
export function ClientCard({ caseId, papers }: { caseId: string; papers: CasePageData["papers"] }) {
  const { session } = useAuth();
  const client = useQueryClient();
  const [message, setMessage] = useState("");
  const url = `/api/my-chamber/cases/${caseId}/client`;
  const key = ["case-client", caseId, session?.user.id];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => workspaceRequest<ClientShare>(url, session?.token) });
  const change = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: unknown }) => workspaceRequest<ClientShare>(`${url}${path}`, session?.token, { method, body: body ? JSON.stringify(body) : undefined }),
    onSuccess: (next, { method }) => { client.setQueryData(key, next); if (method === "POST") setMessage(""); },
  });
  const problem = error || change.error;

  return (
    <section className={ui.card}>
      <h2 className="text-lg font-bold text-foreground">For the client</h2>
      {problem ? <p role="alert" className="text-sm text-destructive">{problem.message}</p> : null}
      {!data ? (error ? null : <p className="text-muted-foreground">Loading…</p>) : (
        <>
          <p className="text-foreground">{data.clients.length ? <>Can sign in: <strong>{data.clients.map((item) => item.name).join(", ")}</strong>. </> : "No client can see this case yet. "}<Link href="/advocate/clients" className="font-semibold underline underline-offset-4">{data.clients.length ? "Manage clients" : "Add a client"}</Link></p>
          <p className="text-sm text-muted-foreground">Clients see the case title, number, court, last date and next date, and what you share here. They never see your notes, hearing notes or to-dos.</p>
          <form className="space-y-3 border-t border-border pt-3" onSubmit={(event: FormEvent) => { event.preventDefault(); change.mutate({ path: "/updates", method: "POST", body: { message } }); }}>
            <label className="block text-sm font-semibold">Update for the client<textarea required minLength={3} maxLength={4000} rows={3} className={ui.field} value={message} onChange={(event) => setMessage(event.target.value)} /></label>
            <button className={ui.main} disabled={change.isPending}>Share update</button>
          </form>
          {data.updates.length ? <ul className="space-y-3">{data.updates.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-3">
              <div className="min-w-0 flex-1 basis-48"><p className="whitespace-pre-wrap break-words text-foreground">{item.message}</p><p className="text-sm text-muted-foreground">{stamp(item.at)}</p></div>
              <button type="button" className={ui.quiet} disabled={change.isPending} onClick={() => confirm("Remove this update? The client may already have read it.") && change.mutate({ path: `/updates/${item.id}`, method: "DELETE" })}>Remove</button>
            </li>
          ))}</ul> : null}
          {papers.length ? (
            <fieldset className="border-t border-border pt-3">
              <legend className="float-left mb-1 w-full text-sm font-semibold">Papers the client can download</legend>
              {papers.map((paper) => (
                <label key={paper.id} className="flex min-h-[44px] w-full items-center gap-3"><input type="checkbox" className="h-5 w-5 shrink-0" checked={data.sharedPapers.includes(paper.id)} disabled={change.isPending} onChange={(event) => change.mutate({ path: `/papers/${paper.id}`, method: "PUT", body: { shared: event.target.checked } })} /><span className="min-w-0 break-words text-foreground">{paper.name}</span></label>
              ))}
            </fieldset>
          ) : null}
        </>
      )}
    </section>
  );
}
