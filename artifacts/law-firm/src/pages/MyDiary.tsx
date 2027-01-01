import { useState } from "react";
import { useListCases, useDeleteCase } from "@workspace/api-client-react";
import type { Case } from "@workspace/api-client-react";
import {
  Plus,
  Search,
  Edit2,
  Trash2,
  Calendar,
  MapPin,
  Scale,
  User as UserIcon,
  BookOpen,
  Download,
  LockKeyhole,
} from "lucide-react";
import { Link } from "wouter";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { format } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { CaseDialog } from "@/components/forms/CaseDialog";
import { CasePrivacyDialog } from "@/components/forms/CasePrivacyDialog";
import { useAuth } from "@/lib/auth";

type ChamberCase = Case & { cnr?: string | null; chamberPrivate?: boolean; dateHelp?: boolean; lastDate?: string | null };

const showDate = (value?: string | null) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? format(date, "dd MMM yyyy") : "Not fixed";
};

export function MyDiary() {
  const { data: cases, isLoading } = useListCases();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<Case | null>(null);
  const [privacyCase, setPrivacyCase] = useState<Case | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { session } = useAuth();
  const isAdvocate = session?.user.role === "advocate";

  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { mutate: deleteCase, isPending: isDeleting } = useDeleteCase({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
        toast({ title: "Case deleted successfully" });
      },
      onError: (error) => toast({ title: "Case could not be deleted", description: error.message, variant: "destructive" }),
    },
  });

  const filteredCases = cases?.filter((c) => {
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    const cnr = String((c as ChamberCase).cnr || "");
    return (
      String(c.caseTitle || "").toLowerCase().includes(needle)
      || String(c.caseNumber || "").toLowerCase().includes(needle)
      || String(c.courtName || "").toLowerCase().includes(needle)
      || cnr.toLowerCase().includes(needle)
      || String(c.id || "").toLowerCase().includes(needle)
    );
  });

  const handleDelete = (item: ChamberCase) => {
    const question = item.chamberPrivate
      ? `Delete "${item.caseTitle}" with its notes, papers, work and dates? Its clients will no longer see it. Its invoices are kept. This cannot be undone. Download your chamber first if you may need it.`
      : "Are you sure you want to delete this case?";
    if (confirm(question)) deleteCase({ id: item.id });
  };

  const downloadChamber = async () => {
    setDownloading(true);
    try {
      const response = await fetch("/api/my-chamber/export", { headers: { Authorization: `Bearer ${session?.token}` } });
      if (!response.ok) throw new Error("Please try again.");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = "my-chamber.html";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (error) {
      toast({ title: "Your chamber could not be downloaded", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  };

  const openEdit = (c: Case) => {
    setEditingCase(c);
    setDialogOpen(true);
  };

  const openCreate = () => {
    setEditingCase(null);
    setDialogOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground">{isAdvocate ? "My cases" : "Case register"}</h1>
          <p className="mt-1 text-muted-foreground">
            {isAdvocate
              ? "Cases you add are private to your chamber. Legal Connect staff cannot open them."
              : "Cases Legal Connect handles. Cases advocates keep in their own chambers are not shown here."}
          </p>
        </div>

        {isAdvocate ? (
          <button onClick={downloadChamber} disabled={downloading} className="flex min-h-[48px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-border px-5 font-bold text-foreground disabled:opacity-60 sm:ml-auto">
            <Download className="h-4 w-4" /> {downloading ? "Preparing…" : "Download all"}
          </button>
        ) : null}
        <button
          onClick={openCreate}
          className="flex shrink-0 items-center justify-center gap-2 whitespace-nowrap bg-primary hover:bg-primary/90 text-primary-foreground px-6 py-4 rounded-xl font-bold shadow-lg shadow-primary/20 transition-all hover:-translate-y-1 hover:shadow-xl w-full sm:w-auto min-h-[48px]"
        >
          <Plus className="w-5 h-5" />
          Add New Case
        </button>
      </div>

      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
        <input
          type="text"
          placeholder="Search by title, case number, court, or CNR…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-12 pr-4 py-4 bg-card border-2 border-border rounded-xl text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus:ring-4 focus:ring-primary/10 transition-all text-base"
        />
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-32 bg-card rounded-2xl animate-pulse border border-border" />
          ))}
        </div>
      ) : filteredCases?.length === 0 ? (
        <div className="text-center py-20 bg-card rounded-2xl border border-border">
          <BookOpen className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-xl font-bold text-foreground">No cases found</h3>
          <p className="text-muted-foreground mt-2">
            Try adjusting your search or add a new case.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredCases?.map((c: ChamberCase) => (
            <div
              key={c.id}
              className="bg-card border border-border rounded-2xl p-5 hover:border-primary/50 transition-colors shadow-sm flex flex-col"
            >
              <div className="flex justify-between items-start mb-3 gap-4">
                <div className="flex-1">
                  <h3 className="text-lg font-bold text-foreground leading-tight">
                    {c.chamberPrivate ? <Link href={`/advocate/cases/${c.id}`} className="underline-offset-4 hover:underline">{c.caseTitle}</Link> : c.caseTitle}
                  </h3>
                  <span className="text-sm font-mono text-muted-foreground mt-1 inline-block bg-background px-2 py-0.5 rounded border border-border">
                    {c.caseNumber}
                  </span>
                </div>

                <StatusBadge status={c.status} />
              </div>

              <div className="grid grid-cols-2 gap-y-3 gap-x-4 mt-2 mb-4 flex-1">
                <div className="flex items-center gap-2 text-sm text-foreground">
                  <Scale className="w-4 h-4 text-primary" />
                  <span className="truncate" title={c.courtName}>
                    {c.courtName}
                  </span>
                </div>

                {c.courtRoomNo && (
                  <div className="flex items-center gap-2 text-sm text-foreground">
                    <MapPin className="w-4 h-4 text-primary" />
                    <span>Room: {c.courtRoomNo}</span>
                  </div>
                )}

                {c.judgeName && (
                  <div className="flex items-center gap-2 text-sm text-foreground col-span-2">
                    <UserIcon className="w-4 h-4 text-primary" />
                    <span>Hon&apos;ble {c.judgeName}</span>
                  </div>
                )}

                <div className="flex items-center gap-2 text-sm text-foreground col-span-2 font-medium">
                  <Calendar className="w-4 h-4 text-primary" />
                  <span className={c.nextDate === format(new Date(), "yyyy-MM-dd") ? "text-primary" : ""}>
                    Next date: {showDate(c.nextDate)}{c.lastDate ? ` · Last date: ${showDate(c.lastDate)}` : ""}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-border mt-auto">
                {c.chamberPrivate ? (
                  <button onClick={() => setPrivacyCase(c)} className="mr-auto flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-sm font-semibold text-foreground hover:bg-primary/10">
                    <LockKeyhole className="h-4 w-4 text-primary" /> {c.dateHelp ? "Private, date help on" : "Private"}
                  </button>
                ) : null}
                <button
                  onClick={() => openEdit(c)}
                  className="p-2.5 text-muted-foreground hover:text-primary hover:bg-primary/10 rounded-lg transition-colors"
                  title="Edit Case"
                >
                  <Edit2 className="w-4 h-4" />
                </button>

                <button
                  onClick={() => handleDelete(c)}
                  disabled={isDeleting}
                  className="p-2.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition-colors"
                  title="Delete Case"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <CaseDialog open={dialogOpen} onOpenChange={setDialogOpen} editingCase={editingCase} />
      {privacyCase ? <CasePrivacyDialog caseId={String(privacyCase.id)} title={privacyCase.caseTitle} onClose={() => setPrivacyCase(null)} /> : null}
    </div>
  );
}
