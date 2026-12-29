import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import { workspaceRequest } from "@/lib/workspace";

interface Privacy {
  dateHelp: boolean;
  supportUntil: string | null;
  record: Array<{ by: string; lc: boolean; detail: string; at: string }>;
}

const when = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** The advocate's own controls over what Legal Connect may see of one case. */
export function CasePrivacyDialog({ caseId, title, onClose }: { caseId: string; title: string; onClose: () => void }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const key = ["case-privacy", caseId];
  const query = useQuery({ queryKey: key, queryFn: () => workspaceRequest<Privacy>(`/api/cases/${caseId}/privacy`, session?.token) });
  const save = useMutation({
    mutationFn: (change: { dateHelp?: boolean; support?: boolean }) => workspaceRequest<Privacy>(`/api/cases/${caseId}/privacy`, session?.token, { method: "PUT", body: JSON.stringify(change) }),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
    },
  });
  const data = query.data;
  const error = query.error || save.error;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto bg-card border-border p-6 sm:p-8">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-2xl font-serif text-foreground"><LockKeyhole className="h-5 w-5 text-primary" /> Who can see this case</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error.message}</p> : null}
        {!data ? (error ? null : <p className="text-sm text-muted-foreground">Loading…</p>) : (
          <div className="space-y-6 pt-2">
            <p className="text-sm text-foreground">Legal Connect staff cannot open this case unless you allow it here. You can stop at any time.</p>
            <label className="flex items-start justify-between gap-4">
              <span>
                <strong className="block text-foreground">Date help</strong>
                <span className="text-sm text-muted-foreground">Legal Connect sees only the title, case number, court and dates, and keeps the dates updated. Keep this off for family, POCSO and other sensitive cases, because the title can name people.</span>
              </span>
              <Switch checked={data.dateHelp} disabled={save.isPending} onCheckedChange={(on) => save.mutate({ dateHelp: on })} aria-label="Date help" />
            </label>
            <label className="flex items-start justify-between gap-4">
              <span>
                <strong className="block text-foreground">Let Legal Connect read this case for one hour</strong>
                <span className="text-sm text-muted-foreground">
                  {data.supportUntil ? `Open until ${when(data.supportUntil)}. Each time they open it is recorded below.` : "Only if you need help with a problem. It closes by itself, and each time they open it is recorded."}
                </span>
              </span>
              <Switch checked={Boolean(data.supportUntil)} disabled={save.isPending} onCheckedChange={(on) => save.mutate({ support: on })} aria-label="Let Legal Connect read this case for one hour" />
            </label>
            <section>
              <h3 className="font-bold text-foreground">Record</h3>
              {data.record.length ? (
                <ul className="mt-2 divide-y divide-border">
                  {data.record.map((item, index) => (
                    <li key={index} className="py-2 text-sm text-foreground">
                      {item.detail}
                      <span className={`block text-xs ${item.lc ? "font-bold text-primary" : "text-muted-foreground"}`}>{item.by}, {when(item.at)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-muted-foreground">Nobody from Legal Connect has seen this case.</p>}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
