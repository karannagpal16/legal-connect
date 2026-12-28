import { useState, type FormEvent } from "react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/workspace";
import { AlertRow, PayoutAction, RefundActions } from "./BookingPage";
import {
  BookingList, Btn, Empty, Err, FileButton, FileReview, Loaded, Note, Panel, Pill, RelayCard, bookingPath, formValues, rs, useAct, useAsk, useDesk, useMe, when,
  type Booking, type Side, type Status, type Tier,
} from "./shared";

export function Dispatch() {
  const query = useDesk<Booking[]>("/bookings");
  return (
    <Loaded query={query}>{(all) => {
      const pick = (...states: Status[]) => all.filter((b) => states.includes(b.status));
      const lane = (title: string, items: Booking[], empty: string) => <section className="ph-stack"><h2>{title} ({items.length})</h2><BookingList items={items} empty={empty} /></section>;
      const old = pick("closed", "cancelled").reverse();
      return (
        <div className="ph">
          <h1>Dispatch</h1>
          <div className="ph-lanes">
            {lane("Needs a proxy", pick("queued"), "Every paid booking has been assigned.")}
            {lane("In progress", pick("offered", "confirmed", "reached", "in_court"), "No appearances in progress.")}
            {lane("Check and close", pick("issue", "reported", "delivered"), "No reports or issues waiting.")}
          </div>
          {old.length ? <details><summary>Completed and cancelled ({old.length})</summary><div><BookingList items={old} empty="" /></div></details> : null}
        </div>
      );
    }}</Loaded>
  );
}

interface Relay {
  messages: Array<{ id: number; booking_id: number; code: string; work_label: string; court: string; hearing_at: string; from_side: Side; sender: string; body: string; suggested: string; flagged: boolean; can_share: boolean }>;
  files: Array<{ id: number; name: string; kind: "brief" | "order"; booking_id: number; code: string; work_label: string; court: string; hearing_at: string; sender: string }>;
}
export function AdminMessages() {
  const query = useDesk<Relay>("/admin/relay");
  const act = useAct();
  const [dialog, ask] = useAsk(act);
  const head = (m: { booking_id: number; code: string; work_label: string; court: string; hearing_at: string }) => <div><Link href={bookingPath({ id: m.booking_id }, true)}>{m.code}</Link><br /><small>{m.work_label}, {m.court}, {when(m.hearing_at)}</small></div>;
  return (
    <Loaded query={query}>{({ messages, files }) => (
      <div className="ph ph-narrow">
        <div className="ph-lead"><h1>Messages and files to review</h1><p>Nothing reaches the other advocate until you forward it. Nearest hearings come first.</p></div>
        {messages.map((m) => <RelayCard key={m.id} m={m} head={head(m)} act={act} ask={ask} />)}
        {files.map((f) => (
          <section key={f.id} className="ph-panel ph-accent">
            <div className="ph-row ph-between">{head(f)}<Pill tone="info">{f.kind === "order" ? "Order for the booking advocate" : "Paper for the proxy"}</Pill></div>
            <p>From <strong>{f.sender}</strong>. Open it and check for contact details.</p>
            <div className="ph-row"><FileButton id={f.id} name={f.name} /><FileReview id={f.id} act={act} ask={ask} /></div>
          </section>
        ))}
        {messages.length || files.length ? null : <Empty>Nothing is waiting for review.</Empty>}
        {dialog}
      </div>
    )}</Loaded>
  );
}

interface AdvocateRow { id: string; name: string; email: string; phone: string | null; enrol: string | null; council: string | null; years: number | null; verification: "verified" | "pending" | "rejected"; verification_id: string | null; id_file: number | null; done: number; available: boolean; ready: boolean; suspended: boolean; courts: string }
const CHECKED = { verified: ["Verified", "ok"], pending: ["To verify", "warn"], rejected: ["Not verified", "bad"] } as const;
export function AdminAdvocates() {
  const query = useDesk<AdvocateRow[]>("/admin/advocates", { every: 30_000 });
  const act = useAct();
  const [dialog, ask] = useAsk(act);
  const [search, setSearch] = useState("");
  const decide = (row: AdvocateRow, status: "approved" | "rejected", note?: string) => workspaceRequest(`/api/admin/verifications/${row.verification_id}`, act.token, { method: "PATCH", body: JSON.stringify({ status, note }) });
  return (
    <Loaded query={query}>{(rows) => {
      const shown = rows.filter((row) => `${row.name} ${row.enrol} ${row.courts} ${row.phone} ${row.email}`.toLowerCase().includes(search.trim().toLowerCase()));
      return (
        <div className="ph">
          <div className="ph-lead"><h1>Advocates</h1><p>Check the ID card and enrolment number against the State Bar Council roll before verifying.</p></div>
          <div className="ph-form"><label>Search<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, court, phone or enrolment number" /></label></div>
          <div className="ph-lanes">{shown.map((row) => (
            <section key={row.id} className="ph-panel">
              <div className="ph-row ph-between"><h2>{row.name}</h2><Pill tone={CHECKED[row.verification][1]}>{CHECKED[row.verification][0]}</Pill></div>
              <div><strong>{row.enrol || "Enrolment number not entered in Proxy Hub yet"}</strong><br />{[row.council, row.years ? `${row.years} years in practice` : null].filter(Boolean).join(", ")}</div>
              <p>{row.courts || "No courts chosen"}</p>
              <p className="ph-muted">{row.phone ? <a href={`tel:${row.phone}`}>{row.phone}</a> : "No phone number"}<br />{row.email}<br />{row.done} completed. {row.suspended ? "Account suspended." : row.available ? "Available." : "Not taking work."}{row.ready ? "" : " Details incomplete."}</p>
              <div className="ph-row">
                {row.id_file ? <FileButton id={row.id_file} name="ID card" /> : <small>No ID card uploaded</small>}
                {row.verification_id && row.verification !== "verified" ? <Btn kind="primary" className="ph-sm" busy={act.busy} onClick={() => act.run(() => decide(row, "approved"), `${row.name} is verified.`).catch((e: Error) => act.toast({ title: e.message, variant: "destructive" }))}>Verify</Btn> : null}
                {row.verification_id && row.verification !== "rejected" ? <Btn kind="danger" className="ph-sm" onClick={() => ask({ title: row.verification === "verified" ? "Remove verification?" : "Mark as not verified?", text: "They will not be able to book or accept work.", field: "Reason", button: "Mark not verified", min: 5, danger: true, done: "Updated.", send: (note) => decide(row, "rejected", note) })}>{row.verification === "verified" ? "Remove verification" : "Reject"}</Btn> : null}
              </div>
            </section>
          ))}</div>
          {shown.length ? null : <Empty>{rows.length ? "No advocate matches that search." : "Advocates appear here after they sign up."}</Empty>}
          {dialog}
        </div>
      );
    }}</Loaded>
  );
}

const PAYOUT: Record<string, string> = { none: "None", due: "Due", problem: "Not received", paid: "Sent", received: "Received" };
export function AdminMoney() {
  const query = useDesk<Booking[]>("/admin/money");
  const act = useAct();
  const [dialog, ask] = useAsk(act);
  return (
    <Loaded query={query}>{(all) => {
      const due = all.filter((b) => ["due", "problem"].includes(b.payout));
      const refunds = all.filter((b) => b.refund_status === "due");
      return (
        <div className="ph">
          <h1>Money</h1>
          <h2>Payouts due ({due.length})</h2>
          {due.length ? due.map((b) => (
            <section key={b.id} className="ph-panel">
              <div className="ph-row ph-between"><div><strong>{b.proxy?.name}</strong><br /><Link href={bookingPath(b)}>{b.code}</Link></div><span className="ph-total">{rs(b.proxy_fee)}</span></div>
              {b.payout === "problem" ? <Note tone="bad">Not received: {b.payout_note}</Note> : null}
              {b.order_due ? <Note tone="warn">The order is still to come. You may want it before paying.</Note> : null}
              <PayoutAction b={b} act={act} ask={ask} />
            </section>
          )) : <Empty>No payouts due.</Empty>}
          <h2>Refunds to send ({refunds.length})</h2>
          {refunds.length ? refunds.map((b) => (
            <section key={b.id} className="ph-panel">
              <div className="ph-row ph-between"><div><strong>{b.booker?.name}</strong><br /><Link href={bookingPath(b)}>{b.code}</Link> <small>paid with {b.payment_id}</small></div><span className="ph-total">{rs(b.refunded)}</span></div>
              <RefundActions b={b} act={act} ask={ask} />
            </section>
          )) : <Empty>No refunds waiting.</Empty>}
          <Panel title="All payments">{all.length ? (
            <div className="ph-table"><table><thead><tr><th>Booking</th><th>Paid by</th><th className="num">Total</th><th className="num">Proxy fee</th><th className="num">Platform and GST</th><th>Refund</th><th>Payout</th></tr></thead>
              <tbody>{all.map((b) => (
                <tr key={b.id}><td data-l="Booking"><Link href={bookingPath(b)}>{b.code}</Link></td><td data-l="Paid by">{b.booker?.name}</td><td data-l="Total" className="num">{b.free ? "Free" : rs(b.total)}</td><td data-l="Proxy fee" className="num">{rs(b.proxy_fee)}</td><td data-l="Platform and GST" className="num">{rs(b.platform_fee + b.gst)}</td>
                  <td data-l="Refund">{b.refunded ? `${rs(b.refunded)}, ${b.refund_status === "sent" ? b.refund_ref : "to send"}` : "None"}</td><td data-l="Payout">{PAYOUT[b.payout]}{b.payout_ref ? `, ${b.payout_ref}` : ""}</td></tr>
              ))}</tbody></table></div>
          ) : <Empty>Payments appear here after the first booking.</Empty>}</Panel>
          {dialog}
        </div>
      );
    }}</Loaded>
  );
}

interface Channel { connected: boolean; provider: string | null; missing: string[] }
interface SettingsData {
  prices: Record<Tier, number>; tiers: Record<Tier, string>; platform_total: number; offer_minutes: number; filing_days: number; courts: Array<{ id: number; name: string; active: boolean }>; channels: Record<string, Channel>; desk_emails: string[]; desk_phones: number; admin_phones: number;
  payments: { live: boolean; webhook: boolean; test_key: boolean }; email: boolean; templates: Array<{ key: string; text: string }>;
  log: Array<{ id: number; channel: string; template: string; status: string; error: string | null; created_at: string; code: string | null }>;
}
const channel = (c: Channel): [boolean, string] => (!c.connected ? [false, "Not connected yet."] : c.missing.length ? [false, `Connected, but ${c.missing.length} approved template IDs are missing: ${c.missing.join(", ")}.`] : [true, `Connected through ${c.provider}.`]);
export function AdminSettings() {
  const query = useDesk<SettingsData>("/admin/settings", { every: 30_000 });
  const me = useMe();
  const act = useAct();
  const [error, setError] = useState("");
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { offer_minutes, filing_days, ...prices } = formValues(event.currentTarget);
    setError("");
    act.run(() => act.post("/admin/settings", { prices, offer_minutes, filing_days }), "Settings saved.").catch((e: Error) => setError(e.message));
  };
  const addCourt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    act.run(() => act.post("/admin/courts", formValues(form)), "Court added.").then(() => form.reset(), (e: Error) => act.toast({ title: e.message, variant: "destructive" }));
  };
  return (
    <Loaded query={query}>{(s) => {
      const phones = s.admin_phones + s.desk_phones;
      const checks: Array<[string, boolean, string]> = [
        ["Payments", s.payments.live && !s.payments.test_key, s.payments.live ? (s.payments.test_key ? "Razorpay test keys are in use. No real money moves." : "Razorpay is connected.") : "Razorpay keys are missing."],
        ["Payment confirmations", s.payments.webhook, s.payments.webhook ? "The Razorpay webhook secret is set." : "The Razorpay webhook secret is missing."],
        ["Email", s.email, s.email ? `LC alerts go to ${s.desk_emails.join(", ")}.` : "Not connected. LC alerts, advocate emails and password reset codes cannot be sent."],
        ["SMS (can follow later)", ...channel(s.channels.sms)],
        ["WhatsApp (can follow later)", ...channel(s.channels.whatsapp)],
        ["LC phone (for SMS and WhatsApp)", phones > 0, phones ? `${phones} number${phones > 1 ? "s" : ""} will get new-booking alerts.` : "No LC phone number is set."],
      ];
      return (
        <div className="ph">
          <h1>Settings</h1>
          <div className="ph-cols">
            <div>
              <Panel title="Ready for launch?"><dl className="ph-facts">{checks.map(([name, ok, text]) => <div key={name}><dt>{name}</dt><dd><Pill tone={ok ? "ok" : "warn"}>{ok ? "Ready" : "To do"}</Pill> {text}</dd></div>)}</dl>
                <div><Btn busy={act.busy} onClick={() => act.tap("/test-alert", {}, "Test email sent. Check your inbox and spam folder.")}>Send me a test alert</Btn></div></Panel>
              <form className="ph-panel ph-form" onSubmit={save}>
                <div><h2>Prices and time limits</h2><p className="ph-muted">Each price is what the advocate pays in total. {rs(s.platform_total)} of it is the platform fee with GST, and the rest goes to the proxy. Changes apply to new bookings.</p></div>
                <div className="ph-two">{(Object.keys(s.tiers) as Tier[]).map((key) => <label key={key}>{s.tiers[key]} (₹)<input name={key} type="number" inputMode="numeric" defaultValue={s.prices[key]} required /></label>)}
                  <label>Minutes a proxy has to reply<input name="offer_minutes" type="number" inputMode="numeric" min={5} max={240} defaultValue={s.offer_minutes} required /></label>
                  <label>Working days to file originals<input name="filing_days" type="number" inputMode="numeric" min={1} max={60} defaultValue={s.filing_days} required /></label></div>
                <Err>{error}</Err><div><Btn type="submit" kind="primary" busy={act.busy}>Save</Btn></div>
              </form>
              <Panel title="Recent SMS and WhatsApp alerts" hint="“Accepted by provider” means it was handed over, not that the phone received it.">{s.log.length ? <ol className="ph-log">{s.log.map((a) => <AlertRow key={a.id} a={a} />)}</ol> : <Empty>No alerts yet.</Empty>}</Panel>
            </div>
            <aside>
              <Panel title="Courts">
                {s.courts.map((court) => <label key={court.id} className="ph-check"><input type="checkbox" checked={court.active} disabled={act.busy} onChange={(e) => act.tap("/admin/courts", { id: court.id, active: e.target.checked }, "Courts updated.")} /><span>{court.name}</span></label>)}
                <form className="ph-form" onSubmit={addCourt}><label>Add a court<input name="name" minLength={4} maxLength={100} required /></label><div><Btn type="submit" busy={act.busy}>Add court</Btn></div></form>
              </Panel>
              <Panel title="Alert wording" hint="Register these exact texts for SMS and WhatsApp."><details><summary>Show all {s.templates.length}</summary><div><ol className="ph-log">{s.templates.map((t) => <li key={t.key}><strong>{t.key}</strong><small>{t.text}</small></li>)}</ol></div></details></Panel>
              {me.data?.old ? <p><Link href="/admin/missions">Open {me.data.old} unfinished missions from the earlier Proxy Hub</Link></p> : null}
            </aside>
          </div>
        </div>
      );
    }}</Loaded>
  );
}
