import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Plus, Settings2 } from "lucide-react";
import { Link } from "wouter";
import { InvoicePaper, ReceiptPaper } from "@/components/chamber/InvoicePaper";
import { printPage, PrintSheet } from "@/components/chamber/PrintSheet";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { useChamberIdentity } from "@/lib/chamberIdentity";
import { CLIENT_TYPES, invoicesUrl, MODES, money, statusOf, type ClientType, type Invoice, type InvoicesData, type InvoiceSettings } from "@/lib/chamberInvoices";
import { shortDate, ui } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

type View = { name: "list" } | { name: "settings" } | { name: "form"; invoice?: Invoice } | { name: "invoice"; id: string };
type Send = (url: string, method: string, body?: unknown) => Promise<{ invoice?: Invoice }>;
const Problem = ({ error }: { error: Error | null }) => (error ? <p role="alert" className="text-sm text-destructive">{error.message}</p> : null);
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="block text-sm font-semibold">{label}{children}</label>;

/** Invoices in the advocate's own firm name. Legal Connect cannot see them. */
export function Invoices() {
  const { session } = useAuth();
  const client = useQueryClient();
  const [view, setView] = useState<View>({ name: "list" });
  const { identity, isLoading: lookLoading } = useChamberIdentity();
  const key = ["chamber-invoices", session?.user.id];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => workspaceRequest<InvoicesData>(invoicesUrl, session?.token) });
  const send: Send = async (url, method, body) => {
    const answer = await workspaceRequest<{ invoice?: Invoice }>(url, session?.token, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    await client.invalidateQueries({ queryKey: key });
    return answer;
  };

  const heading = <div><h1 className="font-serif text-3xl font-bold text-foreground">Invoices</h1><p className="mt-1 text-muted-foreground">In your firm's name. Legal Connect cannot see them.</p></div>;
  if (error) return <div className="space-y-4">{heading}<Problem error={error} /></div>;
  if (!data || lookLoading) return <div className="space-y-4">{heading}<p className="text-muted-foreground">Loading…</p></div>;
  if (!identity) return <div className="space-y-4">{heading}<div className={ui.card}><p>Invoices use your letterhead. Set it up once to begin.</p><Link href="/advocate/look" className={ui.main}>Set up chamber look</Link></div></div>;

  const toList = () => setView({ name: "list" });
  const back = <button type="button" className="inline-flex min-h-[44px] items-center gap-2 font-semibold text-foreground" onClick={toList}><ArrowLeft className="h-4 w-4" /> Invoices</button>;
  if (view.name === "settings") return <div className="space-y-4">{back}<SettingsForm settings={data.settings} send={send} onDone={toList} /></div>;
  if (view.name === "form") return <div className="space-y-4">{back}<InvoiceForm data={data} invoice={view.invoice} send={send} onDone={(id) => setView({ name: "invoice", id })} /></div>;
  const chosen = view.name === "invoice" ? data.invoices.find((item) => item.id === view.id) : undefined;
  if (chosen) return <div className="space-y-4">{back}<InvoiceView key={chosen.id} data={data} invoice={chosen} identity={identity} send={send} onEdit={() => setView({ name: "form", invoice: chosen })} onGone={toList} /></div>;

  const issued = data.invoices.filter((item) => item.status === "issued");
  const total = (list: Invoice[], pick: (item: Invoice) => number) => money(list.reduce((sum, item) => sum + pick(item), 0));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">{heading}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={ui.quiet} onClick={() => setView({ name: "settings" })}><Settings2 className="h-5 w-5" /> Invoice details</button>
          <button type="button" className={ui.main} onClick={() => setView({ name: "form" })}><Plus className="h-5 w-5" /> New invoice</button>
        </div>
      </div>
      {data.settings.wordingChecked ? null : <p role="status" className="rounded-2xl border border-border bg-card p-4">The tax wording is only a suggestion. Have your CA confirm it in Invoice details before you send an invoice.</p>}
      <dl className="grid gap-4 sm:grid-cols-2">
        {[["To collect", total(issued, (item) => item.balance)], ["Overdue", total(issued.filter((item) => statusOf(item, data.today) === "Overdue"), (item) => item.balance)]].map(([label, value]) => <div key={label} className="rounded-2xl border border-border bg-card p-5"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="text-xl font-bold text-foreground">{value}</dd></div>)}
      </dl>
      <section className={ui.card}>
        {data.invoices.length ? <ul className="space-y-3">{data.invoices.map((item) => (
          <li key={item.id} className="border-b border-border pb-3 last:border-0 last:pb-0">
            <button type="button" className="flex w-full flex-wrap items-center justify-between gap-3 text-left" onClick={() => setView({ name: "invoice", id: item.id })}>
              <span className="min-w-0 flex-1 basis-60"><span className="block break-words font-bold text-foreground underline-offset-4 hover:underline">{item.clientName}</span><span className="block text-sm text-muted-foreground">{[item.number, shortDate(item.date), item.matter].filter(Boolean).join(" · ")}</span></span>
              <span className="text-right"><span className="block font-bold text-foreground">{money(item.total)}</span><span className="block text-sm text-muted-foreground">{statusOf(item, data.today)}{item.status === "issued" && item.balance && item.balance < item.total ? `, ${money(item.balance)} left` : ""}</span></span>
            </button>
          </li>
        ))}</ul> : <p className="text-muted-foreground">No invoices yet.</p>}
      </section>
    </div>
  );
}

function InvoiceForm({ data, invoice, send, onDone }: { data: InvoicesData; invoice?: Invoice; send: Send; onDone: (id: string) => void }) {
  const rupees = (paise: number) => String(paise / 100);
  const [form, setForm] = useState({
    caseId: invoice?.caseId || "", clientName: invoice?.clientName || "", clientAddress: invoice?.clientAddress || "", clientGstin: invoice?.clientGstin || "",
    clientType: invoice?.clientType || ("individual" as ClientType), matter: invoice?.matter || "", date: invoice?.date || data.today, dueDate: invoice?.dueDate || "",
    taxNote: invoice?.taxNote ?? data.settings.note_individual, advance: invoice?.advance ? rupees(invoice.advance) : "",
    items: invoice?.items.map((item) => ({ ...item, amount: rupees(item.amount) })) || [{ what: "", kind: "fee" as const, amount: "" }],
  });
  const set = (change: Partial<typeof form>) => setForm((current) => ({ ...current, ...change }));
  const setItem = (index: number, change: Partial<(typeof form.items)[number]>) => set({ items: form.items.map((item, at) => (at === index ? { ...item, ...change } : item)) });
  const save = useMutation({
    mutationFn: () => send(invoice ? `${invoicesUrl}/${invoice.id}` : invoicesUrl, invoice ? "PUT" : "POST", form),
    onSuccess: ({ invoice: saved }) => onDone(saved!.id),
  });
  const sum = form.items.reduce((all, item) => all + (Number(item.amount) || 0), 0) * 100;
  const money0 = { inputMode: "decimal" as const, pattern: "\\d{1,9}(\\.\\d{1,2})?", title: "Rupees, for example 15000 or 15000.50" };

  return (
    <form className="space-y-6" onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }}>
      <h1 className="font-serif text-3xl font-bold text-foreground">{invoice ? "Edit draft" : "New invoice"}</h1>
      <section className={ui.card}>
        <h2 className="text-lg font-bold">Client</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Client's name"><input required maxLength={120} className={ui.field} value={form.clientName} onChange={(event) => set({ clientName: event.target.value })} /></Field>
          <Field label="Client is a"><select className={ui.field} value={form.clientType} onChange={(event) => { const clientType = event.target.value as ClientType; set({ clientType, taxNote: data.settings[`note_${clientType}`] }); }}>{CLIENT_TYPES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          <Field label="Client's address"><textarea rows={3} maxLength={400} className={ui.field} value={form.clientAddress} onChange={(event) => set({ clientAddress: event.target.value })} /></Field>
          {form.clientType === "individual" ? null : <Field label="Client's GSTIN (optional)"><input maxLength={15} className={ui.field} value={form.clientGstin} onChange={(event) => set({ clientGstin: event.target.value })} /></Field>}
        </div>
        <Field label="Case (optional)"><select className={ui.field} value={form.caseId} onChange={(event) => set({ caseId: event.target.value, matter: data.cases.find((item) => item.id === event.target.value)?.label || "" })}><option value="">No case</option>{data.cases.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
        <Field label="Matter, as printed on the invoice"><input maxLength={250} className={ui.field} value={form.matter} onChange={(event) => set({ matter: event.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Invoice date"><input type="date" required max={data.today} className={ui.field} value={form.date} onChange={(event) => set({ date: event.target.value })} /></Field>
          <Field label="Pay by (optional)"><input type="date" min={form.date} className={ui.field} value={form.dueDate} onChange={(event) => set({ dueDate: event.target.value })} /></Field>
        </div>
      </section>
      <section className={ui.card}>
        <h2 className="text-lg font-bold">Fees and expenses</h2>
        {form.items.map((item, index) => (
          <div key={index} className="flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <div className="flex-1 basis-60"><Field label="For"><input required maxLength={300} placeholder="Drafting and filing of written statement" className={ui.field} value={item.what} onChange={(event) => setItem(index, { what: event.target.value })} /></Field></div>
            <Field label="Kind"><select className={ui.field} value={item.kind} onChange={(event) => setItem(index, { kind: event.target.value as "fee" | "expense" })}><option value="fee">Fee</option><option value="expense">Expense paid for client</option></select></Field>
            <div className="w-36"><Field label="Amount (₹)"><input required {...money0} className={ui.field} value={item.amount} onChange={(event) => setItem(index, { amount: event.target.value })} /></Field></div>
            {form.items.length > 1 ? <button type="button" className={ui.quiet} aria-label={`Remove line ${index + 1}`} onClick={() => set({ items: form.items.filter((_, at) => at !== index) })}>Remove</button> : null}
          </div>
        ))}
        <button type="button" className={ui.quiet} disabled={form.items.length >= 30} onClick={() => set({ items: [...form.items, { what: "", kind: "fee", amount: "" }] })}>Add a line</button>
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4">
          <div className="w-48"><Field label="Advance already received (₹)"><input {...money0} className={ui.field} value={form.advance} onChange={(event) => set({ advance: event.target.value })} /></Field></div>
          <p className="text-xl font-bold text-foreground">Total {money(sum)}</p>
        </div>
        <Field label="Tax note"><textarea rows={2} maxLength={400} className={ui.field} value={form.taxNote} onChange={(event) => set({ taxNote: event.target.value })} /></Field>
      </section>
      <Problem error={save.error} />
      <button className={ui.main} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save draft and preview"}</button>
    </form>
  );
}

function InvoiceView({ data, invoice, identity, send, onEdit, onGone }: { data: InvoicesData; invoice: Invoice; identity: NonNullable<ReturnType<typeof useChamberIdentity>["identity"]>; send: Send; onEdit: () => void; onGone: () => void }) {
  const { toast } = useToast();
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [pay, setPay] = useState({ date: data.today, amount: "", tds: "", mode: "UPI", ref: "" });
  const [reason, setReason] = useState("");
  const url = `${invoicesUrl}/${invoice.id}`;
  const act = useMutation({ mutationFn: ({ path = "", method = "POST", body }: { path?: string; method?: string; body?: unknown; then?: () => void }) => send(`${url}${path}`, method, body), onSuccess: (_, { then }) => then?.() });
  const payment = invoice.payments?.find((item) => item.id === receiptId);
  const paper = payment ? <ReceiptPaper invoice={invoice} identity={identity} settings={data.settings} payment={payment} /> : <InvoicePaper invoice={invoice} identity={identity} settings={data.settings} />;
  const name = payment ? `Receipt ${invoice.number}-R${payment.no}` : `${invoice.number || "Draft"} ${invoice.clientName}`;

  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <div className="space-y-6">
        <section className={ui.card}>
          <h1 className="break-words font-serif text-2xl font-bold text-foreground">{invoice.number || "Draft invoice"}</h1>
          <p className="text-muted-foreground">{invoice.clientName} · {money(invoice.total)} · {statusOf(invoice, data.today)}</p>
          {invoice.cancelled ? <p>Cancelled: {invoice.cancelled.reason}</p> : null}
          {invoice.status === "draft" ? <p className="text-sm text-muted-foreground">Issuing gives it the next number. After that it cannot be edited, only cancelled.</p> : null}
          <div className="flex flex-wrap gap-2">
            {invoice.status === "draft" ? <>
              <button type="button" className={ui.main} disabled={act.isPending} onClick={() => confirm(`Issue this invoice for ${money(invoice.total)}? It cannot be edited afterwards.`) && act.mutate({ path: "/issue", then: () => toast({ title: "Invoice issued" }) })}>Issue invoice</button>
              <button type="button" className={ui.quiet} onClick={onEdit}>Edit</button>
              <button type="button" className={ui.quiet} disabled={act.isPending} onClick={() => confirm("Delete this draft?") && act.mutate({ method: "DELETE", then: onGone })}>Delete draft</button>
            </> : null}
            <button type="button" className={invoice.status === "draft" ? ui.quiet : ui.main} onClick={() => printPage(name)}>{payment ? "Print or save receipt" : "Print or save as PDF"}</button>
            {payment ? <button type="button" className={ui.quiet} onClick={() => setReceiptId(null)}>Back to invoice</button> : null}
          </div>
          <Problem error={act.error} />
        </section>

        {invoice.status === "issued" ? (
          <section className={ui.card}>
            <h2 className="text-lg font-bold">Payments</h2>
            <p>{invoice.balance ? `${money(invoice.balance)} still to come` : "Fully paid"}</p>
            {invoice.payments?.length ? <ul className="space-y-3">{invoice.payments.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <div className="flex-1 basis-48"><p className="font-bold">{money(item.amount)}{item.tds ? ` + ${money(item.tds)} TDS` : ""}</p><p className="break-words text-sm text-muted-foreground">{[shortDate(item.date), item.mode, item.ref].filter(Boolean).join(" · ")}</p></div>
                <div className="flex gap-2"><button type="button" className={ui.quiet} aria-pressed={receiptId === item.id} onClick={() => setReceiptId(item.id)}>Receipt</button><button type="button" className={ui.quiet} disabled={act.isPending} onClick={() => confirm("Remove this payment? Do this only if it was entered by mistake.") && act.mutate({ path: `/payments/${item.id}`, method: "DELETE", then: () => setReceiptId(null) })}>Remove</button></div>
              </li>
            ))}</ul> : null}
            {invoice.balance ? (
              <form className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2" onSubmit={(event: FormEvent) => { event.preventDefault(); act.mutate({ path: "/payments", body: pay, then: () => setPay({ ...pay, amount: "", tds: "", ref: "" }) }); }}>
                <Field label="Amount received (₹)"><input inputMode="decimal" className={ui.field} value={pay.amount} onChange={(event) => setPay({ ...pay, amount: event.target.value })} /></Field>
                <Field label="TDS deducted, if any (₹)"><input inputMode="decimal" className={ui.field} value={pay.tds} onChange={(event) => setPay({ ...pay, tds: event.target.value })} /></Field>
                <Field label="Date"><input type="date" required max={data.today} className={ui.field} value={pay.date} onChange={(event) => setPay({ ...pay, date: event.target.value })} /></Field>
                <Field label="Paid by"><select className={ui.field} value={pay.mode} onChange={(event) => setPay({ ...pay, mode: event.target.value })}>{MODES.map((mode) => <option key={mode}>{mode}</option>)}</select></Field>
                <Field label="Reference (optional)"><input maxLength={80} className={ui.field} value={pay.ref} onChange={(event) => setPay({ ...pay, ref: event.target.value })} /></Field>
                <div className="self-end"><button className={ui.main} disabled={act.isPending}>Add payment</button></div>
              </form>
            ) : null}
          </section>
        ) : null}

        {invoice.status === "issued" && !invoice.payments?.length ? (
          <form className={ui.card} onSubmit={(event: FormEvent) => { event.preventDefault(); if (confirm(`Cancel ${invoice.number}? This cannot be undone.`)) act.mutate({ path: "/cancel", body: { reason } }); }}>
            <h2 className="text-lg font-bold">Cancel this invoice</h2>
            <p className="text-sm text-muted-foreground">Its number is kept and marked cancelled.</p>
            <Field label="Reason"><input required minLength={3} maxLength={200} className={ui.field} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
            <button className={ui.quiet} disabled={act.isPending}>Cancel invoice</button>
          </form>
        ) : null}
      </div>
      <div className="xl:sticky xl:top-24"><div className="lc-letter-frame">{paper}</div></div>
      <PrintSheet>{paper}</PrintSheet>
    </div>
  );
}

function SettingsForm({ settings, send, onDone }: { settings: InvoiceSettings; send: Send; onDone: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState(settings);
  const save = useMutation({ mutationFn: () => send("/api/my-chamber/invoice-settings", "PUT", form), onSuccess: () => { toast({ title: "Invoice details saved" }); onDone(); } });
  const input = (key: "prefix" | "pan" | "gstin" | "sac" | "accountName" | "accountNumber" | "ifsc" | "bank" | "upi", label: string, max: number, required = false) => <Field label={label}><input required={required} maxLength={max} autoComplete="off" className={ui.field} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} /></Field>;
  const area = (key: "terms" | "note_individual" | "note_small_business" | "note_business", label: string, max: number) => <Field label={label}><textarea rows={2} maxLength={max} className={ui.field} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} /></Field>;
  return (
    <form className="space-y-6" onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }}>
      <div><h1 className="font-serif text-3xl font-bold text-foreground">Invoice details</h1><p className="mt-1 text-muted-foreground">Used on new invoices. Invoices already issued do not change.</p></div>
      <section className={ui.card}>
        <h2 className="text-lg font-bold">Title and number</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Call it"><select className={ui.field} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })}>{["Invoice", "Fee memo", "Bill of supply"].map((item) => <option key={item}>{item}</option>)}</select></Field>
          {input("prefix", "Short code", 10, true)}
          <Field label="First number this year"><input type="number" required min={1} max={99999} className={ui.field} value={form.startAt} onChange={(event) => setForm({ ...form, startAt: Number(event.target.value) })} /></Field>
        </div>
        <p className="text-sm text-muted-foreground">Example: {(form.prefix || "INV").toUpperCase()}/2026-27/{String(form.startAt || 1).padStart(3, "0")}. If you have already billed this year, enter the next number. Numbers restart at 001 every 1 April.</p>
      </section>
      <section className={ui.card}>
        <h2 className="text-lg font-bold">Tax details</h2>
        <div className="grid gap-4 sm:grid-cols-3">{input("pan", "PAN (optional)", 10)}{input("gstin", "GSTIN (optional)", 15)}{input("sac", "SAC code (optional)", 10)}</div>
        <p className="text-sm text-muted-foreground">This app does not add GST to an invoice. It prints the note below for each kind of client. The wording is a suggestion until your CA confirms it.</p>
        {area("note_individual", "Note for an individual", 400)}{area("note_small_business", "Note for a small business", 400)}{area("note_business", "Note for a business above the GST limit", 400)}
        <label className="flex min-h-[44px] items-center gap-3 font-semibold"><input type="checkbox" className="h-5 w-5" checked={form.wordingChecked} onChange={(event) => setForm({ ...form, wordingChecked: event.target.checked })} /> My CA has confirmed this wording</label>
      </section>
      <section className={ui.card}>
        <h2 className="text-lg font-bold">Where clients pay you</h2>
        <p className="text-sm text-muted-foreground">Clients pay you directly. Legal Connect does not handle this money.</p>
        <div className="grid gap-4 sm:grid-cols-2">{input("accountName", "Account name", 80)}{input("accountNumber", "Account number", 34)}{input("ifsc", "IFSC", 11)}{input("bank", "Bank and branch", 80)}{input("upi", "UPI ID", 80)}</div>
        {area("terms", "Other terms (optional)", 600)}
      </section>
      <Problem error={save.error} />
      <button className={ui.main} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save details"}</button>
    </form>
  );
}
