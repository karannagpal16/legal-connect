import type { ChamberIdentity } from "@/lib/chamberIdentity";

export type ClientType = "individual" | "small_business" | "business";
export interface InvoiceSettings {
  title: string; prefix: string; startAt: number; pan: string; gstin: string; sac: string;
  accountName: string; accountNumber: string; ifsc: string; bank: string; upi: string; terms: string;
  note_individual: string; note_small_business: string; note_business: string; wordingChecked: boolean;
}
export interface Payment { id: string; no: number; date: string; amount: number; tds: number; mode: string; ref: string }
/** All amounts are in paise. */
export interface Invoice {
  id: string; caseId: string | null; number: string | null; status: "draft" | "issued" | "cancelled";
  clientName: string; clientAddress: string; clientGstin: string; clientType: ClientType; matter: string; date: string; dueDate: string | null; taxNote: string;
  items: Array<{ what: string; kind: "fee" | "expense"; amount: number }>; total: number; advance: number; balance: number;
  payments?: Payment[]; cancelled?: { reason: string; date: string }; printed?: { letterhead: ChamberIdentity; settings: InvoiceSettings };
}
export interface InvoicesData { today: string; settings: InvoiceSettings; invoices: Invoice[]; cases: Array<{ id: string; label: string }> }

export const invoicesUrl = "/api/my-chamber/invoices";
export const CLIENT_TYPES: Array<[ClientType, string]> = [["individual", "Individual"], ["small_business", "Small business (below GST limit)"], ["business", "Business (above GST limit)"]];
export const MODES = ["UPI", "Bank transfer", "Cheque", "Cash", "Other"];
export const money = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function words(value: number): string {
  if (value < 20) return ONES[value];
  if (value < 100) return [TENS[Math.floor(value / 10)], ONES[value % 10]].filter(Boolean).join(" ");
  for (const [size, name] of [[10_000_000, "Crore"], [100_000, "Lakh"], [1000, "Thousand"], [100, "Hundred"]] as const) {
    if (value >= size) return [words(Math.floor(value / size)), name, words(value % size)].filter(Boolean).join(" ");
  }
  return "";
}
export function inWords(paise: number) {
  const rupees = Math.floor(paise / 100), rest = paise % 100;
  return `Rupees ${words(rupees) || "Zero"}${rest ? ` and ${words(rest)} Paise` : ""} Only`;
}
export function statusOf(invoice: Invoice, today: string) {
  if (invoice.status === "draft") return "Draft";
  if (invoice.status === "cancelled") return "Cancelled";
  if (!invoice.balance) return "Paid";
  if (invoice.dueDate && invoice.dueDate < today) return "Overdue";
  return invoice.payments?.length ? "Part paid" : "Unpaid";
}
