import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useAuth } from "@/lib/auth";
import {
  Btn, Empty, Err, Facts, FileList, Loaded, Modal, Note, PICK, Panel, Pill, RelayCard, StatusPill, formValues, longDate, packFile, pickedFiles, rs, uploadAll, useAct, useAsk, useDesk, useDeskConfig, useMe, when,
  type Act, type Ask, type Booking, type DeskConfig, type DeskMessage, type Person, type Status,
} from "./shared";

const LIVE: Status[] = ["confirmed", "reached", "in_court"];
const OVER: Status[] = ["closed", "cancelled"];
const WITH_ORDER: Status[] = ["reported", "delivered", "closed", "issue"];
interface Ctx { b: Booking; act: Act; ask: (ask: Ask) => void; config: DeskConfig }

const loadRazorpay = () => new Promise<boolean>((resolve) => {
  if (window.Razorpay) { resolve(true); return; }
  const script = document.createElement("script");
  script.src = "https://checkout.razorpay.com/v1/checkout.js";
  script.onload = () => resolve(true);
  script.onerror = () => resolve(false);
  document.head.appendChild(script);
});

type PayStart = { mode: "done" | "test" | "razorpay"; key?: string; order_id?: string; amount?: number; code?: string };
/** Opens Razorpay for one booking. The server confirms the payment before anything changes. */
function usePay(b: Booking, act: Act) {
  const { session } = useAuth();
  const me = useMe();
  const [error, setError] = useState("");
  const pay = async () => {
    setError("");
    try {
      await act.run(async (): Promise<void> => {
        const start = await act.post<PayStart>(`/bookings/${b.id}/pay`);
        const done = () => act.toast({ title: "Payment received. LC is assigning a proxy." });
        if (start.mode === "done") { done(); return; }
        if (start.mode === "test") { await act.post(`/bookings/${b.id}/paid`); done(); return; }
        if (!(await loadRazorpay())) throw new Error("The payment page could not be opened. Check your internet and try again.");
        await new Promise<void>((resolve, reject) => {
          const checkout = new window.Razorpay!({
            key: start.key, amount: start.amount, currency: "INR", order_id: start.order_id, name: "Legal Connect", description: `Proxy Hub ${start.code}`,
            prefill: { name: session?.user.name, contact: me.data?.me.phone }, theme: { color: "#b18938" },
            modal: { ondismiss: () => resolve() },
            handler: (r: Record<string, string>) => {
              act.post(`/bookings/${b.id}/paid`, { order_id: r.razorpay_order_id, payment_id: r.razorpay_payment_id, signature: r.razorpay_signature }).then(() => { done(); resolve(); }, reject);
            },
          });
          checkout.open();
        });
      });
    } catch (problem) {
      setError((problem as Error).message);
    }
  };
  return { pay, error };
}

/* ---------- parts every side uses ---------- */
const STEP: Partial<Record<Status, number>> = { draft: 0, queued: 1, offered: 2, confirmed: 3, reached: 3, in_court: 3, reported: 4, delivered: 5, closed: 6 };
function Steps({ b }: { b: Booking }) {
  const now = STEP[b.status];
  if (now === undefined) return null;
  return <ol className="ph-steps">{["Payment", "LC assigns", "Proxy confirms", b.filing ? "At the counter" : "In court", "LC checks report", "You confirm"].map((text, i) => <li key={text} className={i < now ? "done" : i === now ? "now" : ""} aria-current={i === now ? "step" : undefined}>{text}</li>)}</ol>;
}
function Head({ b, back, to }: { b: Booking; back: string; to: string }) {
  return (
    <div className="ph-stack">
      <Link href={to}>{back}</Link>
      <div className="ph-row ph-between"><h1>{b.case_title}</h1><StatusPill b={b} /></div>
      <p>{b.work_label} at {b.court}, <strong>{when(b.hearing_at)}</strong></p>
    </div>
  );
}
function Details({ b, act, ask, rows = [] }: Ctx & { rows?: Array<[string, ReactNode]> }) {
  const review = b.side === "admin" && ["offered", ...LIVE].includes(b.status);
  return (
    <Panel title="Details">
      <Facts rows={[["Booking", b.code], ...(b.filing ? [["E-filing number", b.filing.efiling_no], ["Accepted online", longDate(b.filing.accepted_on)], ["File by", <strong key="f">{longDate(b.filing.file_by)}</strong>]] as Array<[string, ReactNode]> : [["Courtroom", b.courtroom || "Not added"], ["Item number", b.item_no || "Not added"]] as Array<[string, ReactNode]>), ["Case number", b.case_no], ["Appearing for", b.appearing_for], ["Instructions", b.instructions], ...rows]} />
      {b.files.length ? <><h3>Papers</h3><FileList files={b.files} admin={b.side === "admin"} review={review} act={act} ask={ask} /></> : null}
      {b.files.length && b.side === "admin" && b.status === "queued" ? <p className="ph-muted">Check these for contact details. Assigning a proxy shares them once the proxy accepts.</p> : null}
    </Panel>
  );
}
const Report = ({ b }: { b: Booking }) => (b.report?.outcome ? (
  <Panel title={b.filing ? "Filing report" : "Hearing report"}><Facts rows={[["Outcome", b.report.outcome], ["Diary number", b.report.diary_no], [b.filing ? "First date" : "Next date", <strong key="d">{longDate(b.report.next_date)}</strong>], ["Note", b.report.note]]} /></Panel>
) : null);

/** The signed originals of a counter filing: sent by the booking advocate, checked by the proxy. */
function Originals({ b, act }: Ctx) {
  const [error, setError] = useState("");
  if (!b.filing || ["draft", "queued", "offered", "cancelled"].includes(b.status)) return null;
  const { tracking, sent_at, received_at } = b.filing;
  const send = (body: unknown, done: string) => { setError(""); act.run(() => act.post(`/bookings/${b.id}/originals`, body), done).catch((problem: Error) => setError(problem.message)); };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const { tracking: how, checked } = formValues(event.currentTarget); send(b.side === "proxy" ? { checked: checked === "on" } : { tracking: how }, b.side === "proxy" ? "Marked as received. The booking advocate has been told." : "Saved. The proxy has been told."); };
  const open = b.status === "confirmed" && !received_at;
  return (
    <Panel title="Signed originals" accent={open && b.side !== "admin"} hint={received_at ? `The proxy received them on ${when(received_at)}.` : sent_at ? "On the way to the proxy." : b.side === "booker" ? "Wait for LC to message you the address, then send them. Include the full signed set, identical to what you e-filed." : "The booking advocate has not sent them yet."}>
      {tracking ? <p>Sent: <strong>{tracking}</strong></p> : null}
      {open && b.side === "booker" ? <form className="ph-form" onSubmit={submit}><label>How you sent them<input name="tracking" defaultValue={tracking} placeholder="Courier name and tracking number" minLength={3} maxLength={120} required /></label><Err>{error}</Err><div><Btn type="submit" kind={sent_at ? "quiet" : "primary"} busy={act.busy}>{sent_at ? "Update" : "I have sent them"}</Btn></div></form> : null}
      {open && b.side === "proxy" ? <form className="ph-form" onSubmit={submit}><label className="ph-check"><input type="checkbox" name="checked" required /><span>I have counted the pages and checked the signatures and court fee.</span></label><Err>{error}</Err><div><Btn type="submit" kind="primary" busy={act.busy}>Mark originals received</Btn></div></form> : null}
    </Panel>
  );
}

/** The order on every side: the proxy adds it, LC checks it, the booking advocate downloads it. */
function Order({ b, act, ask }: Ctx) {
  const [error, setError] = useState("");
  const admin = b.side === "admin";
  const canAdd = b.side !== "booker" && (WITH_ORDER.includes(b.status) || (admin && b.status === "in_court"));
  if (!b.orders.length && !canAdd && !(b.side === "booker" && WITH_ORDER.includes(b.status))) return null;
  const none = b.side === "booker"
    ? b.filing ? "The stamped receipt appears here after LC checks it." : b.report ? (b.order_due ? "The order is not ready yet. You will get an alert when it is added." : "No order was attached.") : "You can download the order here after LC checks it."
    : b.order_due ? "Still to come. Add it as soon as it is available." : b.filing ? "No receipt has been added." : "No order has been added.";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    await act.run(() => uploadAll(act, b.id, pickedFiles(form, "files")), admin ? "Order added." : "Order sent to LC.").then(() => form.reset(), (problem: Error) => setError(problem.message));
  };
  return (
    <Panel title={b.filing ? "Stamped receipt" : "Order"} accent={b.order_due && !admin}>
      {b.orders.length ? <FileList files={b.orders} admin={admin} review={admin && WITH_ORDER.includes(b.status) && b.status !== "reported"} act={act} ask={ask} /> : <p>{none}</p>}
      {canAdd ? (
        <form className="ph-form" onSubmit={submit}>
          <label>{b.filing ? "Add a file" : admin ? "Add the order for the proxy" : b.orders.length ? "Add another page or file" : "Add the order"} <i>Photo or PDF, up to 8 MB each</i><input type="file" name="files" multiple accept={PICK} required /></label>
          <Err>{error}</Err>
          <div><Btn type="submit" kind={b.order_due ? "primary" : "quiet"} busy={act.busy}>{b.filing ? (admin ? "Add file" : "Send to LC") : admin ? "Add order" : "Send order to LC"}</Btn></div>
        </form>
      ) : null}
    </Panel>
  );
}

const QUICK = {
  booker: ["Please seek a date after 4 weeks.", "Please send a photo of the order.", "Has the matter been called?"],
  proxy: ["Which ground should I state?", "Which dates should I avoid?", "Is a vakalatnama on record?", "The matter has not been called yet."],
};
const QUICK_FILING = {
  booker: ["Where should I send the originals?", "How many sets are needed?", "Please send a photo of the stamped receipt."],
  proxy: ["Please send the originals to this address: ", "Is the court fee attached?", "Is the vakalatnama signed and stamped?", "A page or signature is missing."],
};
const SENT: Record<string, [string, "ok" | "warn" | "bad" | "info"]> = { pending: ["LC is reviewing this", "warn"], shared: ["Forwarded by LC", "ok"], answered: ["LC replied directly", "info"], held: ["Not forwarded", "bad"] };
function Chat({ b, act }: Ctx) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const side = b.side as "booker" | "proxy";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    await act.run(() => act.post(`/bookings/${b.id}/messages`, { body: text }), "Sent to LC.").then(() => setText(""), (problem: Error) => setError(problem.message));
  };
  return (
    <Panel title="Questions through LC" hint={`LC checks each message, then forwards it to the ${side === "booker" ? "proxy" : "booking advocate"}.`}>
      {b.messages.length ? <div className="ph-msgs">{b.messages.map((m) => (
        <div key={m.id} className={`ph-msg ${m.mine ? "mine" : ""}`}>
          <small>{m.mine ? "You" : m.from}, {when(m.created_at)}</small>
          <span>{m.body}</span>
          {m.shared_body && m.mine ? <small>Forwarded as: {m.shared_body}</small> : null}
          {m.mine && SENT[m.status] ? <Pill tone={SENT[m.status][1]}>{SENT[m.status][0]}</Pill> : null}
          {m.status === "held" && m.note ? <small>{m.note}</small> : null}
        </div>
      ))}</div> : null}
      {OVER.includes(b.status) ? null : (
        <form className="ph-form" onSubmit={submit}>
          <div className="ph-row">{(b.filing ? QUICK_FILING : QUICK)[side].map((line) => <button key={line} type="button" className="ph-quick" onClick={() => setText((now) => (now.includes(line) ? now : `${now.trim()} ${line}`.trim()))}>{line}</button>)}</div>
          <label>Your message<textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} minLength={2} maxLength={2000} required /></label>
          <Err>{error}</Err>
          <div><Btn type="submit" kind="primary" busy={act.busy}>Send to LC</Btn></div>
        </form>
      )}
    </Panel>
  );
}

/* ---------- the booking advocate ---------- */
function EditDetails({ b, act, onClose }: { b: Booking; act: Act; onClose: () => void }) {
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    try {
      await act.run(async () => {
        await act.post(`/bookings/${b.id}/details`, formValues(form));
        await uploadAll(act, b.id, pickedFiles(form, "files"));
      }, "Details updated.");
      onClose();
    } catch (problem) { setError((problem as Error).message); }
  };
  return (
    <Modal label="Update details" onClose={onClose}>
      <form className="ph-form" onSubmit={submit}>
        <h2>Update details</h2>
        <div className="ph-two">
          <label>Courtroom<input name="courtroom" defaultValue={b.courtroom} maxLength={40} /></label>
          <label>Item number<input name="item_no" defaultValue={b.item_no} maxLength={20} /></label>
          <label>Case number<input name="case_no" defaultValue={b.case_no} maxLength={80} /></label>
          <label>Appearing for<input name="appearing_for" defaultValue={b.appearing_for} maxLength={80} /></label>
        </div>
        <label>Instructions<textarea name="instructions" rows={4} defaultValue={b.instructions} maxLength={4000} /></label>
        <label>Add papers <i>LC checks them, then shares them with the proxy</i><input type="file" name="files" multiple accept={PICK} /></label>
        <Err>{error}</Err>
        <div className="ph-row"><Btn type="submit" kind="primary" busy={act.busy}>Save</Btn><Btn onClick={onClose}>Back</Btn></div>
      </form>
    </Modal>
  );
}
function BookerView(ctx: Ctx) {
  const { b, act, ask, config } = ctx;
  const [, go] = useLocation();
  const { pay, error } = usePay(b, act);
  const [editing, setEditing] = useState(false);
  // Straight from the booking form: open the payment page once, without another tap.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || b.status !== "draft" || !new URLSearchParams(window.location.search).has("pay")) return;
    opened.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    if (!config.test_payments) void pay();
  });
  const words: Record<Status, [string, ReactNode]> = {
    draft: ["Complete payment", `Pay ${rs(b.total)} to send this booking to LC.`],
    queued: ["LC is assigning a proxy", "You will get an alert as soon as one is assigned."],
    offered: ["Proxy assigned, awaiting confirmation", "LC has assigned an advocate and is waiting for them to confirm."],
    confirmed: ["Your proxy is confirmed", b.filing && !b.filing.received_at ? "Next, get the signed originals to them." : "You will get an alert when they reach court."],
    reached: ["Your proxy is at court", b.court],
    in_court: [b.filing ? "Your proxy is at the filing counter" : "Your proxy is in the courtroom", "The report comes to you after LC checks it."],
    reported: [b.filing ? "The filing report is in" : "The hearing report is in", "LC is checking it before sharing it with you."],
    delivered: ["Your report is ready", `Confirm the work is done, or raise an issue. It confirms by itself after ${config.confirm_hours} hours.`],
    closed: ["Completed", b.resolution || "The work is confirmed as done."],
    cancelled: ["Booking cancelled", b.cancel_reason],
    issue: ["LC is reviewing this booking", b.issue],
  };
  const late = new Date(b.hearing_at).getTime() < Date.now() && LIVE.includes(b.status);
  return (
    <div className="ph">
      <Head b={b} back="My bookings" to="/advocate/proxy/bookings" />
      <Steps b={b} />
      <div className="ph-cols">
        <div>
          <Panel title={words[b.status][0]} hint={words[b.status][1]} accent>
            {b.proxy ? <p><strong>{b.proxy.name}</strong><br />{[b.proxy.enrol, b.proxy.council].filter(Boolean).join(", ")}</p> : null}
            {b.status === "draft" && config.test_payments ? <Note>Test mode: no real money moves.</Note> : null}
            <Err>{error}</Err>
            <div className="ph-row">
              {b.status === "draft" ? <Btn kind="primary" busy={act.busy} onClick={pay}>Pay {rs(b.total)}</Btn> : null}
              {b.status === "delivered" ? <Btn kind="primary" busy={act.busy} onClick={() => act.tap(`/bookings/${b.id}/confirm`, {}, "Confirmed. Thank you.")}>Confirm work is done</Btn> : null}
              {b.status === "delivered" || late ? <Btn kind="danger" onClick={() => ask({ title: "Raise an issue", text: "LC will review it with both sides and decide on payment.", field: "What went wrong?", button: "Send to LC", min: 10, done: "Sent to LC.", send: (reason) => act.post(`/bookings/${b.id}/issue`, { reason }) })}>Raise an issue</Btn> : null}
              {OVER.includes(b.status) ? <Btn kind="primary" onClick={() => go(`/advocate/proxy?again=${b.id}`)}>Book again</Btn> : null}
            </div>
            {b.status === "draft" ? <small>By paying you accept the <Link href="/refund">refund policy</Link>.</small> : null}
          </Panel>
          <Originals {...ctx} />
          <Report b={b} />
          <Order {...ctx} />
          {b.status === "draft" ? null : <Chat {...ctx} />}
        </div>
        <aside>
          <Details {...ctx} />
          {["draft", "queued", "offered", ...LIVE].includes(b.status) ? <Btn onClick={() => setEditing(true)}>Add papers or change details</Btn> : null}
          <Panel title="Payment">
            <Facts rows={[["Proxy fee", rs(b.proxy_fee)], ["Platform fee", `${rs(b.platform_fee)} + ${rs(b.gst)} GST`], ["Total", `${rs(b.total)}${b.payment === "unpaid" ? " (not paid)" : b.free ? " (complimentary)" : ""}`],
              ["Refund", b.refunded ? `${rs(b.refunded)}${b.refund_status === "sent" ? `, sent. Reference ${b.refund_ref}` : ", being sent by LC"}` : null], ["Payment ID", b.payment_id]]} />
          </Panel>
          {b.cancel.allowed && !OVER.includes(b.status) ? <Btn kind="danger" onClick={() => ask({ title: "Cancel this booking?", text: b.cancel.text, field: "Reason (optional)", button: "Cancel booking", danger: true, done: "Booking cancelled.", send: (reason) => act.post(`/bookings/${b.id}/cancel`, { reason }) })}>Cancel booking</Btn> : null}
        </aside>
      </div>
      {editing ? <EditDetails b={b} act={act} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

/* ---------- the proxy ---------- */
function Accept({ b, act, ask }: Ctx) {
  const [, go] = useLocation();
  const [clear, setClear] = useState(false);
  const [error, setError] = useState("");
  const accept = () => { setError(""); act.run(() => act.post(`/bookings/${b.id}/accept`, { no_conflict: clear }), "Accepted. The booking advocate has been told.").catch((problem: Error) => setError(problem.message)); };
  return (
    <Panel title={b.filing ? "Can you file this?" : "Can you appear?"} accent>
      <p>Reply by <strong>{b.offer_expires ? when(b.offer_expires) : ""}</strong>. Your fee is <strong>{rs(b.proxy_fee)}</strong>.</p>
      {b.filing ? <p>You receive the signed originals, check them, file them at the {b.court} counter by <strong>{longDate(b.filing.file_by)}</strong>, and upload the stamped receipt.</p> : null}
      <p>Booked by {b.booker?.name}{b.booker?.enrol ? `, ${b.booker.enrol}` : ""}.</p>
      <label className="ph-check"><input type="checkbox" checked={clear} onChange={(event) => setClear(event.target.checked)} /><span>I have checked the parties and have no conflict of interest in this matter.</span></label>
      <Err>{error}</Err>
      <div className="ph-row">
        <Btn kind="primary" busy={act.busy} onClick={accept}>Accept work</Btn>
        <Btn kind="danger" onClick={() => ask({ title: "Decline this work?", text: "LC will assign someone else.", field: "Reason", button: "Decline", min: 1, danger: true, done: "Declined. LC has been told.", send: (reason) => act.post(`/bookings/${b.id}/decline`, { reason }), after: () => go("/advocate/proxy/work") })}>Decline</Btn>
      </div>
      <small>Instructions and papers open after you accept.</small>
    </Panel>
  );
}
function ReportForm(ctx: Ctx) {
  const { b, act, ask, config } = ctx;
  const [outcome, setOutcome] = useState(b.report?.outcome || (b.filing ? config.filing_outcomes : config.outcomes)[0]);
  const [picked, setPicked] = useState(0);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const filed = Boolean(b.filing) && outcome.startsWith("Filed");
  const attached = b.orders.some((file) => file.status !== "returned");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    setError("");
    try {
      await act.run(async () => {
        const values = formValues(target);
        const files = pickedFiles(target, "files");
        if (filed && !attached && !files.length) throw new Error("Attach a photo of the stamped receipt.");
        if (!b.filing && !attached && !files.length && !values.order) throw new Error("Attach the order, or choose why there is none.");
        for (const file of files) await act.post(`/bookings/${b.id}/files`, { file: await packFile(file) });
        // If sending fails after this point, the order is already saved and must not be sent twice.
        if (files.length) { (target.elements.namedItem("files") as HTMLInputElement).value = ""; setPicked(0); }
        await act.post(`/bookings/${b.id}/report`, { ...values, outcome });
      }, "Report sent to LC.");
    } catch (problem) { setError((problem as Error).message); }
  };
  return (
    <Panel title={b.report?.returned ? "Correct your report" : b.filing ? "Report the filing" : "Report the hearing"} accent>
      {b.report?.returned ? <Note tone="warn">LC asks: {b.report.returned}</Note> : null}
      <form className="ph-form" ref={form} onSubmit={submit}>
        <fieldset><legend>Outcome</legend><div className="ph-chips">{(b.filing ? config.filing_outcomes : config.outcomes).map((item) => <label key={item} className={`ph-chip ${item === outcome ? "on" : ""}`}><input type="radio" name="outcome" checked={item === outcome} onChange={() => setOutcome(item)} />{item}</label>)}</div></fieldset>
        {b.filing ? <label>Diary or filing number {filed ? null : <i>Optional</i>}<input name="diary_no" defaultValue={b.report?.diary_no} maxLength={60} required={filed} /></label> : null}
        <label>{b.filing ? "First date of hearing" : "Next date of hearing"} {outcome === "Adjourned" ? null : <i>Leave empty if none was given</i>}<input type="date" name="next_date" defaultValue={b.report?.next_date || ""} required={outcome === "Adjourned"} /></label>
        <label>What happened<textarea name="note" rows={4} defaultValue={b.report?.note} placeholder={b.filing ? "What the counter said, any objections, and what is needed next." : "Who appeared, what the court said, and what is needed next."} minLength={10} maxLength={4000} required /></label>
        {b.orders.length ? <div className="ph-stack"><strong className="ph-label">{b.filing ? "Files added" : "Order files added"}</strong><FileList files={b.orders} act={act} ask={ask} /></div> : null}
        <label>{b.filing ? "Stamped receipt" : "Order"} <i>Photos or PDF, up to 8 MB each</i><input type="file" name="files" multiple accept={PICK} onChange={(event) => setPicked(event.target.files?.length || 0)} /></label>
        {attached || picked || b.filing ? null : <label>If you have no order to attach<select name="order" defaultValue=""><option value="">Choose a reason</option><option value="later">Not ready yet, I will add it later</option><option value="none">No order was passed</option></select></label>}
        <Err>{error}</Err>
        <div><Btn type="submit" kind="primary" busy={act.busy}>Send report to LC</Btn></div>
      </form>
    </Panel>
  );
}
function ProxyNow(ctx: Ctx) {
  const { b, act, ask, config } = ctx;
  const near = new Date(b.hearing_at).getTime() - Date.now() < 12 * 3_600_000 || config.early_checkin;
  const step = (to: string, text: string, disabled = false) => <div><Btn kind="primary" busy={act.busy} disabled={disabled} onClick={() => act.tap(`/bookings/${b.id}/progress`, { to }, "Updated. The booking advocate has been told.")}>{text}</Btn></div>;
  const upi = b.upi ? <p>LC will pay {b.upi} and send you the reference.</p> : <p>Add your UPI ID in <Link href="/advocate/proxy/account">Account</Link> so LC can pay you.</p>;
  switch (b.status) {
    case "offered": return <Accept {...ctx} />;
    case "confirmed": return b.filing && !b.filing.received_at ? <Panel title="You are filing this" hint="Send LC a delivery address using the message box below. When the originals arrive, mark them received. Then you can check in at court." accent /> : <Panel title={b.filing ? "Ready to file" : "You are appearing"} hint={near ? "Tap when you arrive. The booking advocate is told at once." : "This button opens 12 hours before the hearing."} accent>{step("reached", "I have reached court", !near)}</Panel>;
    case "reached": return <Panel title="At court" hint="Tap when you are inside." accent>{step("in_court", b.filing ? "I am at the filing counter" : "I am in the courtroom")}</Panel>;
    case "in_court": return <ReportForm {...ctx} />;
    case "reported": return <Panel title="Report sent" hint="LC is checking it." accent />;
    case "delivered": return <Panel title="Report shared" hint={`Your fee is due when the booking advocate confirms, or by itself after ${config.confirm_hours} hours.`} accent />;
    case "issue": return <Panel title="Under review" hint="LC is reviewing this booking and will tell you the decision." accent />;
    case "closed":
      if (b.payout === "paid") {
        return (
          <Panel title={`${rs(b.proxy_fee)} sent to you`} hint={`Reference ${b.payout_ref}. Has it arrived?`} accent>
            <div className="ph-row"><Btn kind="primary" busy={act.busy} onClick={() => act.tap(`/bookings/${b.id}/payout-reply`, { received: true }, "Thank you. This booking is complete.")}>Yes, received</Btn>
              <Btn onClick={() => ask({ title: "Payout not received?", text: "LC will check and send it again if needed. Bank transfers can take a few hours.", field: "What do you see?", button: "Tell LC", min: 5, done: "LC has been told.", send: (note) => act.post(`/bookings/${b.id}/payout-reply`, { received: false, note }) })}>Not received</Btn></div>
          </Panel>
        );
      }
      if (b.payout === "received") return <Panel title="Paid and complete" hint={`You received ${rs(b.proxy_fee)}, reference ${b.payout_ref}.`} accent />;
      if (b.payout === "problem") return <Panel title="LC is checking your payout" hint={`You told LC: ${b.payout_note}`} accent />;
      if (b.payout === "due") return <Panel title={`${rs(b.proxy_fee)} is due to you`} accent>{upi}</Panel>;
      return <Panel title="Completed" hint="No payout is due on this booking." accent />;
    default: return <Panel title="Cancelled" hint="You do not need to appear." accent />;
  }
}
function ProxyView(ctx: Ctx) {
  const { b, act, ask } = ctx;
  const [, go] = useLocation();
  return (
    <div className="ph">
      <Head b={b} back="Proxy work" to="/advocate/proxy/work" />
      <div className="ph-cols">
        <div>
          <ProxyNow {...ctx} />
          <Originals {...ctx} />
          {b.status === "in_court" ? null : <>{b.order_due ? <Order {...ctx} /> : null}<Report b={b} />{b.order_due ? null : <Order {...ctx} />}</>}
          {b.status === "offered" ? null : <Chat {...ctx} />}
        </div>
        <aside>
          <Details {...ctx} rows={[["Booked by", [b.booker?.name, b.booker?.enrol].filter(Boolean).join(", ")], ["Your fee", rs(b.proxy_fee)]]} />
          {["confirmed", "reached"].includes(b.status) ? <Btn kind="danger" onClick={() => ask({ title: "Withdraw from this work?", text: "LC and the booking advocate are told at once. If the hearing is close, phone LC too.", field: "Reason", button: "Withdraw", min: 5, danger: true, done: "Withdrawn. LC has been told.", send: (reason) => act.post(`/bookings/${b.id}/withdraw`, { reason }), after: () => go("/advocate/proxy/work") })}>{b.filing ? "I can no longer do this" : "I can no longer appear"}</Btn> : null}
        </aside>
      </div>
    </div>
  );
}

/* ---------- LC Admin ---------- */
const Contact = ({ label, p }: { label: string; p: Person | null }) => (p ? <div><small>{label}</small><br /><strong>{p.name}</strong><br />{p.enrol}<br />{p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : "No phone number"}</div> : null);
/** Shared by the booking page and the Money page. */
export function RefundActions({ b, act, ask }: { b: Booking; act: Act; ask: (ask: Ask) => void }) {
  if (b.refund_status !== "due") return null;
  return (
    <div className="ph-stack">
      {b.refund_note ? <Note tone="warn">Razorpay did not send this refund: {b.refund_note}</Note> : null}
      <div className="ph-row">
        <Btn kind="primary" className="ph-sm" busy={act.busy} onClick={() => ask({ title: `Refund ${rs(b.refunded)}?`, text: `Razorpay sends it back to ${b.booker?.name}'s original payment. This cannot be undone.`, button: `Refund ${rs(b.refunded)}`, done: "Refund request finished.", send: () => act.post(`/admin/bookings/${b.id}/refund-send`) })}>Refund {rs(b.refunded)}</Btn>
        <Btn className="ph-sm" onClick={() => ask({ title: "Record a refund", text: "Use this only if you already sent the refund yourself.", field: "Refund reference", button: "Record refund", min: 4, done: "Refund recorded.", send: (ref) => act.post(`/admin/bookings/${b.id}/refund-record`, { ref }) })}>I sent it another way</Btn>
      </div>
    </div>
  );
}
export function PayoutAction({ b, act, ask }: { b: Booking; act: Act; ask: (ask: Ask) => void }) {
  if (!["due", "problem"].includes(b.payout)) return null;
  if (!b.upi) return <Note tone="warn">{b.proxy?.name || "The proxy"} has not added a UPI ID. They have been asked to.</Note>;
  return (
    <div className="ph-row"><span>Pay to UPI <strong>{b.upi}</strong></span>
      <Btn kind="primary" className="ph-sm" onClick={() => ask({ title: `Record ${rs(b.proxy_fee)} payout`, text: `First pay ${b.upi} from your bank or UPI app. Then enter the reference here.`, field: "Payment reference (UTR)", button: "Record payout", min: 4, done: "Payout recorded. The proxy has been told.", send: (ref) => act.post(`/admin/bookings/${b.id}/payout`, { ref }) })}>Record payout</Btn></div>
  );
}
function ReviewReport({ b, act, ask }: Ctx) {
  const [error, setError] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const { note } = formValues(event.currentTarget);
    act.run(() => act.post(`/admin/bookings/${b.id}/report`, { action: "share", note }), "Report shared.").catch((problem: Error) => setError(problem.message));
  };
  return (
    <Panel title="Check the report" accent>
      <Facts rows={[["Outcome", b.report?.outcome], ["Diary number", b.report?.diary_no], [b.filing ? "First date" : "Next date", longDate(b.report?.next_date)], ["Proxy wrote", b.report?.note]]} />
      {b.orders.length ? <><h3>{b.filing ? "Stamped receipt" : "Order"}</h3><FileList files={b.orders} admin review act={act} ask={ask} /><p className="ph-muted">Open each file and check for contact details. Files still to check are shared with the report.</p></> : <p className="ph-muted">{b.order_due ? "The proxy will add the order later." : "The proxy says no order was passed."}</p>}
      <form className="ph-form" onSubmit={submit}>
        <label>Note the booking advocate will see<textarea name="note" rows={4} defaultValue={b.report?.note} minLength={10} maxLength={4000} required /></label>
        <Err>{error}</Err>
        <div className="ph-row"><Btn type="submit" kind="primary" busy={act.busy}>Share with advocate</Btn>
          <Btn onClick={() => ask({ title: "Return for correction", text: "The proxy can edit and resend the report.", field: "What needs correcting?", button: "Return report", min: 5, done: "Returned to the proxy.", send: (note) => act.post(`/admin/bookings/${b.id}/report`, { action: "return", note }) })}>Return for correction</Btn></div>
      </form>
    </Panel>
  );
}
function Resolve({ b, act }: Ctx) {
  const [error, setError] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const values = formValues(event.currentTarget);
    act.run(() => act.post(`/admin/bookings/${b.id}/resolve`, values), "Decision recorded.").catch((problem: Error) => setError(problem.message));
  };
  return (
    <Panel title="Resolve the issue" accent>
      <Note tone="bad">{b.issue}</Note>
      <form className="ph-form" onSubmit={submit}>
        <fieldset><legend>Decision</legend>{[["proxy", `Work was done: pay the proxy ${rs(b.proxy_fee)}`], ["fee", `Refund the proxy fee, ${rs(b.proxy_fee)}`], ["refund", `Refund in full, ${rs(b.total)}`]].map(([value, text]) => <label key={value} className="ph-check"><input type="radio" name="outcome" value={value} required /><span>{text}</span></label>)}</fieldset>
        <label>Reason, shown to the booking advocate<textarea name="note" rows={3} minLength={10} maxLength={1000} required /></label>
        <Err>{error}</Err>
        <div><Btn type="submit" kind="primary" busy={act.busy}>Record decision</Btn></div>
      </form>
    </Panel>
  );
}
function AdminNow(ctx: Ctx) {
  const { b, act, ask, config } = ctx;
  const release = (text: string) => <Btn onClick={() => ask({ title: "Change the proxy?", text: "The booking returns to your queue so you can assign someone else.", field: "Reason", button: "Release proxy", min: 3, done: "Released. Assign someone else.", send: (reason) => act.post(`/admin/bookings/${b.id}/release`, { reason }) })}>{text}</Btn>;
  const move = (to: string, text: string) => <Btn kind="primary" busy={act.busy} onClick={() => act.tap(`/admin/bookings/${b.id}/progress`, { to }, "Updated.")}>{text}</Btn>;
  switch (b.status) {
    case "queued": return (
      <Panel title="Assign a proxy" hint="Best match first. The advocate must accept before the booking is confirmed." accent>
        <div>{b.candidates?.length ? b.candidates.map((c) => (
          <div className="ph-cand" key={c.id}>
            <div><strong>{c.name}</strong> {c.here ? <Pill tone="ok">This court</Pill> : null}<br /><small>{c.notes.join(". ")}.{c.phone ? ` ${c.phone}` : ""}</small></div>
            <Btn kind={c.here && !c.blocked ? "primary" : "quiet"} className="ph-sm" busy={act.busy} disabled={c.blocked} aria-label={`Assign ${c.name}`} onClick={() => act.tap(`/admin/bookings/${b.id}/assign`, { proxy_id: c.id }, `${c.name} has been asked to confirm.`)}>Assign</Btn>
          </div>
        )) : <Empty>No other verified advocates yet. Verify more advocates, or refund this booking.</Empty>}</div>
        <div><Btn kind="danger" onClick={() => ask({ title: "Cancel and refund in full?", text: `The booking advocate gets ${rs(b.total)} back.`, field: "Message to the booking advocate", button: "Cancel booking", min: 3, danger: true, done: "Cancelled. Send the refund next.", send: (reason) => act.post(`/admin/bookings/${b.id}/no-proxy`, { reason }) })}>No proxy available</Btn></div>
      </Panel>
    );
    case "offered": return <Panel title={`Waiting for ${b.proxy?.name}`} hint={`They have until ${b.offer_expires ? when(b.offer_expires) : ""} to reply. After that, the booking returns to your queue.`} accent><div>{release("Choose someone else")}</div></Panel>;
    case "confirmed": return <Panel title="Confirmed" hint={b.filing && !b.filing.received_at ? `Ask ${b.proxy?.name} for a delivery address, then message it to the booking advocate.` : `${b.proxy?.name} will ${b.filing ? "file the originals" : "appear"}. If they phone in, you can update the status for them.`} accent><div className="ph-row">{move("reached", "Mark reached court")}{release("Replace proxy")}</div></Panel>;
    case "reached": return <Panel title="Proxy at court" accent><div className="ph-row">{move("in_court", "Mark in courtroom")}{release("Replace proxy")}</div></Panel>;
    case "in_court": return <Panel title="Proxy in courtroom" hint={b.report?.returned ? "You returned the report for correction." : "The report will arrive here after the hearing."} accent />;
    case "reported": return <ReviewReport key={b.updated_at} {...ctx} />;
    case "delivered": return <Panel title="Report shared" hint={`Waiting for the booking advocate. It confirms by itself after ${config.confirm_hours} hours.`} accent />;
    case "issue": return <Resolve {...ctx} />;
    default: return (
      <Panel title={b.status === "closed" ? "Completed" : "Cancelled"} hint={b.status === "closed" ? b.resolution : b.cancel_reason} accent>
        {b.payout === "paid" ? <p>Payout sent, reference {b.payout_ref}. Waiting for the proxy to say it arrived.</p> : null}
        {b.payout === "received" ? <p>Payout received, reference {b.payout_ref}.</p> : null}
        {b.payout === "problem" ? <Note tone="bad">The proxy says the payout did not arrive: {b.payout_note}</Note> : null}
        {b.order_due && ["due", "problem"].includes(b.payout) ? <Note tone="warn">The order is still to come. You may want it before paying.</Note> : null}
        <PayoutAction b={b} act={act} ask={ask} />
        <RefundActions b={b} act={act} ask={ask} />
        {b.refund_status === "sent" ? <p>Refund of {rs(b.refunded)} sent, reference {b.refund_ref}.</p> : null}
      </Panel>
    );
  }
}
const HANDLED: Partial<Record<DeskMessage["status"], string>> = { shared: "Forwarded", answered: "You replied", held: "Not forwarded" };
const ALERT_WORDS: Record<string, [string, "ok" | "warn" | "bad" | ""]> = { sent: ["Accepted by provider", "ok"], queued: ["Waiting", "warn"], sending: ["Sending", "warn"], failed: ["Failed", "bad"], skipped: ["Not set up", ""] };
export const AlertRow = ({ a }: { a: { channel: string; template: string; status: string; error: string | null; created_at: string; code?: string | null } }) => (
  <li><span className="ph-row"><strong>{a.channel === "sms" ? "SMS" : "WhatsApp"}</strong><Pill tone={ALERT_WORDS[a.status]?.[1]}>{ALERT_WORDS[a.status]?.[0] || a.status}</Pill></span>{a.template.replace(/_/g, " ")}{a.code ? `, ${a.code}` : ""}<small>{when(a.created_at)}{a.error ? `. ${a.error}` : ""}</small></li>
);
function AdminView(ctx: Ctx) {
  const { b, act, ask } = ctx;
  const late = new Date(b.hearing_at).getTime() < Date.now() && LIVE.includes(b.status);
  const waiting = b.messages.filter((m) => m.status === "pending");
  const handled = b.messages.filter((m) => m.status !== "pending");
  const write = (side: "booker" | "proxy", who: string) => <Btn className="ph-sm" onClick={() => ask({ title: `Message the ${who}`, text: "This goes straight to them from LC.", field: "Message", button: "Send", min: 2, done: "Sent.", send: (body) => act.post(`/admin/bookings/${b.id}/message`, { side, body }) })}>Message {who}</Btn>;
  return (
    <div className="ph">
      <Head b={b} back="Dispatch" to="/admin/proxy" />
      <div className="ph-cols">
        <div>
          <AdminNow {...ctx} />
          {late ? <Panel title="The hearing time has passed" hint="If the proxy did not appear or will not report, open a review to decide on payment."><div><Btn kind="danger" onClick={() => ask({ title: "Open a review?", text: "Both advocates are told. You then decide on payment or refund.", field: "Reason, shown to the booking advocate", button: "Open review", min: 10, danger: true, send: (reason) => act.post(`/admin/bookings/${b.id}/issue`, { reason }) })}>Open a review</Btn></div></Panel> : null}
          {waiting.map((m) => <RelayCard key={m.id} m={m} act={act} ask={ask} />)}
          <Panel title="Messages">
            {handled.length ? <div className="ph-msgs">{handled.map((m) => (
              <div key={m.id} className={`ph-msg ${m.from_side === "admin" ? "mine" : ""}`}>
                <small>{m.sender}{m.from_side === "admin" ? ` to ${m.to_side === "proxy" ? "proxy" : "booking advocate"}` : ""}, {when(m.created_at)}</small>
                <span>{m.body}</span>
                {m.status === "shared" && m.shared_body !== m.body ? <small>Forwarded as: {m.shared_body}</small> : null}
                {HANDLED[m.status] ? <Pill>{HANDLED[m.status]}</Pill> : null}
              </div>
            ))}</div> : <p className="ph-muted">No messages handled yet.</p>}
            <div className="ph-row">{write("booker", "booking advocate")}{["confirmed", "reached", "in_court", "reported", "delivered", "issue", "closed"].includes(b.status) && b.proxy ? write("proxy", "proxy") : null}</div>
          </Panel>
          {b.status === "reported" ? null : <><Report b={b} /><Order {...ctx} /></>}
        </div>
        <aside>
          <Panel title="People"><Contact label="Booking advocate" p={b.booker} /><Contact label={b.status === "offered" ? "Proxy, not yet confirmed" : "Proxy"} p={b.proxy} /><small>Only LC sees these phone numbers.</small></Panel>
          <Details {...ctx} rows={[["Total paid", `${rs(b.total)}${b.free ? " (complimentary)" : b.demo_payment ? " (test payment)" : ""}`], ["Proxy fee", rs(b.proxy_fee)], ["Platform fee", `${rs(b.platform_fee)} + ${rs(b.gst)} GST`], ["Payment ID", b.payment_id]]} />
          <Panel title="History"><ol className="ph-log">{b.events.map((e) => <li key={e.id}>{e.what}<small>{e.actor}, {when(e.created_at)}</small></li>)}</ol></Panel>
          {b.alerts.length ? <Panel title="SMS and WhatsApp"><details><summary>{b.alerts.length} alerts</summary><div><ol className="ph-log">{b.alerts.map((a) => <AlertRow key={a.id} a={a} />)}</ol></div></details></Panel> : null}
        </aside>
      </div>
    </div>
  );
}

export function BookingPage() {
  const { id } = useParams<{ id: string }>();
  const query = useDesk<Booking>(`/bookings/${id}`);
  const config = useDeskConfig();
  const act = useAct();
  const [dialog, ask] = useAsk(act);
  return (
    <Loaded query={query}>{(b) => (
      <Loaded query={config}>{(settings) => {
        const ctx = { b, act, ask, config: settings };
        return <>{b.side === "admin" ? <AdminView {...ctx} /> : b.side === "booker" ? <BookerView {...ctx} /> : <ProxyView {...ctx} />}{dialog}</>;
      }}</Loaded>
    )}</Loaded>
  );
}
