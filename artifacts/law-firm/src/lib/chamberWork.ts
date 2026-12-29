import { useQueryClient } from "@tanstack/react-query";

export interface CaseBrief {
  id: string; title: string; caseNumber: string | null; court: string | null; room: string | null; purpose: string | null;
  lastDate: string | null; nextDate: string | null; mine: boolean; outcome: string | null;
}
export interface MyDayData {
  date: string; today: string; hasTeam: boolean; caseCount: number;
  hearings: CaseBrief[]; overdue: CaseBrief[]; coming: CaseBrief[]; undated: CaseBrief[];
  tasks: Array<{ id: string; title: string; caseId: string | null; caseTitle: string | null; due: string | null }>;
}
export interface CasePageData {
  role: "owner" | "counsel"; today: string; closed: boolean; brief: CaseBrief; case: Record<string, unknown>;
  hearings: Array<{ date: string; outcome: string; nextDate: string | null; nextPurpose: string | null; note: string | null; directions: string | null }>;
  notes: Array<{ id: string; type: string; message: string; at: string }>;
  papers: Array<{ id: string; name: string; kind: string; type: string; size: number; at: string }>;
  tasks: Array<{ id: string; title: string; done: boolean; who: string | null; due: string | null }>;
}

export const OUTCOMES: Record<string, string> = {
  adjourned: "Adjourned", heard: "Heard", part_heard: "Part heard", order_reserved: "Order reserved",
  notice_issued: "Notice issued", not_reached: "Not reached", disposed: "Disposed", other: "Other",
};
export const PURPOSES: Record<string, string> = {
  arguments: "Arguments", final_arguments: "Final arguments", evidence: "Evidence", cross_examination: "Cross-examination", examination_in_chief: "Examination in chief",
  reply: "Reply", rejoinder: "Rejoinder", compliance: "Compliance", filing: "Filing", orders: "Orders", miscellaneous: "Miscellaneous", other: "Other",
};
export const PAPER_KINDS = ["Order", "Pleading", "Evidence", "Vakalatnama", "Notice", "Other"];

const format = (options: Intl.DateTimeFormatOptions) => (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { ...options, timeZone: "UTC" });
export const shortDate = format({ day: "numeric", month: "short", year: "numeric" });
export const longDate = format({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
export const shiftDate = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
export const place = (item: CaseBrief) => [item.caseNumber, item.court, item.room && `Room ${item.room}`, item.purpose && PURPOSES[item.purpose]].filter(Boolean).join(" · ");

/** Refreshes every screen that shows dates, papers or to-dos. */
export function useRefreshChamber() {
  const client = useQueryClient();
  return () => Promise.all([["my-day"], ["case-page"], ["/api/cases"]].map((queryKey) => client.invalidateQueries({ queryKey })));
}

export const ui = {
  field: "mt-1 block w-full rounded-lg border border-border bg-background p-3 font-normal text-foreground",
  main: "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-primary px-5 font-bold text-primary-foreground disabled:opacity-60",
  quiet: "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border px-4 font-bold text-foreground disabled:opacity-60",
  card: "space-y-4 rounded-2xl border border-border bg-card p-5",
};
