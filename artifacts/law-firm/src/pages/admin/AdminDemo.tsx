import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { ui } from "@/lib/chamberWork";
import { workspaceRequest } from "@/lib/workspace";

interface Demo { email: string; password: string; client: { path: string; loginId: string; password: string } }

/** Makes the login LC uses to show Mera Chamber to a firm. */
export function AdminDemo() {
  const { session } = useAuth();
  const [copied, setCopied] = useState("");
  const make = useMutation({ mutationFn: () => workspaceRequest<Demo>("/api/admin/demo-chamber", session?.token, { method: "POST", body: "{}" }), onSuccess: () => setCopied("") });
  const demo = make.data;
  const site = demo ? window.location.origin : "";
  const box = (title: string, text: string) => (
    <section className={ui.card}>
      <h2 className="text-lg font-bold">{title}</h2>
      <p className="select-all whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-4">{text}</p>
      <button type="button" className={ui.quiet} onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(title), () => undefined)}>{copied === title ? "Copied" : "Copy"}</button>
    </section>
  );
  return (
    <div className="space-y-6">
      <div><h1 className="font-serif text-3xl font-bold text-foreground">Demo chamber</h1><p className="mt-1 text-muted-foreground">A login for showing Mera Chamber to a firm, filled with made-up cases, papers and an invoice.</p></div>
      <section className={ui.card}>
        <p>Each press makes new passwords, clears whatever was typed in the last demo and signs everyone out of it. Anyone with the login sees the same demo, so never enter real client details there.</p>
        <button type="button" className={ui.main} disabled={make.isPending} onClick={() => confirm("Make a new demo login? The last demo's login and contents will be cleared.") && make.mutate()}>{make.isPending ? "Preparing…" : "Make demo login"}</button>
        {make.error ? <p role="alert" className="text-sm text-destructive">{make.error.message}</p> : null}
      </section>
      {demo ? <>
        <p role="status" className="font-semibold">Ready. These passwords are shown only now, so copy them first.</p>
        {box("To sign in as the advocate", `${site}/login\nEmail: ${demo.email}\nPassword: ${demo.password}`)}
        {box("To sign in as the advocate's client", `${site}${demo.client.path}\nID: ${demo.client.loginId}\nFirst password: ${demo.client.password}\n(The client then chooses their own password.)`)}
      </> : null}
    </div>
  );
}
