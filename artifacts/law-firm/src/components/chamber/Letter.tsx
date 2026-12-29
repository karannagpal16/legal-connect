import type { CSSProperties, ReactNode } from "react";
import { safeColours, type ChamberIdentity } from "@/lib/chamberIdentity";
import "./letter.css";

export interface LetterText { ref: string; date: string; mode: string; to: string; subject: string; body: string; closing: string }
export const blankLetter: LetterText = { ref: "", date: "", mode: "", to: "", subject: "", body: "", closing: "Yours faithfully," };

export const letterDate = (value: string) => (value ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "");

const credentialsOf = (identity: ChamberIdentity) => [identity.designation, identity.enrolment && `Enrolment No. ${identity.enrolment}`].filter(Boolean);

/** An A4 page on the chamber's letterhead. Everything is sized in em, so the preview and the print match. */
export function LetterPage({ identity, children }: { identity: ChamberIdentity; children: ReactNode }) {
  const { deep, onDeep, onWhite } = safeColours(identity);
  const addresses = identity.addresses.filter(Boolean);
  const named = Boolean(identity.logo && identity.logoHasName);
  const contact = [identity.phone, identity.email, identity.website].filter(Boolean);
  const credentials = credentialsOf(identity);
  return (
    <article className={`lc-letter lc-letter-${identity.style}${named ? " lc-letter-named" : ""}`} style={{ "--deep": deep, "--on-deep": onDeep, "--on-white": onWhite } as CSSProperties}>
      <header>
        {identity.logo ? <span className="lc-letter-logo"><img src={identity.logo} alt={named ? identity.firmName : ""} /></span> : null}
        <div>
          {named ? null : <strong className="lc-letter-firm">{identity.firmName || "Your chamber"}</strong>}
          {identity.tagline && !named ? <span className="lc-letter-tag">{identity.tagline}</span> : null}
          <span className="lc-letter-who">{[identity.advocateName, ...credentials].filter(Boolean).join(" · ")}</span>
        </div>
      </header>
      <table>
        <thead><tr><td /></tr></thead>
        <tbody><tr><td>
          {children}
        </td></tr></tbody>
        <tfoot><tr><td /></tr></tfoot>
      </table>
      <footer>
        {addresses.map((line) => <span key={line}>{line}</span>)}
        {contact.length ? <span>{contact.join("  |  ")}</span> : null}
      </footer>
    </article>
  );
}

export function Signature({ identity, before }: { identity: ChamberIdentity; before: string }) {
  return <p className="lc-letter-sign">{before}{"\n\n\n\n"}<strong>{identity.advocateName}</strong>{credentialsOf(identity).map((line) => `\n${line}`)}</p>;
}

export function Letter({ identity, letter }: { identity: ChamberIdentity; letter: LetterText }) {
  return (
    <LetterPage identity={identity}>
      <div className="lc-letter-line"><span>{letter.ref ? `Ref: ${letter.ref}` : ""}</span><span>{letterDate(letter.date)}</span></div>
      {letter.mode ? <p className="lc-letter-mode">{letter.mode}</p> : null}
      {letter.to ? <p>To,{"\n"}{letter.to}</p> : null}
      {letter.subject ? <p className="lc-letter-subject">Subject: {letter.subject}</p> : null}
      <p className="lc-letter-body">{letter.body}</p>
      {letter.body || letter.to ? <Signature identity={identity} before={letter.closing} /> : null}
    </LetterPage>
  );
}
