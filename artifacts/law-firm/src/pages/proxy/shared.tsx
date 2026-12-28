import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FileText, Loader2, RefreshCw } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import "./proxy.css";

export type Side = "admin" | "booker" | "proxy";
export type Tier = "standard" | "priority" | "urgent";
export type Status = "draft" | "queued" | "offered" | "confirmed" | "reached" | "in_court" | "reported" | "delivered" | "closed" | "cancelled" | "issue";

export interface DeskFile { id: number; name: string; mime: string; kind: "brief" | "order"; status: "pending" | "shared" | "returned"; note: string | null; mine: boolean }
export interface DeskMessage {
  id: number; body: string; status: "pending" | "shared" | "answered" | "held" | "direct"; created_at: string; note?: string | null; shared_body?: string | null;
  mine?: boolean; from?: string; sender?: string; from_side?: Side; to_side?: Side; flagged?: boolean; suggested?: string; can_share?: boolean;
}
export interface Candidate { id: string; name: string; enrol: string | null; phone: string | null; here: boolean; blocked: boolean; notes: string[] }
export interface Person { id?: string; name: string; enrol: string; council?: string; phone?: string | null; email?: string }
export interface Booking {
  id: number; code: string; side: Side; status: Status; court: string; court_id: number; hearing_at: string; work: string; work_label: string; tier: Tier;
  case_title: string; courtroom: string; item_no: string; case_no?: string; appearing_for?: string; instructions?: string; proxy_fee: number; order_due: boolean; free: boolean; urgent: boolean;
  created_at: string; updated_at: string; platform_fee: number; gst: number; total: number; payment: string; payment_id: string | null; refunded: number; refund_status: "none" | "due" | "sent"; refund_ref: string | null; refund_note?: string | null;
  issue: string | null; resolution: string | null; cancel_reason: string | null; proxy: Person | null; booker: Person | null; cancel: { allowed: boolean; refund: number; text: string };
  offer_expires: string | null; payout: "none" | "due" | "paid" | "received" | "problem"; payout_ref: string | null; payout_note: string | null; upi: string | null; pending_msgs: number; demo_payment: boolean;
  report?: { outcome?: string; diary_no?: string; next_date?: string | null; note?: string; returned?: string | null };
  filing: { efiling_no: string; accepted_on: string; file_by: string; tracking?: string; sent_at?: string; received_at?: string } | null;
  files: DeskFile[]; orders: DeskFile[]; messages: DeskMessage[]; candidates?: Candidate[];
  events: Array<{ id: number; actor: string; what: string; created_at: string }>;
  alerts: Array<{ id: number; channel: string; template: string; status: string; error: string | null; created_at: string }>;
}
export interface DeskConfig {
  courts: Array<{ id: number; name: string }>; work: Record<string, string>; outcomes: string[]; filing_outcomes: string[]; filing_days: number;
  prices: Record<Tier, { label: string; proxy_fee: number; platform_fee: number; gst: number; total: number }>;
  confirm_hours: number; lead_minutes: number; test_payments: boolean; early_checkin: boolean;
}
export interface Me {
  id: string; admin: boolean; name: string; phone: string; phone_ok: boolean; enrol: string; council: string | null; courts: number[]; verified: boolean; rejected: boolean; available: boolean; upi: string;
  sms_on: boolean; whatsapp_on: boolean; has_id: boolean; ready: boolean;
}
export interface MeResponse { me: Me; old: number; counts: { offers?: number; queue?: number; relay?: number; money?: number; verify?: number } }

export class DeskRequestError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

export async function deskRequest<T = unknown>(token: string | null | undefined, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/proxy-desk${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new DeskRequestError("No connection. Check your internet and try again.", 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new DeskRequestError(data.error || "This did not go through. Try again.", response.status, data.code);
  return data as T;
}

export function useDesk<T>(path: string, options: { every?: number; enabled?: boolean } = {}) {
  const { session } = useAuth();
  return useQuery<T, DeskRequestError>({
    queryKey: ["ph", path, session?.token],
    queryFn: () => deskRequest<T>(session?.token, path),
    enabled: options.enabled ?? Boolean(session?.token),
    refetchInterval: options.every ?? 10_000,
    refetchOnWindowFocus: true,
    staleTime: 2_000,
    retry: (count, error) => count < 1 && ![401, 403, 404].includes(error.status),
  });
}
export const useDeskConfig = () => useDesk<DeskConfig>("/config", { every: 300_000, enabled: true });
export const useMe = (enabled = true) => {
  const { session } = useAuth();
  return useDesk<MeResponse>("/me", { every: 20_000, enabled: enabled && Boolean(session?.token) });
};

/** Runs one change at a time, refreshes every Proxy Hub screen, and reports the result. */
export function useAct() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const token = session?.token;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["ph"] });
  async function run<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      const result = await work();
      if (done) toast({ title: done });
      return result;
    } finally {
      running.current = false;
      setBusy(false);
      void refresh();
    }
  }
  const post = <T = unknown,>(path: string, body: unknown = {}) => deskRequest<T>(token, path, body);
  /** For a plain button: errors are shown as a toast. */
  const tap = (path: string, body?: unknown, done?: string) => run(() => post(path, body), done).catch((error: Error) => { toast({ title: error.message, variant: "destructive" }); });
  return { busy, run, post, tap, refresh, token, toast };
}
export type Act = ReturnType<typeof useAct>;

/* ---------- formatting ---------- */
const IST = { timeZone: "Asia/Kolkata" } as const;
export const rs = (value: number) => `₹${Number(value || 0).toLocaleString("en-IN")}`;
export const when = (value: string) => new Date(value).toLocaleString("en-IN", { ...IST, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const longDate = (value?: string | null) => (value ? new Date(`${value}T12:00:00+05:30`).toLocaleDateString("en-IN", { ...IST, day: "numeric", month: "long", year: "numeric" }) : "Not given");
/** The last day to file, counting Monday to Friday. Same rule as the server. */
export function fileBy(acceptedOn: string, days: number) {
  const day = new Date(`${acceptedOn}T12:00:00Z`);
  for (let left = days; left > 0;) { day.setUTCDate(day.getUTCDate() + 1); if (day.getUTCDay() % 6) left -= 1; }
  return day.toISOString().slice(0, 10);
}
export const dayOf = (value: number) => new Date(value).toLocaleDateString("en-CA", IST);
export const shortCourt = (name: string) => name.replace(/ (District )?Courts$/, "").replace(" of India", "");
export function nextWorkingDay() {
  let day = Date.now();
  do day += 86_400_000; while (["Sat", "Sun"].includes(new Date(day).toLocaleDateString("en-US", { ...IST, weekday: "short" })));
  return dayOf(day);
}
export const formValues = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form)].filter(([, value]) => typeof value === "string")) as Record<string, string>;

/* ---------- files ---------- */
export const PICK = ".pdf,image/jpeg,image/png";
const FILE_MAX = 8 * 1024 * 1024;

/** Phone photos are large, so they are reduced before upload. */
async function shrink(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob && blob.size < file.size ? new File([blob], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}
export async function packFile(raw: File): Promise<{ name: string; data: string }> {
  const file = await shrink(raw);
  if (file.size > FILE_MAX) throw new Error(`${file.name} is larger than 8 MB.`);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] || "" });
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}
/** Uploads one at a time, so a slow court connection never sends one huge request. */
export async function uploadAll(act: Act, bookingId: number, picked: File[]) {
  for (const [index, file] of picked.entries()) await act.post(`/bookings/${bookingId}/files`, { file: await packFile(file), last: index === picked.length - 1 });
}
export const pickedFiles = (form: HTMLFormElement, name: string) => [...((form.elements.namedItem(name) as HTMLInputElement | null)?.files || [])];

/* ---------- small pieces ---------- */
type Tone = "ok" | "warn" | "bad" | "info" | "";
export const Pill = ({ tone = "", children }: { tone?: Tone; children: ReactNode }) => <span className={`ph-pill ${tone && `ph-${tone}`}`}>{children}</span>;
export const Note = ({ tone = "info", children }: { tone?: Tone; children: ReactNode }) => <div className={`ph-note ph-${tone}`}>{children}</div>;
export const Panel = ({ title, hint, action, children, accent }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; children?: ReactNode; accent?: boolean }) => (
  <section className={`ph-panel ${accent ? "ph-accent" : ""}`}>
    {title ? <header><div><h2>{title}</h2>{hint ? <p>{hint}</p> : null}</div>{action}</header> : null}
    {children}
  </section>
);
export const Empty = ({ children }: { children: ReactNode }) => <p className="ph-empty">{children}</p>;
export const Err = ({ children }: { children?: ReactNode }) => (children ? <p className="ph-err" role="alert">{children}</p> : null);
export function Btn({ busy, kind = "quiet", children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; kind?: "primary" | "gold" | "quiet" | "danger" }) {
  return <button type="button" {...rest} disabled={rest.disabled || busy} className={`lc-button ${kind === "danger" ? "ph-danger" : `lc-button-${kind}`} ${rest.className || ""}`}>{busy ? <Loader2 className="lc-spin" /> : null}{children}</button>;
}
export function Loaded<T>({ query, children }: { query: { data?: T; error: Error | null; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) {
    return (
      <section className="lc-workspace-error"><AlertTriangle /><div><h2>This page did not load</h2><p>{query.error.message}</p></div>
        <button className="lc-button lc-button-primary" onClick={() => query.refetch()}><RefreshCw /> Try again</button></section>
    );
  }
  return <div className="lc-workspace-loading" role="status"><span className="lc-spinner" /><p>Loading...</p></div>;
}
export const Facts = ({ rows }: { rows: Array<[string, ReactNode]> }) => <dl className="ph-facts">{rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;

export function CourtChips({ courts, selected, onChange, single }: { courts: DeskConfig["courts"]; selected: number[]; onChange: (next: number[]) => void; single?: boolean }) {
  return (
    <div className="ph-chips">{courts.map((court) => {
      const on = selected.includes(court.id);
      return (
        <label key={court.id} className={`ph-chip ${on ? "on" : ""}`}>
          <input type={single ? "radio" : "checkbox"} name={single ? "ph-court" : undefined} checked={on} onChange={() => onChange(single ? [court.id] : on ? selected.filter((id) => id !== court.id) : [...selected, court.id])} />
          {shortCourt(court.name)}
        </label>
      );
    })}</div>
  );
}

/* ---------- status words ---------- */
const STATUS: Record<Status, [string, Tone]> = {
  draft: ["Payment pending", "warn"], queued: ["Assigning a proxy", "warn"], offered: ["Confirming availability", "info"], confirmed: ["Proxy confirmed", "ok"], reached: ["At court", "info"], in_court: ["In courtroom", "info"],
  reported: ["LC checking report", "warn"], delivered: ["Report ready", "ok"], closed: ["Completed", "ok"], cancelled: ["Cancelled", ""], issue: ["Under LC review", "bad"],
};
const SIDE_WORDS: Partial<Record<Side, Partial<Record<Status, string>>>> = {
  admin: { queued: "Needs a proxy", offered: "Awaiting reply", reported: "Check report", delivered: "Awaiting confirmation", issue: "Resolve issue" },
  proxy: { offered: "Reply needed", confirmed: "Accepted", delivered: "Report shared" },
};
export const StatusPill = ({ b }: { b: Booking }) => <Pill tone={STATUS[b.status][1]}>{b.filing && b.status === "in_court" ? "At the counter" : SIDE_WORDS[b.side]?.[b.status] || STATUS[b.status][0]}</Pill>;
export const bookingPath = (b: { side?: Side; id: number }, admin = b.side === "admin") => `/${admin ? "admin" : "advocate"}/proxy/b/${b.id}`;

export function BookingList({ items, empty }: { items: Booking[]; empty: ReactNode }) {
  if (!items.length) return <Empty>{empty}</Empty>;
  return (
    <div className="ph-list">{items.map((b) => (
      <Link key={b.id} href={bookingPath(b)} className="ph-item">
        <span className="ph-row ph-between"><small>{b.code}</small><StatusPill b={b} /></span>
        <strong>{b.case_title}</strong>
        <span>{b.work_label}, {b.court}</span>
        <span className="ph-row ph-between"><small>{when(b.hearing_at)}</small>
          {b.side === "admin" && b.urgent ? <Pill tone="bad">Within 24 hours</Pill> : null}
          {b.pending_msgs ? <Pill tone="info">{b.pending_msgs} to review</Pill> : null}
        </span>
      </Link>
    ))}</div>
  );
}

/* ---------- dialogs (the browser's own, so Razorpay can open above the page) ---------- */
export function Modal({ onClose, label, children }: { onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="ph-dialog" aria-label={label} onClose={onClose}>{children}</dialog>;
}

export interface Ask { title: string; text?: ReactNode; field?: string; button: string; min?: number; done?: string; danger?: boolean; send: (value: string) => Promise<unknown>; after?: () => void }
/** One dialog for every action that needs a short reason, reference or reply. */
export function useAsk(act: Act): [ReactNode, (ask: Ask) => void] {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [error, setError] = useState("");
  const open = (next: Ask) => { setError(""); setAsk(next); };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ask) return;
    setError("");
    const value = (formValues(event.currentTarget).value || "").trim();
    try {
      await act.run(() => ask.send(value), ask.done || "Done.");
      setAsk(null);
      ask.after?.();
    } catch (problem) {
      setError((problem as Error).message);
    }
  };
  const node = ask ? (
    <Modal label={ask.title} onClose={() => setAsk(null)}>
      <form className="ph-form" onSubmit={submit}>
        <div><h2>{ask.title}</h2>{ask.text ? <p>{ask.text}</p> : null}</div>
        {ask.field ? <label>{ask.field}<textarea name="value" rows={3} required={Boolean(ask.min)} minLength={ask.min} maxLength={2000} autoFocus /></label> : null}
        <Err>{error}</Err>
        <div className="ph-row"><Btn type="submit" kind={ask.danger ? "danger" : "primary"} busy={act.busy}>{ask.button}</Btn><Btn onClick={() => setAsk(null)}>Back</Btn></div>
      </form>
    </Modal>
  ) : null;
  return [node, open];
}

/** Android apps that show the site inside a WebView. They cannot preview PDFs or save files themselves. */
const inAndroidApp = () => /; wv\)/.test(navigator.userAgent);

/** Opens a protected file. The sign-in token goes in a header, never in a link. */
export function FileButton({ id, name }: { id: number; name: string }) {
  const { session } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<{ url: string; image: boolean; name: string; save?: string } | null>(null);
  const close = () => { if (shown) URL.revokeObjectURL(shown.url); setShown(null); };
  const open = async () => {
    setBusy(true);
    try {
      const response = await fetch(`/api/proxy-desk/files/${id}`, { headers: { Authorization: `Bearer ${session?.token}` } });
      if (!response.ok) throw new Error("That file is no longer available.");
      const blob = await response.blob();
      let save: string | undefined;
      if (inAndroidApp()) {
        const link = await fetch(`/api/proxy-desk/files/${id}/link`, { method: "POST", headers: { Authorization: `Bearer ${session?.token}`, "Content-Type": "application/json" }, body: "{}" });
        if (!link.ok) throw new Error("The file could not be opened. Try again.");
        save = ((await link.json()) as { url: string }).url;
      }
      const ext = ({ "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" } as Record<string, string>)[blob.type] || "";
      setShown({ save, url: URL.createObjectURL(blob), image: blob.type.startsWith("image/"), name: /\.\w{3,4}$/.test(name) ? name : name + ext });
    } catch (error) {
      toast({ title: (error as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="ph-file" onClick={open} disabled={busy}><FileText />{name}</button>
      {shown ? (
        <Modal label={name} onClose={close}>
          <div className="ph-form">
            <h2>{name}</h2>
            {shown.image ? <img src={shown.url} alt={name} /> : shown.save ? <p>Tap Download to open this PDF on your phone.</p> : <iframe src={shown.url} title={name} />}
            <div className="ph-row">{shown.save ? <a className="lc-button lc-button-primary" href={shown.save} target="_blank" rel="noreferrer">Download</a> : <a className="lc-button lc-button-primary" href={shown.url} download={shown.name}>Download</a>}<Btn onClick={close}>Close</Btn></div>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
const FILE_WORDS: Record<DeskFile["status"], [string, string, Tone]> = { pending: ["LC is checking", "To check", "warn"], shared: ["Shared", "Shared", "ok"], returned: ["Please replace", "Sent back", "bad"] };
/** `review` shows LC the Share and Send back buttons. */
export function FileList({ files, admin, review, act, ask }: { files: DeskFile[]; admin?: boolean; review?: boolean; act: Act; ask: (ask: Ask) => void }) {
  return (
    <ul className="ph-files">{files.map((file) => (
      <li key={file.id}>
        <FileButton id={file.id} name={file.name} />
        {file.mine || admin ? <Pill tone={FILE_WORDS[file.status][2]}>{FILE_WORDS[file.status][admin ? 1 : 0]}</Pill> : null}
        {review && file.status === "pending" ? <FileReview id={file.id} act={act} ask={ask} /> : null}
        {file.mine && !admin && file.status !== "shared" ? <button type="button" className="ph-link" disabled={act.busy} onClick={() => act.tap(`/files/${file.id}/remove`, {}, "File removed.")}>Remove</button> : null}
        {file.status === "returned" && file.note ? <small>{file.note}</small> : null}
      </li>
    ))}</ul>
  );
}
export function FileReview({ id, act, ask }: { id: number; act: Act; ask: (ask: Ask) => void }) {
  return (
    <>
      <Btn kind="primary" className="ph-sm" busy={act.busy} onClick={() => act.tap(`/admin/files/${id}`, { action: "share" }, "File shared.")}>Share</Btn>
      <Btn className="ph-sm" onClick={() => ask({ title: "Send this file back?", text: "The advocate sees your reason and can add a new file.", field: "Reason", button: "Send back", min: 3, done: "Sent back.", send: (note) => act.post(`/admin/files/${id}`, { action: "return", note }) })}>Send back</Btn>
    </>
  );
}

/** LC reads, edits if needed, and forwards. */
export function RelayCard({ m, head, act, ask }: { m: { id: number; body: string; suggested?: string; flagged?: boolean; can_share?: boolean; sender?: string; from_side?: Side }; head?: ReactNode; act: Act; ask: (ask: Ask) => void }) {
  const [error, setError] = useState("");
  const fromBooker = m.from_side === "booker";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { body } = formValues(event.currentTarget);
    setError("");
    await act.run(() => act.post(`/admin/messages/${m.id}`, { action: "share", body }), "Message forwarded.").catch((problem: Error) => setError(problem.message));
  };
  return (
    <form className="ph-panel ph-form ph-accent" onSubmit={submit}>
      <div className="ph-row ph-between">{head || <strong>Message to review</strong>}<Pill tone="info">{fromBooker ? "Booking advocate to proxy" : "Proxy to booking advocate"}</Pill></div>
      <p className="ph-said"><strong>{m.sender}:</strong> {m.body}</p>
      {m.flagged ? <Note tone="warn">Contact details found. They are removed from the text below.</Note> : null}
      {m.can_share ? <label>Text to send<textarea name="body" rows={3} defaultValue={m.suggested} required /></label> : <Note>No proxy has confirmed yet. Reply now, or forward this after a proxy accepts.</Note>}
      <Err>{error}</Err>
      <div className="ph-row">
        {m.can_share ? <Btn type="submit" kind="primary" busy={act.busy}>Forward to {fromBooker ? "proxy" : "advocate"}</Btn> : null}
        <Btn onClick={() => ask({ title: "Reply to the sender", text: "Use this when LC already knows the answer. The message is not forwarded.", field: "Your reply", button: "Send reply", min: 2, done: "Reply sent.", send: (body) => act.post(`/admin/messages/${m.id}`, { action: "answer", body }) })}>Reply to sender</Btn>
        <Btn kind="danger" onClick={() => ask({ title: "Do not forward this message?", text: "The sender sees your reason.", field: "Reason", button: "Do not forward", min: 3, danger: true, send: (body) => act.post(`/admin/messages/${m.id}`, { action: "hold", body }) })}>Do not forward</Btn>
      </div>
    </form>
  );
}
