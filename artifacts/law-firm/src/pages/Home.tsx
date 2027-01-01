import { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ArrowRight,
  BriefcaseBusiness,
  Headphones,
  LockKeyhole,
  Scale,
  ShieldCheck,
  Smartphone,
  UserRound,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { roleHome, useAuth } from "@/lib/auth";
import { legalQuotes } from "@/lib/workspace";
import { PROXY_ONLY } from "@/lib/launch";
import { rs, useDeskConfig } from "@/pages/proxy/shared";

const proxyPoints = [
  { title: "Verified advocates", text: "LC checks each enrolment", icon: ShieldCheck },
  { title: "Fixed price", text: "Shown before you pay", icon: Scale },
  { title: "Alerts on your phone", text: "From assignment to next date", icon: Smartphone },
  { title: "LC in between", text: "Every message is checked", icon: Headphones },
];

/** The ways in, shown while only Mera Chamber and Proxy Hub are open to the public. */
function ProxyCards({ signedIn }: { signedIn: boolean }) {
  const config = useDeskConfig();
  const from = config.data ? Math.min(...Object.values(config.data.prices).map((price) => price.total)) : null;
  return (
    <>
      <article className="lc-dharma-portal-card lc-dharma-portal-wide" id="chamber">
        <span className="lc-dharma-portal-icon"><LockKeyhole aria-hidden="true" /></span>
        <div className="lc-dharma-portal-copy">
          <span>Mera Chamber</span>
          <h2>Your own chamber, in your firm's name.</h2>
          <p>Court dates, case papers, client logins, letterhead and invoices in one place. Add your visiting card and the app takes your colours. Legal Connect staff cannot open your cases unless you allow it.</p>
        </div>
        <Link className="lc-dharma-card-action lc-dharma-card-action-gold" href={signedIn ? "/app" : "/login?mode=register"}>Open my chamber <ArrowRight aria-hidden="true" /></Link>
      </article>
      <article className="lc-dharma-portal-card" id="book">
        <span className="lc-dharma-portal-icon"><Scale aria-hidden="true" /></span>
        <div className="lc-dharma-portal-copy">
          <span>Need a proxy</span>
          <h2>In two courts at once? Book a proxy.</h2>
          <p>Choose the court, date and work, then pay{from ? ` from ${rs(from)}` : ""}. A verified advocate appears for you, and the next date and order come back to you.</p>
        </div>
        <Link className="lc-dharma-card-action lc-dharma-card-action-gold" href={signedIn ? "/advocate/proxy" : "/login"}>Book a proxy <ArrowRight aria-hidden="true" /></Link>
      </article>
      <article className="lc-dharma-portal-card" id="work">
        <span className="lc-dharma-portal-icon"><BriefcaseBusiness aria-hidden="true" /></span>
        <div className="lc-dharma-portal-copy">
          <span>Take proxy work</span>
          <h2>Already in court? Appear for a fee.</h2>
          <p>LC assigns matters at the courts where you practise. You see the fee before you accept, and LC pays you after the work is confirmed.</p>
        </div>
        <Link className="lc-dharma-card-action lc-dharma-card-action-light" href={signedIn ? "/advocate/proxy/work" : "/login?mode=register"}>Join as an advocate <ArrowRight aria-hidden="true" /></Link>
      </article>
    </>
  );
}

const trustPoints = [
  {
    title: "Secure by design",
    text: "Protected legal records",
    icon: ShieldCheck,
  },
  {
    title: "Dharma-centric",
    text: "Clarity, fairness, integrity",
    icon: Scale,
  },
  {
    title: "Access anywhere",
    text: "One workspace on every device",
    icon: Smartphone,
  },
  {
    title: "Priority support",
    text: "Help when your matter needs it",
    icon: Headphones,
  },
];

export function Home() {
  const { session } = useAuth();
  const workspace = session ? roleHome(session.user.role) : "/login";
  const [quoteIndex, setQuoteIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(
      () => setQuoteIndex((current) => (current + 1) % legalQuotes.length),
      6000,
    );
    return () => window.clearInterval(timer);
  }, []);

  const quote = legalQuotes[quoteIndex];

  return (
    <div className="lc-dharma-home">
      <header className="lc-dharma-header">
        <Link href="/" className="lc-dharma-brand" aria-label="Legal Connect home">
          <span className="lc-dharma-brand-mark" aria-hidden="true">
            <span />
          </span>
          <span className="lc-dharma-brand-copy">
            <strong>Legal Connect</strong>
            <small>Serve Dharma. Deliver Justice.</small>
          </span>
        </Link>

        <nav aria-label="Public navigation">
          {PROXY_ONLY ? (
            <><a href="#chamber">Mera Chamber</a><a href="#book">Book a proxy</a><a href="#work">Take proxy work</a><a href="#how">How it works</a></>
          ) : (
            <><a href="#people">For People</a><a href="#professionals">For Legal Professionals</a><a href="#security">Security</a><Link href="/transparency">Transparency</Link></>
          )}
        </nav>

        <Link className="lc-dharma-login" href={workspace}>
          {session ? "Dashboard" : "Login"}
          <ArrowRight aria-hidden="true" />
        </Link>
      </header>

      <main>
        <section className="lc-dharma-stage" aria-labelledby="legal-connect-title">
          <div className="lc-dharma-backdrop" aria-hidden="true" />
          <div className="lc-dharma-shade" aria-hidden="true" />
          <div className="lc-dharma-orbit" aria-hidden="true"><span /></div>

          <div className="lc-dharma-stage-inner">
            <div className="lc-dharma-hero">
              <div className="lc-dharma-product-name">
                <span>{PROXY_ONLY ? "Mera Chamber and Proxy Hub, for advocates" : "India's legal operating system"}</span>
                <h1 id="legal-connect-title">Legal Connect</h1>
              </div>

              <p className="lc-dharma-motto" aria-label="Serve Dharma. Deliver Justice.">
                <span>Serve Dharma.</span>
                <i aria-hidden="true" />
                <span>Deliver Justice.</span>
              </p>
            </div>

            <blockquote className="lc-dharma-quote" aria-live="polite">
              <span aria-hidden="true">“</span>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={quoteIndex}
                  initial={{ opacity: 0, y: 7 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -7 }}
                  transition={{ duration: 0.35 }}
                >
                  <p lang={quote.category === "Dharma" ? "sa" : "en"}>{quote.original}</p>
                  <cite>{quote.translation} <em>{quote.source}</em></cite>
                </motion.div>
              </AnimatePresence>
              <div className="lc-quote-progress" aria-label={`Quote ${quoteIndex + 1} of ${legalQuotes.length}`}>
                {legalQuotes.map((item, index) => (
                  <button
                    key={`${item.source}-${index}`}
                    type="button"
                    className={index === quoteIndex ? "active" : ""}
                    onClick={() => setQuoteIndex(index)}
                    aria-label={`Show quote ${index + 1}`}
                  />
                ))}
              </div>
            </blockquote>

            <div className="lc-dharma-portals" aria-label="Choose your Legal Connect workspace">
              {PROXY_ONLY ? <ProxyCards signedIn={Boolean(session)} /> : <>
              <article className="lc-dharma-portal-card" id="people">
                <span className="lc-dharma-portal-icon"><UserRound aria-hidden="true" /></span>
                <div className="lc-dharma-portal-copy">
                  <span>For people</span>
                  <h2>Your legal journey, simplified.</h2>
                  <p>Track matters, receive updates, communicate with the advocate handling your matter, and keep every legal step organised.</p>
                </div>
                <Link className="lc-dharma-card-action lc-dharma-card-action-light" href="/login?role=client">
                  Continue as client <ArrowRight aria-hidden="true" />
                </Link>
              </article>

              <article className="lc-dharma-portal-card" id="professionals">
                <span className="lc-dharma-portal-icon"><BriefcaseBusiness aria-hidden="true" /></span>
                <div className="lc-dharma-portal-copy">
                  <span>For legal professionals</span>
                  <h2>Power your practice. Elevate justice.</h2>
                  <p>Manage cases, teams, bookings, court missions, documents, and clients from one focused workspace.</p>
                </div>
                <Link className="lc-dharma-card-action lc-dharma-card-action-gold" href="/login?role=advocate">
                  Professional login <ArrowRight aria-hidden="true" />
                </Link>
                <div className="lc-dharma-portal-links">
                  <Link href="/login?role=intern">Intern portal</Link>
                </div>
              </article>
              </>}
            </div>

            {PROXY_ONLY ? <section className="lc-guest-next-step" id="how" aria-label="How Proxy Hub works">
              <div>
                <span>How Proxy Hub works</span>
                <strong>Book, pay, get the next date.</strong>
                <p>You pay a fixed price. LC assigns a verified advocate and carries every question and answer between you. After the hearing, LC checks the report and the order, then sends them to you.</p>
              </div>
            </section> : <section className="lc-guest-next-step" aria-label="How to start with Legal Connect">
              <div>
                <span>Your next step</span>
                <strong>Legal paperwork without legalese.</strong>
                <p>Submit an intake in under a minute. Legal Connect reviews it, runs the conflict check, arranges independent counsel, and explains court words in plain English.</p>
              </div>
              <div className="lc-guest-next-actions">
                <Link className="lc-button lc-button-primary" href="/login?role=client">Start an intake</Link>
                <Link className="lc-button" href="/login?role=client">See how pricing works</Link>
              </div>
            </section>}

            <div className="lc-dharma-trust" id="security">
              {(PROXY_ONLY ? proxyPoints : trustPoints).map((item) => (
                <div key={item.title}>
                  <item.icon aria-hidden="true" />
                  <span><strong>{item.title}</strong><small>{item.text}</small></span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="lc-dharma-footer">
        <span><LockKeyhole aria-hidden="true" /> Role-protected access</span>
        <p>
          © {new Date().getFullYear()} Legal Connect · UDYAM-DL-11-0164811
          {" · "}
          <Link href="/privacy">Privacy</Link>
          {" · "}
          <Link href="/terms">Terms</Link>
          {" · "}
          <Link href="/refund">Refunds</Link>
          {" · "}
          <Link href="/disclaimer">Disclaimer</Link>
          {" · "}
          <Link href="/contact">Contact</Link>
        </p>
        <Link href="/login?mode=register">Create an account <ArrowRight aria-hidden="true" /></Link>
      </footer>
    </div>
  );
}
