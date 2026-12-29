import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { LogoPicker } from "@/components/chamber/LogoPicker";
import { blankLetter, Letter } from "@/components/chamber/Letter";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { findColours, readCard, suggestPair } from "@/lib/cardReader";
import { blankIdentity, identityUrl, useChamberIdentity, type ChamberIdentity, type LetterStyle } from "@/lib/chamberIdentity";
import { workspaceRequest } from "@/lib/workspace";

const field = "mt-1 block w-full rounded-lg border border-border bg-background p-3 font-normal text-foreground";
const quiet = "min-h-[44px] rounded-lg border border-border px-5 font-bold text-foreground";
const styles: Array<[LetterStyle, string]> = [["centre", "Centred"], ["side", "Logo on the left"], ["band", "Colour band"]];
// Rule 36 of the Bar Council rules: stationery should not advertise a speciality or a past post.
const RULE_36 = /speciali[sz]|expert|leading|best\b|(former|ex|retd?|retired)[\s.-]*(judge|justice|advocate general|president|member)|bar council (president|member)|(president|member)[\s,]*(of )?(the )?bar/i;

function Step({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="space-y-4 rounded-2xl border border-border bg-card p-5"><div><h2 className="text-lg font-bold text-foreground">{title}</h2>{note ? <p className="text-sm text-muted-foreground">{note}</p> : null}</div>{children}</section>;
}

/** Where an advocate turns their visiting card into the look of their app and letterhead. */
export function ChamberLook() {
  const { session } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data, error, isLoading, identity, queryKey } = useChamberIdentity();
  const [form, setForm] = useState<ChamberIdentity | null>(null);
  const [sides, setSides] = useState<HTMLCanvasElement[]>([]);
  const [colours, setColours] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (data && !form) {
      const start = data.identity || { ...blankIdentity, ...data.suggested };
      setForm({ ...start, addresses: start.addresses.length ? start.addresses : [""] });
    }
  }, [data, form]);

  const save = useMutation({
    mutationFn: () => workspaceRequest<{ identity: ChamberIdentity }>(identityUrl, session?.token, { method: "PUT", body: JSON.stringify(form) }),
    onSuccess: (answer) => { queryClient.setQueryData(queryKey, answer); toast({ title: "Saved", description: "Your app and letterhead now use this look." }); },
  });
  const remove = useMutation({
    mutationFn: () => workspaceRequest(identityUrl, session?.token, { method: "DELETE" }),
    onSuccess: async () => { setSides([]); setColours([]); setForm(null); await queryClient.resetQueries({ queryKey }); toast({ title: "Removed" }); },
  });

  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;
  const heading = (
    <div>
      <h1 className="font-serif text-3xl font-bold text-foreground">Chamber look</h1>
      <p className="mt-1 text-muted-foreground">Your card sets the colours of this app and your letterhead.</p>
    </div>
  );
  if (isLoading || !form) return <div className="space-y-6">{heading}<p className="text-muted-foreground">Loading…</p></div>;

  const set = (change: Partial<ChamberIdentity>) => setForm((current) => (current ? { ...current, ...change } : current));
  const text = (key: "firmName" | "advocateName" | "designation" | "tagline" | "enrolment" | "email" | "phone" | "website", label: string, max: number, extra: { required?: boolean; placeholder?: string; type?: string } = {}) => (
    <label className="block text-sm font-semibold">{label}<input className={field} value={form[key]} maxLength={max} onChange={(event) => set({ [key]: event.target.value })} {...extra} /></label>
  );
  const chooseCard = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setReading(true);
    setProblem("");
    try {
      const read = await readCard(file);
      const found = findColours(read);
      const pair = suggestPair(found);
      setSides(read);
      setColours(found);
      if (pair) set(pair);
      else setProblem("No clear colours were found on this card. You can choose them below.");
    } catch (failure) {
      setProblem((failure as Error).message);
    } finally {
      setReading(false);
    }
  };
  const warning = [form.firmName, form.tagline, form.designation].some((line) => RULE_36.test(line));

  return (
    <div className="space-y-6">
      {heading}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <form className="space-y-6" onSubmit={(event: FormEvent) => { event.preventDefault(); save.mutate(); }}>
          <Step title="1. Visiting card" note="A photo or PDF, one side or both. It is read on this device and is not uploaded.">
            <label className={`${quiet} inline-flex cursor-pointer items-center focus-within:ring-2 focus-within:ring-ring`}>
              {reading ? "Reading…" : sides.length ? "Choose another card" : "Choose card"}
              <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={reading} onChange={chooseCard} />
            </label>
            {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
          </Step>

          <Step title="2. Colours" note={colours.length ? "Found on your card. Tap one to use it." : undefined}>
            {([["primary", "Main colour"], ["accent", "Second colour"]] as const).map(([key, label]) => (
              <div key={key} className="flex flex-wrap items-center gap-3">
                <label className="flex w-44 items-center gap-3 text-sm font-semibold"><input type="color" className="h-11 w-14 cursor-pointer rounded border border-border bg-transparent" value={form[key]} onChange={(event) => set({ [key]: event.target.value })} />{label}</label>
                {colours.map((hex) => <button key={hex} type="button" aria-label={`Use ${hex} as the ${label.toLowerCase()}`} aria-pressed={form[key] === hex} onClick={() => set({ [key]: hex })} className="h-11 w-11 rounded-full border-2 border-white outline outline-1 outline-border aria-pressed:outline-4 aria-pressed:outline-ring" style={{ background: hex }} />)}
              </div>
            ))}
          </Step>

          <Step title="3. Logo" note={sides.length ? "Drag a box around your logo." : "Choose your card first, or leave this empty."}>
            {form.logo ? <div className="flex flex-wrap items-center gap-4"><img src={form.logo} alt="Your logo" className="max-h-24 max-w-[220px] rounded-lg border border-border bg-white object-contain p-2" /><button type="button" className={quiet} onClick={() => set({ logo: null })}>Remove logo</button><label className="flex min-h-[44px] items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5" checked={form.logoHasName} onChange={(event) => set({ logoHasName: event.target.checked })} /> My firm name is already in this logo</label></div> : null}
            {sides.map((side, index) => <LogoPicker key={index} side={side} label={`Side ${index + 1} of your card`} onPick={(logo) => set({ logo })} />)}
          </Step>

          <Step title="4. Details" note="Printed on your letterhead. Type them as they appear on your card.">
            <div className="grid gap-4 sm:grid-cols-2">
              {text("firmName", "Firm or chamber name", 80, { required: true })}
              {text("tagline", "Line below it (optional)", 80, { placeholder: "Advocates" })}
              {text("advocateName", "Your name", 80, { required: true })}
              {text("designation", "Designation", 60)}
              {text("enrolment", "Enrolment number (optional)", 40, { placeholder: "D/1234/2020" })}
              {text("phone", "Phone", 60)}
              {text("email", "Email", 120, { type: "email" })}
              {text("website", "Website (optional)", 120)}
            </div>
            {form.addresses.map((line, index) => (
              <label key={index} className="block text-sm font-semibold">{index ? `Address ${index + 1}` : "Chamber address"}
                <input className={field} value={line} maxLength={160} onChange={(event) => set({ addresses: form.addresses.map((old, at) => (at === index ? event.target.value : old)) })} />
              </label>
            ))}
            {form.addresses.length < 4 ? <button type="button" className={quiet} onClick={() => set({ addresses: [...form.addresses, ""] })}>Add another address</button> : null}
            {warning ? <p role="status" className="rounded-lg border border-border p-3 text-sm">Bar Council Rule 36 does not allow stationery to mention a speciality or a past post. Please check the wording above.</p> : null}
          </Step>

          <Step title="5. Letterhead style">
            <div className="flex flex-wrap gap-3">{styles.map(([key, label]) => <button key={key} type="button" aria-pressed={form.style === key} className={`${quiet} aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground`} onClick={() => set({ style: key })}>{label}</button>)}</div>
          </Step>

          {save.error || remove.error ? <p role="alert" className="text-destructive">{(save.error || remove.error)?.message}</p> : null}
          <div className="flex flex-wrap items-center gap-3">
            <button disabled={save.isPending} className="min-h-[48px] rounded-lg bg-primary px-6 font-bold text-primary-foreground disabled:opacity-60">{save.isPending ? "Saving…" : "Save this look"}</button>
            {identity ? <Link href="/advocate/letterhead" className={`${quiet} inline-flex items-center`}>Write a letter</Link> : null}
            {identity ? <button type="button" className={quiet} disabled={remove.isPending} onClick={() => confirm("Remove your chamber's logo, colours and letterhead details?") && remove.mutate()}>Remove</button> : null}
          </div>
        </form>
        <div className="xl:sticky xl:top-24">
          <h2 className="mb-2 text-sm font-bold text-muted-foreground">Preview</h2>
          <div className="lc-letter-frame"><Letter identity={form} letter={blankLetter} /></div>
        </div>
      </div>
    </div>
  );
}
