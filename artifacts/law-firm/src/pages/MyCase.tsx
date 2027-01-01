import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "wouter";
import { stamp } from "@/lib/chamberClients";
import { safeColours, useChamberTheme, type ChamberIdentity } from "@/lib/chamberIdentity";
import { longDate, ui } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

type Firm = Pick<ChamberIdentity, "firmName" | "logo" | "logoHasName" | "primary" | "accent"> & Partial<Pick<ChamberIdentity, "advocateName" | "phone" | "email" | "addresses">>;
interface ClientCase {
  id: string; title: string; caseNumber: string | null; court: string | null; lastDate: string | null; nextDate: string | null; closed: boolean;
  updates: Array<{ id: string; message: string; at: string }>; papers: Array<{ id: string; name: string; kind: string; at: string }>;
}
type Mine = { mustChange: true } | { mustChange?: undefined; name: string; today: string; firm: Firm; cases: ClientCase[] };
const post = (url: string, body: unknown = {}) => workspaceRequest(url, null, { method: "POST", body: JSON.stringify(body) });
const Problem = ({ error }: { error: Error | null }) => (error ? <p role="alert" className="text-sm text-destructive">{error.message}</p> : null);

/** The client's own page, in the chamber's name and colours. The sign-in is a cookie this page cannot read. */
export function MyCase() {
  const { code = "" } = useParams<{ code: string }>();
  const look = useQuery({ queryKey: ["my-case-look", code], queryFn: () => workspaceRequest<{ firm: Firm }>(`/api/my-case/look/${encodeURIComponent(code)}`), retry: false });
  const mine = useQuery({
    queryKey: ["my-case", code], retry: false,
    queryFn: async () => {
      const response = await fetch(`/api/my-case?code=${encodeURIComponent(code)}`);
      if (response.status === 401) return null;
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Your case could not be opened. Please try again.");
      return body as Mine;
    },
  });
  const firm = look.data?.firm;
  useChamberTheme(firm ? (firm as ChamberIdentity) : null);
  useEffect(() => {
    if (!firm) return;
    const before = document.title;
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex";
    document.head.append(robots);
    document.title = firm.firmName;
    return () => { document.title = before; robots.remove(); };
  }, [firm]);

  if (look.error) return <main className="mx-auto max-w-md space-y-3 p-6"><h1 className="font-serif text-2xl font-bold">This page could not be opened</h1><Problem error={look.error} /></main>;
  if (!firm || mine.isLoading) return <main className="mx-auto max-w-md p-6"><h1 className="font-serif text-2xl font-bold">Your case</h1><p className="text-muted-foreground">Loading…</p></main>;

  const signedIn = mine.data && !mine.data.mustChange ? mine.data : null;
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b-4 bg-white px-4 py-5 text-center" style={{ borderColor: safeColours(firm).deep }}>
        {firm.logo ? <img src={firm.logo} alt={firm.logoHasName ? firm.firmName : ""} className="mx-auto max-h-24 max-w-[16rem] object-contain" /> : null}
        {firm.logo && firm.logoHasName ? null : <p className="break-words font-serif text-2xl font-bold" style={{ color: safeColours(firm).deep }}>{firm.firmName}</p>}
      </header>
      <main className={`mx-auto space-y-6 p-4 py-8 ${signedIn ? "max-w-3xl" : "max-w-md"}`}>
        {mine.error ? <Problem error={mine.error} /> : signedIn ? <Cases data={signedIn} code={code} /> : mine.data ? <PasswordForm first code={code} /> : <SignIn code={code} />}
      </main>
    </div>
  );
}

const useReload = (code: string) => {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ["my-case", code] });
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-semibold">{label}{children}</label>;
}

function SignIn({ code }: { code: string }) {
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const enter = useMutation({ mutationFn: () => post("/api/my-case/login", { code, loginId, password }), onSuccess: useReload(code) });
  return (
    <form className={ui.card} onSubmit={(event: FormEvent) => { event.preventDefault(); enter.mutate(); }}>
      <h1 className="font-serif text-2xl font-bold">Sign in to see your case</h1>
      <Field label="Your ID"><input required autoComplete="username" autoCapitalize="characters" spellCheck={false} maxLength={20} className={ui.field} value={loginId} onChange={(event) => setLoginId(event.target.value)} /></Field>
      <Field label="Password"><input required type="password" autoComplete="current-password" maxLength={128} className={ui.field} value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      <Problem error={enter.error} />
      <button className={`${ui.main} w-full`} disabled={enter.isPending}>{enter.isPending ? "Signing in…" : "Sign in"}</button>
      <p className="text-sm text-muted-foreground">Forgot your password? Ask the chamber for a new one.</p>
    </form>
  );
}

function PasswordForm({ code, first, onDone }: { code: string; first?: boolean; onDone?: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const reload = useReload(code);
  const save = useMutation({
    mutationFn: async () => { if (password !== again) throw new Error("The two passwords are not the same."); return post("/api/my-case/password", { current, password }); },
    onSuccess: async () => { await reload(); onDone?.(); },
  });
  return (
    <form className={ui.card} onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }}>
      {first ? <h1 className="font-serif text-2xl font-bold">Choose your own password</h1> : <h2 className="text-lg font-bold">Change password</h2>}
      <p className="text-sm text-muted-foreground">Use 8 characters or more. Only you will know it.</p>
      {first ? null : <Field label="Present password"><input required type="password" autoComplete="current-password" className={ui.field} value={current} onChange={(event) => setCurrent(event.target.value)} /></Field>}
      <Field label="New password"><input required type="password" autoComplete="new-password" minLength={8} maxLength={128} className={ui.field} value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      <Field label="New password again"><input required type="password" autoComplete="new-password" minLength={8} maxLength={128} className={ui.field} value={again} onChange={(event) => setAgain(event.target.value)} /></Field>
      <Problem error={save.error} />
      <div className="flex flex-wrap gap-2"><button className={ui.main} disabled={save.isPending}>Save password</button>{onDone ? <button type="button" className={ui.quiet} onClick={onDone}>Cancel</button> : null}</div>
    </form>
  );
}

function Cases({ data, code }: { data: Extract<Mine, { name: string }>; code: string }) {
  const client = useQueryClient();
  const [changing, setChanging] = useState(false);
  const leave = useMutation({ mutationFn: () => post("/api/my-case/logout"), onSuccess: () => client.setQueryData(["my-case", code], null) });
  const { firm } = data;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="break-words font-serif text-3xl font-bold">{data.name}</h1>
        <button type="button" className={ui.quiet} disabled={leave.isPending} onClick={() => leave.mutate()}>Sign out</button>
      </div>
      <Problem error={leave.error} />
      {data.cases.length ? data.cases.map((item) => (
        <section key={item.id} className={ui.card}>
          <div><h2 className="break-words font-serif text-2xl font-bold">{item.title}</h2><p className="text-muted-foreground">{[item.caseNumber, item.court, item.closed ? "Disposed" : ""].filter(Boolean).join(" · ")}</p></div>
          <dl className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
            {item.closed ? null : <div><dt className="text-sm text-muted-foreground">Next date</dt><dd className="text-xl font-bold">{item.nextDate && item.nextDate >= data.today ? longDate(item.nextDate) : "To be updated by the chamber"}</dd></div>}
            {item.lastDate ? <div><dt className="text-sm text-muted-foreground">Last date</dt><dd className="text-xl font-bold">{longDate(item.lastDate)}</dd></div> : null}
          </dl>
          <div className="space-y-3 border-t border-border pt-4"><h3 className="font-bold">Updates</h3>
            {item.updates.length ? item.updates.map((update) => <div key={update.id}><p className="text-sm text-muted-foreground">{stamp(update.at)}</p><p className="whitespace-pre-wrap break-words">{update.message}</p></div>) : <p className="text-muted-foreground">No updates yet.</p>}
          </div>
          {item.papers.length ? <div className="space-y-2 border-t border-border pt-4"><h3 className="font-bold">Papers</h3>
            <ul className="space-y-2">{item.papers.map((paper) => <li key={paper.id} className="flex flex-wrap items-center justify-between gap-3"><span className="min-w-0 flex-1 basis-48 break-words">{paper.name}</span><a className={ui.quiet} href={`/api/my-case/papers/${paper.id}`} download aria-label={`Download ${paper.name}`}>Download</a></li>)}</ul>
          </div> : null}
        </section>
      )) : <p className={ui.card}>No case is shared with you at present. Please contact the chamber.</p>}

      <section className={ui.card}>
        <h2 className="text-lg font-bold">Contact your advocate</h2>
        <div>{firm.advocateName ? <p>{firm.advocateName}</p> : null}{firm.addresses?.map((line) => <p key={line} className="text-muted-foreground">{line}</p>)}</div>
        {firm.phone ? <p><a className="inline-flex min-h-[44px] items-center font-semibold underline underline-offset-4" href={`tel:${firm.phone.split(/[,/|]/)[0].replace(/[^\d+]/g, "")}`}>{firm.phone}</a></p> : null}
        {firm.email ? <p><a className="inline-flex min-h-[44px] items-center break-all font-semibold underline underline-offset-4" href={`mailto:${firm.email}`}>{firm.email}</a></p> : null}
      </section>
      {changing ? <PasswordForm code={code} onDone={() => setChanging(false)} /> : <button type="button" className={ui.quiet} onClick={() => setChanging(true)}>Change password</button>}
    </>
  );
}
