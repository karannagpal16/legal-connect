import { letterDate, LetterPage, Signature } from "@/components/chamber/Letter";
import type { ChamberIdentity } from "@/lib/chamberIdentity";
import { inWords, money, type Invoice, type InvoiceSettings, type Payment } from "@/lib/chamberInvoices";

interface Props { invoice: Invoice; identity: ChamberIdentity; settings: InvoiceSettings }

/** An issued invoice keeps the details it was issued with; only the logo comes from today's look. */
const detailsOf = ({ invoice, identity, settings }: Props) => ({
  look: invoice.printed ? { ...invoice.printed.letterhead, logo: identity.logo } : identity,
  terms: invoice.printed?.settings || settings,
});
const billedTo = (invoice: Invoice) => [invoice.clientName, invoice.clientAddress, invoice.clientGstin && `GSTIN: ${invoice.clientGstin}`].filter(Boolean).join("\n");

export function InvoicePaper(props: Props) {
  const { invoice } = props;
  const { look, terms } = detailsOf(props);
  const paid = (invoice.payments || []).reduce((sum, item) => sum + item.amount, 0);
  const tds = (invoice.payments || []).reduce((sum, item) => sum + item.tds, 0);
  const ids = [terms.pan && `PAN: ${terms.pan}`, terms.gstin && `GSTIN: ${terms.gstin}`, terms.sac && `SAC: ${terms.sac}`].filter(Boolean);
  const bank = [terms.accountName && `Account name: ${terms.accountName}`, terms.accountNumber && `Account number: ${terms.accountNumber}`, terms.ifsc && `IFSC: ${terms.ifsc}`, terms.bank && `Bank: ${terms.bank}`, terms.upi && `UPI: ${terms.upi}`].filter(Boolean);
  const line = (label: string, amount: number, total = false) => <tr className={total ? "total" : undefined}><td>{label}</td><td>{money(amount)}</td></tr>;
  return (
    <LetterPage identity={look}>
      <p className="lc-bill-title">{terms.title}</p>
      {invoice.status === "draft" ? <p className="lc-bill-mark">DRAFT. Not yet issued.</p> : null}
      {invoice.cancelled ? <p className="lc-bill-mark">CANCELLED on {letterDate(invoice.cancelled.date)}</p> : null}
      <div className="lc-letter-line"><span>{invoice.number ? <>No: <strong>{invoice.number}</strong></> : "No: given when issued"}</span><span>{letterDate(invoice.date)}</span></div>
      <p>To,{"\n"}{billedTo(invoice)}</p>
      {invoice.matter ? <p className="lc-letter-subject">Matter: {invoice.matter}</p> : null}
      <table className="lc-bill">
        <thead><tr><th>Particulars</th><th>Amount</th></tr></thead>
        <tbody>
          {invoice.items.map((item, index) => <tr key={index}><td>{item.what}{item.kind === "expense" ? " (expense paid for you)" : ""}</td><td>{money(item.amount)}</td></tr>)}
          {line("Total", invoice.total, true)}
          {invoice.advance ? line("Less: advance received", invoice.advance) : null}
          {paid ? line("Less: payments received", paid) : null}
          {tds ? line("Less: TDS deducted", tds) : null}
          {(invoice.advance || paid || tds) && !invoice.cancelled ? line("Balance due", invoice.balance, true) : null}
        </tbody>
      </table>
      <p>Total in words: {inWords(invoice.total)}</p>
      {invoice.dueDate && !invoice.cancelled ? <p>Please pay by {letterDate(invoice.dueDate)}.</p> : null}
      {[invoice.taxNote, terms.terms, ids.join("   ")].filter(Boolean).map((text) => <p key={text} className="lc-bill-small">{text}</p>)}
      <div className="lc-bill-end">
        {bank.length ? <p className="lc-bill-small"><strong>Pay to</strong>{"\n"}{bank.join("\n")}</p> : null}
        <Signature identity={look} before={`For ${look.firmName}`} />
      </div>
    </LetterPage>
  );
}

export function ReceiptPaper({ payment, ...props }: Props & { payment: Payment }) {
  const { invoice } = props;
  const { look } = detailsOf(props);
  return (
    <LetterPage identity={look}>
      <p className="lc-bill-title">Receipt</p>
      <div className="lc-letter-line"><span>No: <strong>{invoice.number}/R{payment.no}</strong></span><span>{letterDate(payment.date)}</span></div>
      <p>Received from{"\n"}{billedTo(invoice)}</p>
      <table className="lc-bill">
        <thead><tr><th>Particulars</th><th>Amount</th></tr></thead>
        <tbody>
          <tr><td>Towards {invoice.number} dated {letterDate(invoice.date)}{invoice.matter ? `, ${invoice.matter}` : ""}</td><td>{money(payment.amount)}</td></tr>
          {payment.tds ? <tr><td>TDS deducted by you</td><td>{money(payment.tds)}</td></tr> : null}
        </tbody>
      </table>
      {payment.amount ? <p>Amount received in words: {inWords(payment.amount)}</p> : null}
      <p>Paid by {payment.mode}{payment.ref ? `, reference ${payment.ref}` : ""}.</p>
      <Signature identity={look} before={`For ${look.firmName}`} />
    </LetterPage>
  );
}
