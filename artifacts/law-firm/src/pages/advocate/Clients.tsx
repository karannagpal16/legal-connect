import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/lib/auth";
import { clientsUrl, stamp, type ChamberClient, type ClientsData, type NewLogin } from "@/lib/chamberClients";
import { ui } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

/** Logins an advocate gives to their own clients. Legal Connect cannot see or reset them. */
export function Clients() {
  const { session } = useAuth();
  const client = useQueryClient();
  const key = ["chamber-clients", session?.user.id];
  const [form, setForm] = useState<{ id?: string; name: string; caseIds: string[] } | null>(null);
  const [fresh, setFresh] = useState<{ name: string; loginId: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { data, error } = useQuery({ queryKey: key, queryFn: () => workspaceRequest<ClientsData>(clientsUrl, session?.token) });
  const act = useMutation({
    mutationFn: ({ path = "", method, body }: { path?: string; method: string; body?: unknown; name?: string }) => workspaceRequest<ClientsData & Partial<NewLogin>>(`${clientsUrl}${path}`, session?.token, { method, body: body ? JSON.stringify(body) : undefined }),
    onSuccess: ({ loginId, password, ...next }, { name }) => {
      client.setQueryData(key, next);
      client.invalidateQueries({ queryKey: ["case-client"] });
      setForm(null);
      setCopied(false);
      setFresh(loginId && password ? { name: name || "", loginId, password } : null);
    },
  });

  const heading = <div><h1 className="font-serif text-3xl font-bold text-foreground">Clients</h1><p className="mt-1 text-muted-foreground">Give a client a login to follow their own case. Legal Connect cannot see this list.</p></div>;
  if (error) return <div className="space-y-4">{heading}<p role="alert" className="text-destructive">{error.message}</p></div>;
  if (!data) return <div className="space-y-4">{heading}<p className="text-muted-foreground">Loading…</p></div>;

  const link = `${window.location.origin}/my-case/${data.code}`;
  const words = fresh ? `Follow your case here: ${link}\nYour ID: ${fresh.loginId}\nFirst password: ${fresh.password}\nYou will choose your own password when you sign in. This first password works for 7 days.` : "";
  const label = (id: string) => data.cases.find((item) => item.id === id)?.label;
  const remove = (item: ChamberClient) => confirm(`Delete the login for ${item.name}? They will be signed out at once.`) && act.mutate({ path: `/${item.id}`, method: "DELETE" });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">{heading}
        {data.cases.length && !form ? <button type="button" className={ui.main} onClick={() => { setFresh(null); act.reset(); setForm({ name: "", caseIds: [] }); }}><Plus className="h-5 w-5" /> Add client</button> : null}
      </div>
      {act.error ? <p role="alert" className="text-destructive">{act.error.message}</p> : null}

      {fresh ? (
        <section className={ui.card} role="status">
          <h2 className="text-lg font-bold">Login for {fresh.name}</h2>
          <p>Send this to your client yourself. The password is shown only now.</p>
          <p className="select-all whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-4 text-foreground">{words}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={ui.main} onClick={() => navigator.clipboard.writeText(words).then(() => setCopied(true), () => setCopied(false))}>{copied ? "Copied" : "Copy message"}</button>
            <button type="button" className={ui.quiet} onClick={() => setFresh(null)}>Close</button>
          </div>
        </section>
      ) : null}

      {form ? (
        <form className={ui.card} onSubmit={(event: FormEvent) => { event.preventDefault(); act.mutate({ path: form.id ? `/${form.id}` : "", method: form.id ? "PUT" : "POST", body: { name: form.name, caseIds: form.caseIds }, name: form.name }); }}>
          <h2 className="text-lg font-bold">{form.id ? "Edit client" : "Add client"}</h2>
          <label className="block text-sm font-semibold">Client's name<input required maxLength={120} autoComplete="off" className={ui.field} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
          <fieldset><legend className="text-sm font-semibold">Cases this client can see</legend>
            {data.cases.map((item) => <label key={item.id} className="flex min-h-[44px] items-center gap-3"><input type="checkbox" className="h-5 w-5 shrink-0" checked={form.caseIds.includes(item.id)} onChange={(event) => setForm({ ...form, caseIds: event.target.checked ? [...form.caseIds, item.id] : form.caseIds.filter((id) => id !== item.id) })} /><span className="min-w-0 break-words">{item.label}</span></label>)}
          </fieldset>
          <div className="flex flex-wrap gap-2"><button className={ui.main} disabled={act.isPending || !form.caseIds.length}>{form.id ? "Save" : "Create login"}</button><button type="button" className={ui.quiet} onClick={() => { act.reset(); setForm(null); }}>Cancel</button></div>
        </form>
      ) : null}

      <section className={ui.card}>
        {!data.cases.length ? <p>Add a case first, then give its client a login. <Link href="/advocate/cases" className="font-semibold underline underline-offset-4">My cases</Link></p>
          : data.clients.length ? <ul className="space-y-4">{data.clients.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4 last:border-0 last:pb-0">
              <div className="min-w-0 flex-1 basis-64">
                <p className="break-words font-bold text-foreground">{item.name}</p>
                <p className="text-sm text-muted-foreground">ID {item.loginId} · {item.waiting ? "Has not set a password yet" : item.lastLogin ? `Last signed in ${stamp(item.lastLogin)}` : ""}</p>
                {item.caseIds.length ? item.caseIds.map((id) => <Link key={id} href={`/advocate/cases/${id}`} className="block break-words text-foreground underline underline-offset-4">{label(id)}</Link>) : <p className="text-muted-foreground">No case</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={ui.quiet} onClick={() => { setFresh(null); act.reset(); setForm({ id: item.id, name: item.name, caseIds: item.caseIds }); window.scrollTo({ top: 0 }); }}>Edit</button>
                <button type="button" className={ui.quiet} disabled={act.isPending} onClick={() => { if (confirm(`Make a new password for ${item.name}? The old one stops working.`)) { act.mutate({ path: `/${item.id}/password`, method: "POST", name: item.name }); window.scrollTo({ top: 0 }); } }}>New password</button>
                <button type="button" className={ui.quiet} disabled={act.isPending} onClick={() => remove(item)}>Delete</button>
              </div>
            </li>
          ))}</ul> : <p className="text-muted-foreground">No client logins yet.</p>}
      </section>
    </div>
  );
}
