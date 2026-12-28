import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import {
  BookingList, Btn, CourtChips, Err, Loaded, Note, PICK, Panel, dayOf, formValues, fileBy, longDate, nextWorkingDay, packFile, pickedFiles, rs, uploadAll, useAct, useDesk, useDeskConfig, useMe,
  type Booking, type DeskConfig, type Me, type MeResponse, type Status, type Tier,
} from "./shared";

const OVER: Status[] = ["closed", "cancelled"];
const GROUNDS = ["Counsel is before another court.", "Counsel is unwell.", "Time needed to file a reply.", "Prefer a date after 4 weeks."];

/** Shows the page once the advocate's Proxy Hub details are complete; until then, asks for them. */
function Gate({ children }: { children: (me: Me, data: MeResponse) => ReactNode }) {
  const me = useMe();
  return (
    <Loaded query={me}>{(data) => (data.me.ready ? (
      <div className="ph">
        {data.me.verified ? null : <Note tone={data.me.rejected ? "bad" : "warn"}>{data.me.rejected ? "LC could not verify your enrolment. Check your details in Account and contact LC." : <>LC is checking your enrolment. You can book and accept work once it is verified.{data.me.has_id ? "" : <> <Link href="/advocate/proxy/account">Add your Bar Council ID card</Link> to speed this up.</>}</>}</Note>}
        {children(data.me, data)}
      </div>
    ) : (
      <div className="ph ph-narrow">
        <div className="ph-lead"><h1>Your details</h1><p>One time only. You can change them later in Account.</p></div>
        <ProfileForm me={data.me} />
      </div>
    ))}</Loaded>
  );
}

export function ProfileForm({ me }: { me: Me }) {
  const config = useDeskConfig();
  const act = useAct();
  const [courts, setCourts] = useState<number[]>(me.courts);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    try {
      await act.run(async () => {
        const values = formValues(form);
        await act.post("/profile", { ...values, courts, sms_on: values.sms_on === "on", whatsapp_on: values.whatsapp_on === "on" });
        const [card] = pickedFiles(form, "card");
        if (card) await act.post("/id-card", { file: await packFile(card) });
      }, "Details saved.");
    } catch (problem) { setError((problem as Error).message); }
  };
  return (
    <form className="ph-panel ph-form" onSubmit={submit}>
      <div className="ph-two">
        <label>Mobile number<input name="phone" type="tel" inputMode="tel" autoComplete="tel" defaultValue={me.phone} placeholder="10-digit number" required /></label>
        <label>Enrolment number<input name="enrol" defaultValue={me.enrol} placeholder="D/1234/2015" required /></label>
      </div>
      <fieldset><legend>Courts where you practise</legend>{config.data ? <CourtChips courts={config.data.courts} selected={courts} onChange={setCourts} /> : null}</fieldset>
      <label>UPI ID for your proxy fees <i>Optional. Needed before LC can pay you</i><input name="upi" defaultValue={me.upi} placeholder="name@bank" autoCapitalize="none" autoCorrect="off" /></label>
      <label>Bar Council ID card <i>{me.has_id ? "Uploaded. Choose a file to replace it" : "Photo or PDF"}</i><input type="file" name="card" accept={PICK} /></label>
      <fieldset><legend>Booking alerts</legend>
        <label className="ph-check"><input type="checkbox" name="sms_on" defaultChecked={me.sms_on} /><span>SMS</span></label>
        <label className="ph-check"><input type="checkbox" name="whatsapp_on" defaultChecked={me.whatsapp_on} /><span>WhatsApp</span></label>
        <small>Alerts always appear in the app, and important ones are emailed.</small>
      </fieldset>
      <small>Your phone, email and UPI ID are seen only by LC. The other advocate sees your name and enrolment number.</small>
      <Err>{error}</Err>
      <div><Btn type="submit" kind="primary" busy={act.busy}>Save details</Btn></div>
    </form>
  );
}

function tierOf(date: string, time: string): Tier {
  const at = Date.parse(`${date}T${time}:00+05:30`);
  if (at - Date.now() <= 3 * 3_600_000) return "urgent";
  return date === dayOf(Date.now()) ? "priority" : "standard";
}
function BookForm({ me, config, last }: { me: Me; config: DeskConfig; last?: Booking }) {
  const act = useAct();
  const [, go] = useLocation();
  const again = new URLSearchParams(window.location.search).has("again") ? last : undefined;
  const [court, setCourt] = useState<number[]>(last && config.courts.some((c) => c.id === last.court_id) ? [last.court_id] : []);
  const [work, setWork] = useState(last?.work === "counter_filing" ? "appearance" : last?.work || "adjournment");
  const nextDate = again?.report?.next_date;
  const [date, setDate] = useState(nextDate && nextDate >= dayOf(Date.now()) ? nextDate : nextWorkingDay());
  const [accepted, setAccepted] = useState("");
  const filing = work === "counter_filing";
  const lastDay = filing && accepted ? fileBy(accepted, config.filing_days) : "";
  const [time, setTime] = useState("10:00");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const tier = tierOf(date, time);
  const price = config.prices[tier];
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    if (!court.length) { setError("Choose a court."); return; }
    try {
      const files = pickedFiles(form, "files");
      let problem = "";
      const made = await act.run(async () => {
        const packed = [];
        for (const file of files) packed.push(await packFile(file)); // checks every file before anything is created
        const values = formValues(form);
        const booking = await act.post<Booking>("/bookings", { ...values, limitation_ok: values.limitation_ok === "on", prefer_from: values.prefer === "on" ? again?.id : undefined, court_id: court[0], work, date, time, instructions: notes });
        await uploadAll(act, booking.id, files).catch((e: Error) => { problem = e.message; });
        return booking;
      });
      if (problem) act.toast({ title: "Booking saved, but a paper was not added", description: problem, variant: "destructive" });
      if (made) go(`/advocate/proxy/b/${made.id}${problem ? "" : "?pay=1"}`);
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <form className="ph-panel ph-form" onSubmit={submit}>
      <fieldset><legend>Court</legend><CourtChips courts={config.courts} selected={court} onChange={setCourt} single /></fieldset>
      <fieldset><legend>Work</legend><div className="ph-chips">{Object.entries(config.work).map(([key, text]) => <label key={key} className={`ph-chip ${key === work ? "on" : ""}`}><input type="radio" name="work" checked={key === work} onChange={() => setWork(key)} />{text}</label>)}</div></fieldset>
      {filing ? (
        <>
          <Note>You e-file from your own login. The proxy then files your signed originals at this court's counter and sends you the stamped receipt. Never share your e-filing password, OTP or digital signature.</Note>
          <div className="ph-two">
            <label>E-filing number<input name="efiling_no" minLength={3} maxLength={60} required /></label>
            <label>Accepted online on<input type="date" name="accepted_on" value={accepted} max={dayOf(Date.now())} onChange={(e) => setAccepted(e.target.value)} required /></label>
          </div>
          {lastDay ? <Note tone={date > lastDay ? "bad" : "info"}>{date > lastDay ? "The date below is after the last day to file. " : ""}File by <strong>{longDate(lastDay)}</strong>. This counts {config.filing_days} working days and does not include court holidays, so check them.</Note> : null}
          <label className="ph-check"><input type="checkbox" name="limitation_ok" required /><span>Limitation is not about to expire in this matter. I understand that courier or counter delays can happen.</span></label>
        </>
      ) : null}
      <div className="ph-two">
        <label>{filing ? "File on" : "Hearing date"}<input type="date" value={date} min={dayOf(Date.now())} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>Time<input type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></label>
      </div>
      <label>Case title<input name="case_title" defaultValue={again?.case_title} placeholder="Sharma v. Verma" minLength={3} maxLength={200} required /></label>
      {again?.proxy ? <label className="ph-check"><input type="checkbox" name="prefer" defaultChecked /><span>Ask LC for {again.proxy.name} again</span></label> : null}
      <label>Instructions {work === "other" ? null : <i>Optional</i>}<textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="State the true ground and anything the proxy must say or avoid." required={work === "other"} minLength={work === "other" ? 10 : undefined} maxLength={4000} /></label>
      {work === "adjournment" ? <div className="ph-row">{GROUNDS.map((line) => <button key={line} type="button" className="ph-quick" onClick={() => setNotes((now) => (now.includes(line) ? now : `${now.trim()} ${line}`.trim()))}>{line}</button>)}</div> : null}
      <details><summary>Courtroom, item number and papers (can be added later)</summary><div className="ph-form">
        <div className="ph-two">
          <label>Courtroom<input name="courtroom" defaultValue={again?.courtroom} maxLength={40} /></label>
          <label>Item number<input name="item_no" maxLength={20} /></label>
          <label>Case number<input name="case_no" defaultValue={again?.case_no} maxLength={80} /></label>
          <label>Appearing for<input name="appearing_for" defaultValue={again?.appearing_for} placeholder="Defendant" maxLength={80} /></label>
        </div>
        <label>Papers <i>PDF, JPG or PNG, up to 8 MB each</i><input type="file" name="files" multiple accept={PICK} /></label>
      </div></details>
      <Err>{error}</Err>
      <div className="ph-pay">
        <div><span className="ph-total">{rs(price.total)}</span><small>{price.label}: {rs(price.proxy_fee)} proxy + {rs(price.platform_fee + price.gst)} platform and GST</small></div>
        <Btn type="submit" kind="gold" busy={act.busy} disabled={!me.verified}>Continue to payment</Btn>
      </div>
    </form>
  );
}
export function BookProxy() {
  const config = useDeskConfig();
  const bookings = useDesk<Booking[]>("/bookings");
  return (
    <Gate>{(me) => (
      <Loaded query={config}>{(settings) => <Loaded query={bookings}>{(all) => {
        const active = all.filter((b) => !OVER.includes(b.status)).slice(0, 3);
        const wanted = Number(new URLSearchParams(window.location.search).get("again"));
        return (
          <>
            <div className="ph-lead"><h1>Book a proxy</h1><p>Court, date, work and case title. Then pay, and LC assigns the proxy.</p></div>
            <div className="ph-cols">
              <div><BookForm me={me} config={settings} last={all.find((b) => b.id === wanted) || all[0]} /></div>
              <aside>
                {active.length ? <><h2>In progress</h2><BookingList items={active} empty="" /></> : null}
                <Panel title="What happens next"><ol className="ph-log"><li>LC assigns an advocate who practises at that court.</li><li>You get their name when they confirm.</li><li>Questions and answers go through LC.</li><li>You receive the next date, a report and the order.</li></ol></Panel>
              </aside>
            </div>
          </>
        );
      }}</Loaded>}</Loaded>
    )}</Gate>
  );
}

export function MyBookings() {
  const bookings = useDesk<Booking[]>("/bookings");
  return (
    <Gate>{() => <Loaded query={bookings}>{(all) => {
      const past = all.filter((b) => OVER.includes(b.status));
      const today = dayOf(Date.now());
      const booked = (b: Booking) => all.some((x) => x.id > b.id && !["draft", "cancelled"].includes(x.status) && x.case_title.toLowerCase() === b.case_title.toLowerCase() && dayOf(Date.parse(x.hearing_at)) === b.report?.next_date);
      const upcoming = all.filter((b) => (b.report?.next_date || "") >= today && !booked(b)).sort((a, z) => (a.report?.next_date || "").localeCompare(z.report?.next_date || ""));
      return (
        <div className="ph-stack ph-narrow">
          <div className="ph-row ph-between"><h1>My bookings</h1><Link className="lc-button lc-button-primary" href="/advocate/proxy">Book a proxy</Link></div>
          <BookingList items={all.filter((b) => !OVER.includes(b.status))} empty="No active bookings. Book a proxy when you cannot attend a hearing." />
          {upcoming.length ? (
            <Panel title="Your next dates" hint="Taken from your hearing reports. You get a reminder three days before each one.">
              <div className="ph-stack">{upcoming.map((b) => <div key={b.id} className="ph-row ph-between"><span><strong>{longDate(b.report?.next_date)}</strong><br />{b.case_title}, {b.court}</span><Link className="lc-button lc-button-quiet ph-sm" href={`/advocate/proxy?again=${b.id}`}>Book a proxy</Link></div>)}</div>
            </Panel>
          ) : null}
          {past.length ? <><h2>Past bookings</h2><BookingList items={past} empty="" /></> : null}
        </div>
      );
    }}</Loaded>}</Gate>
  );
}

export function ProxyWork() {
  const work = useDesk<Booking[]>("/bookings?as=proxy");
  const act = useAct();
  return (
    <Gate>{(me) => <Loaded query={work}>{(all) => {
      const sum = (test: (b: Booking) => boolean) => rs(all.filter(test).reduce((total, b) => total + b.proxy_fee, 0));
      const pick = (...states: Status[]) => all.filter((b) => states.includes(b.status));
      const offers = pick("offered");
      const done = pick("delivered", "closed", "cancelled", "issue");
      return (
        <div className="ph-stack ph-narrow">
          <h1>Proxy work</h1>
          {offers.length ? <><h2>Reply needed</h2><BookingList items={offers} empty="" /></> : null}
          <h2>Accepted work</h2>
          <BookingList items={pick("confirmed", "reached", "in_court", "reported").reverse()} empty="Nothing accepted yet. You will get an alert when LC assigns work to you." />
          <Panel title="Your fees">
            <dl className="ph-facts"><div><dt>Awaiting confirmation</dt><dd>{sum((b) => ["reported", "delivered"].includes(b.status) && !b.free)}</dd></div><div><dt>Due to you</dt><dd>{sum((b) => ["due", "problem"].includes(b.payout))}</dd></div><div><dt>Paid</dt><dd>{sum((b) => ["paid", "received"].includes(b.payout))}</dd></div></dl>
            {me.upi ? null : <Note tone="warn">Add your UPI ID in <Link href="/advocate/proxy/account">Account</Link> so LC can pay you.</Note>}
          </Panel>
          <label className="ph-panel"><span className="ph-check"><input type="checkbox" checked={me.available} disabled={act.busy} onChange={(e) => act.tap("/availability", { available: e.target.checked }, e.target.checked ? "You are available for proxy work." : "LC will not assign you new work.")} /><span><strong>Available for proxy work</strong><small>Turn this off and LC will not assign you new work.</small></span></span></label>
          {done.length ? <><h2>Finished</h2><BookingList items={done} empty="" /></> : null}
        </div>
      );
    }}</Loaded>}</Gate>
  );
}

const HELP: Array<[string, string]> = [
  ["Booking a proxy", "Choose the court, date and work, type the case title, and pay. Courtroom, item number and papers can be added later."],
  ["Who appears", "LC assigns a verified advocate. You get their name and enrolment number once they confirm."],
  ["Questions", "Send them from the booking. LC checks each message and forwards it. Phone numbers and emails are never passed on."],
  ["On the day", "You are told when the proxy reaches court. After the hearing, LC checks the report and the order, then shares them with you."],
  ["Taking proxy work", "Keep “Available for proxy work” on. Assigned work appears under Proxy work with a time limit to reply."],
  ["Adding the order", "Attach a photo or PDF with your report. If the order is not ready, choose “Not ready yet” and add it later from the same booking."],
  ["Getting paid", "Your fee is due once the booking advocate confirms, or by itself after the waiting time shown on the booking. LC pays your UPI ID and sends the reference."],
  ["Cancelling", "Full refund before a proxy confirms, or more than 24 hours before the hearing. Within 24 hours, the platform fee and GST are kept."],
];
export function ProxyAccount() {
  const act = useAct();
  return (
    <Gate>{(me, data) => (
      <div className="ph-stack ph-narrow">
        <div className="ph-lead"><h1>Account</h1><p>{me.name}{me.council ? `, ${me.council}` : ""}</p></div>
        {me.verified ? <Note tone="ok">Your enrolment is verified.</Note> : null}
        <ProfileForm me={me} />
        <Panel title="Check your alerts" hint={`Sends a test message to ${me.phone}.`}><div><Btn busy={act.busy} disabled={!me.sms_on && !me.whatsapp_on} onClick={() => act.tap("/test-alert", {}, "Test requested. If nothing arrives in a few minutes, tell LC.")}>Send me a test alert</Btn></div></Panel>
        <Panel title="How Proxy Hub works">{HELP.map(([title, text]) => <details key={title}><summary>{title}</summary><div>{text}</div></details>)}</Panel>
        {data.old ? <p><Link href="/advocate/proxy/classic">Open {data.old} unfinished {data.old === 1 ? "mission" : "missions"} from the earlier Proxy Hub</Link></p> : null}
      </div>
    )}</Gate>
  );
}
