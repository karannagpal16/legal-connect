import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "wouter";
import { blankLetter, Letter, type LetterText } from "@/components/chamber/Letter";
import { useChamberIdentity } from "@/lib/chamberIdentity";

const field = "mt-1 block w-full rounded-lg border border-border bg-background p-3 font-normal text-foreground";
const button = "inline-flex min-h-[48px] items-center rounded-lg bg-primary px-6 font-bold text-primary-foreground";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Writes one letter on the chamber's letterhead and prints it. Nothing typed here is sent or stored. */
export function Letterhead() {
  const { identity, isLoading, error } = useChamberIdentity();
  const [letter, setLetter] = useState<LetterText>({ ...blankLetter, date: today() });

  useEffect(() => {
    // Zero margins keep the browser from printing the site address on the letter.
    const page = document.createElement("style");
    page.textContent = "@page { size: A4; margin: 0; }";
    document.head.append(page);
    document.documentElement.dataset.letter = "on";
    return () => { page.remove(); delete document.documentElement.dataset.letter; };
  }, []);

  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;
  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (!identity) return (
    <div className="space-y-4 rounded-2xl border border-border bg-card p-8 text-center">
      <h1 className="font-serif text-2xl font-bold">Set up your letterhead first</h1>
      <p className="text-muted-foreground">Add your card and details once. Every letter then uses them.</p>
      <Link href="/advocate/look" className={button}>Set up chamber look</Link>
    </div>
  );

  const input = (key: keyof LetterText, label: string, extra: { type?: string; placeholder?: string } = {}) => (
    <label className="block text-sm font-semibold">{label}<input className={field} value={letter[key]} onChange={(event) => setLetter({ ...letter, [key]: event.target.value })} {...extra} /></label>
  );
  const area = (key: keyof LetterText, label: string, rows: number) => (
    <label className="block text-sm font-semibold">{label}<textarea className={field} rows={rows} value={letter[key]} onChange={(event) => setLetter({ ...letter, [key]: event.target.value })} /></label>
  );
  // Browsers name the PDF after the page title.
  const print = () => {
    const title = document.title;
    document.title = letter.subject || "Letter";
    window.addEventListener("afterprint", () => { document.title = title; }, { once: true });
    window.print();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-bold text-foreground">Letterhead</h1>
        <p className="mt-1 text-muted-foreground">Letters are not saved in the app. Print or save the PDF before you leave this page.</p>
      </div>
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            {input("ref", "Reference number (optional)")}
            {input("date", "Date", { type: "date" })}
          </div>
          {input("mode", "Sent by (optional)", { placeholder: "By Speed Post and email" })}
          {area("to", "To", 3)}
          {input("subject", "Subject")}
          {area("body", "Letter", 12)}
          {input("closing", "Closing")}
          <div className="flex flex-wrap gap-3">
            <button type="button" className={button} onClick={print}>Print or save as PDF</button>
            <Link href="/advocate/look" className="inline-flex min-h-[48px] items-center rounded-lg border border-border px-5 font-bold">Change letterhead</Link>
          </div>
        </div>
        <div className="xl:sticky xl:top-24"><div className="lc-letter-frame"><Letter identity={identity} letter={letter} /></div></div>
      </div>
      {createPortal(<div className="lc-print-only"><Letter identity={identity} letter={letter} /></div>, document.body)}
    </div>
  );
}
