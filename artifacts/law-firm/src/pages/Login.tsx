import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import {
  ArrowRight,
  BookOpen,
  Eye,
  EyeOff,
  Gavel,
  LayoutDashboard,
  Loader2,
  Scale,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import {
  normaliseRole,
  requestResetCode,
  resetPassword,
  roleHome,
  useAuth,
  type AppRole,
} from "@/lib/auth";
import { safeColours } from "@/lib/chamberIdentity";
import { PROXY_ONLY } from "@/lib/launch";
import { rememberedFirm, rememberFirm } from "@/lib/ownApp";
import { CourtChips, PICK, deskRequest, packFile, useDeskConfig } from "@/pages/proxy/shared";

const roles: Array<{
  role: AppRole;
  label: string;
  detail: string;
  icon: typeof Scale;
}> = [
  { role: "client", label: "Client", detail: "Cases and legal help", icon: UserRound },
  { role: "advocate", label: "Advocate", detail: "Practice workspace", icon: Gavel },
  { role: "intern", label: "Intern", detail: "Quests and learning", icon: BookOpen },
  { role: "admin", label: "Admin", detail: "Platform control", icon: LayoutDashboard },
];

const BAR_COUNCILS = [
  "Delhi", "Andhra Pradesh", "Assam, Nagaland, Mizoram, Arunachal Pradesh & Sikkim", "Bihar", "Chhattisgarh", "Gujarat", "Himachal Pradesh", "Jammu & Kashmir and Ladakh", "Jharkhand", "Karnataka", "Kerala",
  "Madhya Pradesh", "Maharashtra & Goa", "Manipur", "Meghalaya", "Odisha", "Punjab & Haryana", "Rajasthan", "Tamil Nadu & Puducherry", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
].map((state) => `Bar Council of ${state}`);

const OWNER_EMAIL = "karannagpal16@gmail.com";
const OWNER_DESK_KEY = "lc_owner_desk";

function readOwnerDeskUnlocked(params: URLSearchParams) {
  if (typeof window === "undefined") return false;
  if (params.get("owner") === "1" || params.get("ops") === "1") {
    try {
      window.sessionStorage.setItem(OWNER_DESK_KEY, "1");
    } catch {
      /* ignore */
    }
    return true;
  }
  try {
    return window.sessionStorage.getItem(OWNER_DESK_KEY) === "1";
  } catch {
    return false;
  }
}

export function Login() {
  const [, setLocation] = useLocation();
  const { session, login, register } = useAuth();
  const params = useMemo(
    () => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search),
    [],
  );
  const defaultRole: AppRole = PROXY_ONLY ? "advocate" : "client";
  const requestedRole = params.get("role") ? normaliseRole(params.get("role")) : defaultRole;
  const config = useDeskConfig();
  const [firm, setFirm] = useState(() => (typeof window === "undefined" || params.get("owner") ? null : rememberedFirm()));
  const [ownerDesk, setOwnerDesk] = useState(false);
  const [mode, setMode] = useState<"login" | "register" | "reset">(
    params.get("mode") === "register" ? "register" : "login",
  );
  const [role, setRole] = useState<AppRole>(requestedRole);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [address, setAddress] = useState("");
  const [aadhaarNumber, setAadhaarNumber] = useState("");
  const [enrollmentNo, setEnrollmentNo] = useState("");
  const [stateBarCouncil, setStateBarCouncil] = useState(BAR_COUNCILS[0]);
  const [courts, setCourts] = useState<number[]>([]);
  const [idCard, setIdCard] = useState<File | null>(null);
  const [otherRoles, setOtherRoles] = useState(!PROXY_ONLY || requestedRole === "client" || requestedRole === "intern");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [notice, setNotice] = useState("");
  const [practiceAreas, setPracticeAreas] = useState("");
  const [yearsPractice, setYearsPractice] = useState("");
  const [officeAddress, setOfficeAddress] = useState("");
  const [collegeId, setCollegeId] = useState("");
  const [lawSchool, setLawSchool] = useState("");
  const [studyYear, setStudyYear] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const unlocked = readOwnerDeskUnlocked(params);
    setOwnerDesk(unlocked);
    if (unlocked) {
      setEmail(OWNER_EMAIL);
      setOtherRoles(true);
    } else if (requestedRole === "admin") {
      setRole(defaultRole);
    }
  }, [defaultRole, params, requestedRole]);

  const selectMode = (next: "login" | "register" | "reset") => {
    setMode(next);
    if (next === "register" && (PROXY_ONLY || role === "admin")) setRole(defaultRole);
    setError("");
    setNotice("");
    setCodeSent(false);
    setCode("");
    setPassword("");
  };

  const enterSession = (next: Awaited<ReturnType<typeof login>>) => {
    window.location.assign(roleHome(next.user.role));
  };

  const handleOwnerPortal = async (portalRole: AppRole) => {
    setError("");
    if (!password.trim()) {
      setError("Enter your owner password, then choose a portal.");
      return;
    }
    setBusy(portalRole);
    setRole(portalRole);
    try {
      enterSession(await login({
        email: OWNER_EMAIL,
        password,
        role: portalRole,
      }));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Owner portal login is unavailable.");
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (mode === "register" && !consent) {
      setError("Please accept the privacy notice to create your account.");
      return;
    }
    if (mode === "register" && role === "advocate" && !courts.length) {
      setError("Choose at least one court where you practise.");
      return;
    }
    setBusy("form");
    try {
      if (mode === "reset") {
        if (!codeSent) {
          const sent = await requestResetCode(email);
          setCodeSent(true);
          setNotice(sent.devCode ? `Test mode: your code is ${sent.devCode}.` : "If this email has an account, a 6-digit code is on its way. Check spam too.");
        } else {
          await resetPassword({ email, code, password });
          selectMode("login");
          setNotice("Password changed. Sign in with the new one.");
        }
      } else if (mode === "login") {
        enterSession(await login({ email, password, role }));
      } else {
        const chosen = config.data?.courts.filter((court) => courts.includes(court.id)) || [];
        const card = idCard ? await packFile(idCard) : null;
        const next = await register({
          name,
          email,
          password,
          role: role as Exclude<AppRole, "admin">,
          phone,
          address,
          aadhaarNumber,
          enrollmentNo,
          stateBarCouncil,
          practiceCourts: chosen.map((court) => court.name).join(", "),
          practiceAreas,
          yearsPractice,
          officeAddress,
          collegeId,
          lawSchool,
          studyYear,
        });
        if (role === "advocate") {
          // The account exists now. If either step fails, Proxy Hub asks for these details again.
          await deskRequest(next.token, "/profile", { phone, enrol: enrollmentNo, courts, sms_on: true, whatsapp_on: true }).catch(() => undefined);
          if (card) await deskRequest(next.token, "/id-card", { file: card }).catch(() => undefined);
        }
        enterSession(next);
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to sign in.");
    } finally {
      setBusy(null);
    }
  };

  if (session) {
    return (
      <div className="lc-auth-loading">
        <ShieldCheck className="h-8 w-8 text-primary" />
        <h1>You are already signed in</h1>
        <button className="lc-button lc-button-primary" onClick={() => setLocation(roleHome(session.user.role))}>
          Open dashboard <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="lc-login-page">
      {firm && mode === "login" ? (
        <section className="grid min-h-[16rem] place-items-center bg-white p-8 text-center" style={{ borderTop: `8px solid ${safeColours(firm).deep}` }} aria-label={firm.firmName}>
          <div className="space-y-4">
            {firm.logo ? <img src={firm.logo} alt={firm.logoHasName ? firm.firmName : ""} className="mx-auto max-h-48 w-full max-w-md object-contain" /> : null}
            {firm.logo && firm.logoHasName ? null : <p className="break-words font-serif text-4xl font-bold" style={{ color: safeColours(firm).deep }}>{firm.firmName}</p>}
            <button type="button" className="min-h-[44px] text-sm underline underline-offset-4" style={{ color: "#555" }} onClick={() => { rememberFirm(null); setFirm(null); }}>Not your chamber?</button>
          </div>
        </section>
      ) : <section className="lc-login-visual" aria-label="Legal Connect">
        <div className="lc-login-visual-content">
          <Link href="/" className="lc-login-brand">
            <span className="lc-brand-symbol"><Scale /></span>
            <span><strong>Legal Connect</strong><small>{PROXY_ONLY ? "Mera Chamber and Proxy Hub" : "India's Legal OS"}</small></span>
          </Link>
          <div className="lc-login-promise">
            <span className="lc-kicker">{PROXY_ONLY ? "FOR ADVOCATES" : "ONE ACCOUNT. ONE WORKSPACE."}</span>
            <h1>{PROXY_ONLY ? "Your own chamber, on your phone." : "Legal work without the confusion."}</h1>
            <p>{PROXY_ONLY ? "Dates, papers, clients, letters and invoices in your firm's name. And a proxy when you are in two courts at once." : "Sign in once and reach the dashboard built for your role."}</p>
          </div>
          <div className="lc-login-trust">
            <span><ShieldCheck /> Role-protected access</span>
            <span><Scale /> Clear activity trail</span>
          </div>
        </div>
      </section>}

      <main className="lc-login-main">
        <div className="lc-login-card">
          <Link href="/" className="lc-login-back">← Back to home</Link>
          <div className="lc-auth-tabs" role="tablist" aria-label="Account mode">
            <button className={mode === "login" ? "active" : ""} onClick={() => selectMode("login")}>Sign in</button>
            <button className={mode === "register" ? "active" : ""} onClick={() => selectMode("register")}>Create account</button>
          </div>

          <div className="lc-login-heading">
            <span className="lc-kicker">SECURE ACCESS</span>
            <h2>{mode === "reset" ? "Set a new password" : mode === "login" ? "Welcome back" : PROXY_ONLY ? "Join as an advocate" : "Create your workspace"}</h2>
            <p>
              {mode === "reset"
                ? "We email you a code, then you choose a new password."
                : mode === "login"
                  ? otherRoles ? "Pick a portal role, then sign in with your Legal Connect credentials." : "Sign in to your chamber and Proxy Hub."
                  : PROXY_ONLY ? "For enrolled advocates. Your chamber opens at once. LC checks your enrolment before you book or accept proxy work." : "Complete the identity fields for your role. Legal Connect reviews professional credentials."}
            </p>
          </div>

          {otherRoles && mode === "login" || !PROXY_ONLY && mode === "register" ? <div className="lc-role-picker" aria-label="Select a role">
            {roles.filter((item) => item.role !== "admin" || ownerDesk).map((item) => (
              <button
                key={item.role}
                type="button"
                className={role === item.role ? "active" : ""}
                onClick={() => setRole(item.role)}
              >
                <item.icon />
                <span><strong>{item.label}</strong><small>{item.detail}</small></span>
              </button>
            ))}
          </div> : null}
          {notice ? <div className="lc-form-success" role="status">{notice}</div> : null}

          <form className="lc-login-form" onSubmit={handleSubmit}>
            {mode === "register" && (
              <div className="lc-form-grid">
                <label>
                  <span>Full legal name</span>
                  <input value={name} onChange={(event) => setName(event.target.value)} placeholder="As shown on your identity record" autoComplete="name" required />
                </label>
                <label>
                  <span>Mobile number</span>
                  <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="10-digit number" type="tel" inputMode="tel" autoComplete="tel" required={role === "advocate"} />
                </label>
              </div>
            )}
            <label>
              <span>Email address</span>
              <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" type="email" autoComplete="email" required />
            </label>
            {mode === "reset" && codeSent ? (
              <label>
                <span>6-digit code from the email</span>
                <input value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" minLength={6} required />
              </label>
            ) : null}
            {mode === "reset" && !codeSent ? null : <label>
              <span>{mode === "reset" ? "New password" : "Password"}</span>
              <div className="lc-password-field">
                <input
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Minimum 8 characters"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  minLength={8}
                  required
                />
                <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>
                  {showPassword ? <EyeOff /> : <Eye />}
                </button>
              </div>
            </label>}
            {mode === "register" && role === "client" && (
              <fieldset className="lc-role-fields">
                <legend>Client identity</legend>
                <div className="lc-form-grid">
                  <label>
                    <span>Aadhaar number</span>
                    <input
                      value={aadhaarNumber}
                      onChange={(event) => setAadhaarNumber(event.target.value.replace(/\D/g, "").slice(0, 12))}
                      placeholder="12-digit number"
                      inputMode="numeric"
                      autoComplete="off"
                      required
                    />
                  </label>
                  <label>
                    <span>Residential address</span>
                    <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="City, State" autoComplete="street-address" required />
                  </label>
                </div>
                <p><ShieldCheck /> The raw Aadhaar number is never retained. We store a one-way verification hash and masked last four digits.</p>
              </fieldset>
            )}
            {mode === "register" && role === "advocate" && (
              <fieldset className="lc-role-fields">
                <legend>Professional credentials</legend>
                <div className="lc-form-grid">
                  <label>
                    <span>Bar enrollment number</span>
                    <input value={enrollmentNo} onChange={(event) => setEnrollmentNo(event.target.value)} placeholder="D/1234/2020" required />
                  </label>
                  <label>
                    <span>State Bar Council</span>
                    <select value={stateBarCouncil} onChange={(event) => setStateBarCouncil(event.target.value)} required>{BAR_COUNCILS.map((council) => <option key={council}>{council}</option>)}</select>
                  </label>
                  <label>
                    <span>Years in practice</span>
                    <input value={yearsPractice} onChange={(event) => setYearsPractice(event.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="6" inputMode="numeric" />
                  </label>
                  {PROXY_ONLY ? null : <><label>
                    <span>Practice areas</span>
                    <input value={practiceAreas} onChange={(event) => setPracticeAreas(event.target.value)} placeholder="Criminal, civil, consumer" />
                  </label>
                  <label>
                    <span>Office address</span>
                    <input value={officeAddress} onChange={(event) => setOfficeAddress(event.target.value)} placeholder="Chamber / office address" />
                  </label></>}
                  <label>
                    <span>Bar Council ID card (photo or PDF)</span>
                    <input type="file" accept={PICK} onChange={(event) => setIdCard(event.target.files?.[0] || null)} />
                  </label>
                </div>
                <div className="ph-stack">
                  <span className="ph-label">Courts where you practise</span>
                  {config.data ? <CourtChips courts={config.data.courts} selected={courts} onChange={setCourts} /> : <small>Loading courts...</small>}
                </div>
                <p><ShieldCheck /> The other advocate on a booking sees only your name and enrolment details. Your phone, email and ID card stay with Legal Connect.</p>
              </fieldset>
            )}
            {mode === "register" && role === "intern" && (
              <fieldset className="lc-role-fields">
                <legend>Academic credentials</legend>
                <div className="lc-form-grid">
                  <label>
                    <span>College ID number</span>
                    <input value={collegeId} onChange={(event) => setCollegeId(event.target.value)} placeholder="University ID" required />
                  </label>
                  <label>
                    <span>Law school</span>
                    <input value={lawSchool} onChange={(event) => setLawSchool(event.target.value)} placeholder="College / university name" required />
                  </label>
                  <label>
                    <span>Current year</span>
                    <select value={studyYear} onChange={(event) => setStudyYear(event.target.value)} required>
                      <option value="">Select year</option>
                      <option value="1">Year 1</option>
                      <option value="2">Year 2</option>
                      <option value="3">Year 3</option>
                      <option value="4">Year 4</option>
                      <option value="5">Year 5</option>
                    </select>
                  </label>
                </div>
                <p><ShieldCheck /> Academic identity is placed in the admin verification queue before chamber work is assigned.</p>
              </fieldset>
            )}
            {mode === "login" && role === "admin" && (
              <div className="lc-admin-access-note"><ShieldCheck /> Admin credentials are issued directly by Legal Connect. Public admin registration is disabled.</div>
            )}
            {mode === "register" && (
              <label className="lc-consent-field">
                <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                <span>
                  I agree to the{" "}
                  <Link href="/privacy">privacy notice</Link>
                  {" "}and{" "}
                  <Link href="/terms">terms of use</Link>
                  {" "}for secure processing of my account information{role === "advocate" ? ", and to booking alerts by SMS and WhatsApp. I can turn alerts off in Account" : ""}.
                </span>
              </label>
            )}
            {error && <div className="lc-form-error" role="alert">{error}</div>}
            <button className="lc-button lc-button-primary lc-button-full" disabled={Boolean(busy)}>
              {busy === "form" ? <Loader2 className="lc-spin" /> : null}
              {mode === "reset" ? (codeSent ? "Change password" : "Email me a code") : mode === "login" ? "Sign in" : "Create account"}
              {busy !== "form" ? <ArrowRight /> : null}
            </button>
          </form>

          <div className="lc-login-more">
            {mode === "reset" ? <button type="button" onClick={() => selectMode("login")}>Back to sign in</button> : null}
            {mode === "login" ? <button type="button" onClick={() => selectMode("reset")}>Forgot password?</button> : null}
            {mode === "login" && !otherRoles ? <button type="button" onClick={() => { setOtherRoles(true); setRole("client"); }}>Client or intern sign in</button> : null}
          </div>

          {ownerDesk && mode === "login" ? (
            <>
              <div className="lc-demo-divider"><span>owner desk · private</span></div>
              <div className="lc-demo-grid">
                {roles.map((item) => (
                  <button key={item.role} onClick={() => handleOwnerPortal(item.role)} disabled={Boolean(busy)}>
                    {busy === item.role ? <Loader2 className="lc-spin" /> : <item.icon />}
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
              <p className="lc-demo-note">
                Owner desk only. Enter your password above, then open any portal. Paid features stay free on this account.
              </p>
            </>
          ) : null}

          <p className="lc-demo-note">
            <Link href="/privacy">Privacy</Link>
            {" · "}
            <Link href="/terms">Terms</Link>
            {" · "}
            <Link href="/refund">Refunds</Link>
          </p>
        </div>
      </main>
    </div>
  );
}
