import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import {
  BarChart3,
  Bell,
  BriefcaseBusiness,
  CalendarDays,
  CheckCheck,
  ChevronRight,
  CircleUserRound,
  FileSearch,
  FileText,
  Gavel,
  Home,
  IndianRupee,
  LayoutDashboard,
  Library,
  LogOut,
  Menu,
  MessageSquare,
  Palette,
  ReceiptIndianRupee,
  Scale,
  ShieldCheck,
  Sparkles,
  Target,
  Users,
  Vault,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { normaliseRole, useAuth, type AppRole } from "@/lib/auth";
import { workspaceRequest } from "@/lib/workspace";
import { SOSButton } from "@/components/SOSButton";
import { usePlatformLiveSync } from "@/hooks/usePlatformEvents";
import {
  resolveNotificationAction,
  type ActionableNotification,
} from "@/lib/notificationActions";
import {
  ActionableNotificationOverlay,
  type NotificationOverlayState,
} from "@/components/layout/ActionableNotificationOverlay";
import { emitNotificationAction } from "@/lib/notificationBus";
import { appPath, spaLocation } from "@/lib/appPath";
import { PROXY_ONLY } from "@/lib/launch";
import { useChamberIdentity, useChamberTheme } from "@/lib/chamberIdentity";
import { rememberFirm, useOwnApp } from "@/lib/ownApp";
import { useMe } from "@/pages/proxy/shared";

interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Active only on this exact page. */
  exact?: boolean;
  /** Proxy Hub count shown beside the label. */
  count?: "offers" | "queue" | "relay" | "verify" | "money";
}

type PortalNotification = ActionableNotification;

const DEMO_EMAIL = "demo@mera-chamber.invalid";

const chamber: NavItem[] = [
  { label: "Today", href: "/advocate", icon: Home },
  { label: "My cases", href: "/advocate/cases", icon: FileSearch },
  { label: "Clients", href: "/advocate/clients", icon: Users },
  { label: "Invoices", href: "/advocate/invoices", icon: IndianRupee },
  { label: "Letterhead", href: "/advocate/letterhead", icon: FileText },
  { label: "Chamber look", href: "/advocate/look", icon: Palette },
];

const proxyDesk: Record<"admin" | "advocate", NavItem[]> = {
  admin: [
    { label: "Dispatch", href: "/admin/proxy", icon: LayoutDashboard, exact: true, count: "queue" },
    { label: "Messages", href: "/admin/proxy/messages", icon: MessageSquare, count: "relay" },
    { label: "Advocates", href: "/admin/proxy/advocates", icon: Users, count: "verify" },
    { label: "Money", href: "/admin/proxy/money", icon: Wallet, count: "money" },
    { label: "Settings", href: "/admin/proxy/settings", icon: ShieldCheck },
  ],
  advocate: [
    { label: "Book a proxy", href: "/advocate/proxy", icon: Gavel, exact: true },
    { label: "My bookings", href: "/advocate/proxy/bookings", icon: CalendarDays },
    { label: "Proxy work", href: "/advocate/proxy/work", icon: BriefcaseBusiness, count: "offers" },
    { label: "Account", href: "/advocate/proxy/account", icon: CircleUserRound },
  ],
};

const fullNavigation: Record<AppRole, NavItem[]> = {
  admin: [
    { label: "Overview", href: "/admin", icon: LayoutDashboard },
    { label: "Ops Command", href: "/admin/control", icon: Gavel },
    { label: "Verifications", href: "/admin/verifications", icon: ShieldCheck },
    { label: "Identity Vault", href: "/admin/identity-vault", icon: Vault },
    { label: "LC review", href: "/admin/pending-updates", icon: MessageSquare },
    { label: "Users", href: "/admin/users", icon: Users },
    { label: "Cases", href: "/admin/cases", icon: FileSearch },
    { label: "Date help", href: "/admin/date-help", icon: CalendarDays },
    { label: "Demo chamber", href: "/admin/demo", icon: Sparkles },
    { label: "Bookings", href: "/admin/bookings", icon: CalendarDays },
    ...proxyDesk.admin.map((item) => (item.exact ? { ...item, label: "Proxy Hub" } : { ...item, label: `Proxy ${item.label.toLowerCase()}` })),
    { label: "Earlier missions", href: "/admin/missions", icon: BriefcaseBusiness },
    { label: "Revenue", href: "/admin/revenue", icon: BarChart3 },
    { label: "Library", href: "/admin/library", icon: Library },
  ],
  advocate: [
    ...chamber,
    { label: "Case updates", href: "/advocate/updates", icon: MessageSquare },
    { label: "Chamber Vault", href: "/advocate/chamber", icon: Vault },
    { label: "Identity Vault", href: "/advocate/identity-vault", icon: ShieldCheck },
    ...proxyDesk.advocate.map((item) => (item.label === "Account" ? { ...item, label: "Proxy account" } : item)),
    { label: "Bookings", href: "/advocate/bookings", icon: CalendarDays },
    { label: "Earnings", href: "/advocate/revenue", icon: ReceiptIndianRupee },
    { label: "LawBot", href: "/advocate/lawbot", icon: Sparkles },
    { label: "Library", href: "/advocate/library", icon: Library },
  ],
  client: [
    { label: "Home", href: "/client", icon: Home },
    { label: "Identity Vault", href: "/client/identity-vault", icon: ShieldCheck },
    { label: "Get legal help", href: "/client/book", icon: Gavel },
    { label: "Case updates", href: "/client/updates", icon: FileSearch },
    { label: "Message LC", href: "/client/chat", icon: MessageSquare },
    { label: "Payments", href: "/client/payments", icon: Wallet },
    { label: "LawBot", href: "/client/lawbot", icon: Sparkles },
    { label: "Documents", href: "/client/diy-docs", icon: ReceiptIndianRupee },
    { label: "Engagement", href: "/client/engagement", icon: FileSearch },
    { label: "Grievance", href: "/client/grievance", icon: ShieldCheck },
    { label: "Library", href: "/client/library", icon: Library },
  ],
  intern: [
    { label: "Dashboard", href: "/intern", icon: Home },
    { label: "Identity Vault", href: "/intern/identity-vault", icon: ShieldCheck },
    { label: "My quests", href: "/intern/quests", icon: Target },
    { label: "Case tracker", href: "/intern/cases", icon: FileSearch },
    { label: "XP & progress", href: "/intern/xp", icon: BarChart3 },
    { label: "AI assistant", href: "/intern/ai-assistant", icon: Sparkles },
    { label: "Library", href: "/intern/library", icon: Library },
  ],
};

const withoutBot = (items: NavItem[]) => items.filter((item) => !/lawbot|ai-assistant/.test(item.href));
const navigation: Record<AppRole, NavItem[]> = PROXY_ONLY
  ? { 
      ...fullNavigation,
      admin: [...proxyDesk.admin, { label: "Date help", href: "/admin/date-help", icon: CalendarDays }, { label: "Demo chamber", href: "/admin/demo", icon: Sparkles }],
      advocate: [...chamber, ...proxyDesk.advocate.map((item) => (item.label === "Account" ? { ...item, label: "Proxy account" } : item))],
      client: withoutBot(fullNavigation.client), intern: withoutBot(fullNavigation.intern) }
  : fullNavigation;

const roleMeta: Record<AppRole, { title: string; subtitle: string }> = {
  admin: PROXY_ONLY ? { title: "LC Admin", subtitle: "Legal Connect desk" } : { title: "Admin Control", subtitle: "Platform operations" },
  advocate: { title: "My chamber", subtitle: "Mera Chamber" },
  client: { title: "Client Workspace", subtitle: "Your legal matters" },
  intern: { title: "Intern Workspace", subtitle: "Learn through practice" },
};

function isActive(location: string, item: NavItem, home: string) {
  if (item.exact || item.href === home) return location === item.href;
  return location === item.href || location.startsWith(`${item.href}/`);
}

function formatRelativeTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(date);
}

function NotificationBell({
  token,
  role,
  onAction,
}: {
  token?: string | null;
  role?: AppRole;
  onAction: (item: PortalNotification) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const unreadQuery = useQuery({
    queryKey: ["notifications-unread-count", token],
    queryFn: () => workspaceRequest<{ count: number }>("/api/notifications/unread-count", token),
    enabled: Boolean(token),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  const feedQuery = useQuery({
    queryKey: ["notifications-feed", token],
    queryFn: () => workspaceRequest<PortalNotification[]>("/api/notifications", token),
    enabled: Boolean(token) && open,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const unreadCount = unreadQuery.data?.count || 0;
  const notifications = (feedQuery.data || []).slice(0, 20);

  const refreshBell = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["notifications-unread-count", token] }),
      queryClient.invalidateQueries({ queryKey: ["notifications-feed", token] }),
    ]);
  };

  const markOneRead = async (id: string) => {
    await workspaceRequest(`/api/notifications/${encodeURIComponent(id)}/read`, token, { method: "POST" });
    await refreshBell();
  };

  const markAllRead = async () => {
    await workspaceRequest("/api/notifications/read-all", token, { method: "POST" });
    await refreshBell();
  };

  return (
    <div className="lc-notify-bell" ref={panelRef}>
      <button
        type="button"
        className="lc-notify-trigger"
        aria-label={unreadCount > 0 ? `${unreadCount} unread notifications` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Bell />
        {unreadCount > 0 ? <span className="lc-notify-badge">{unreadCount > 99 ? "99+" : unreadCount}</span> : null}
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            className="lc-notify-panel"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
          >
            <div className="lc-notify-panel-head">
              <strong>Notifications</strong>
              <button type="button" onClick={markAllRead} disabled={unreadCount === 0}>
                <CheckCheck /> Mark all read
              </button>
            </div>
            <div className="lc-notify-list">
              {feedQuery.isLoading ? (
                <p className="lc-notify-empty">Loading updates…</p>
              ) : notifications.length === 0 ? (
                <p className="lc-notify-empty">No notifications yet.</p>
              ) : (
                notifications.map((item) => {
                  const resolved = resolveNotificationAction(item, role);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`lc-notify-item ${item.readAt ? "" : "unread"}`}
                      onClick={() => {
                        if (!item.readAt) void markOneRead(item.id);
                        setOpen(false);
                        onAction(item);
                      }}
                    >
                      <span>
                        <strong>{item.title}</strong>
                        <small>{item.message}</small>
                        <em className="lc-notify-cta">{resolved.ctaLabel}</em>
                      </span>
                      <em>{formatRelativeTime(item.createdAt)}</em>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function PortalLayout({
  role: requiredRole,
  children,
}: {
  role: AppRole;
  children: ReactNode;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifyAction, setNotifyAction] = useState<NotificationOverlayState>(null);
  const [location, setLocation] = useLocation();
  const { session, logout } = useAuth();
  usePlatformLiveSync(2500);

  const handleNotificationAction = (item: PortalNotification) => {
    const resolved = resolveNotificationAction(item, requiredRole);
    const detail = { title: item.title, message: item.message, resolved };
    // Always emit so destination pages can open the exact tab / record.
    emitNotificationAction(detail);
    if (resolved.overlay === "none" || requiredRole === "admin" || requiredRole === "intern") {
      setLocation(spaLocation(resolved.targetUrl));
      return;
    }
    // Client/advocate overlay actions still confirm before navigation.
    setNotifyAction(detail);
  };
  const role = normaliseRole(session?.user.role || requiredRole);
  const items = navigation[role];
  const home = `/${role}`;
  const { identity } = useChamberIdentity();
  useChamberTheme(identity);
  useOwnApp(identity, home);
  useEffect(() => { if (identity) rememberFirm(identity); }, [identity]);
  const pageTitle = useMemo(() => {
    if (/\/proxy\/b\/\d+$/.test(location)) return "Booking";
    return items.find((item) => isActive(location, item, home))?.label || (PROXY_ONLY ? roleMeta[role].title : items[0].label);
  }, [home, items, location, role]);
  const desk = useMe(role === "admin" || role === "advocate");
  const name = session?.user.name || roleMeta[role].title;
  const contact = session?.user.emailMasked || session?.user.email || roleMeta[role].subtitle;
  const initials = name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();

  const handleLogout = async () => {
    await logout();
    setLocation(appPath("/login"));
  };

  return (
    <div className="lc-portal">
      <AnimatePresence>
        {sidebarOpen && (
          <motion.button
            className="lc-sidebar-backdrop"
            aria-label="Close navigation"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSidebarOpen(false)}
          />
        )}
      </AnimatePresence>

      <aside className={`lc-sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="lc-sidebar-brand">
          <Link href={home}>
            {identity?.logo ? <span className={`lc-brand-logo ${identity.logoHasName ? "wide" : ""}`}><img src={identity.logo} alt={identity.logoHasName ? identity.firmName : ""} /></span> : <span className="lc-brand-symbol"><Scale /></span>}
            {identity?.logo && identity.logoHasName ? null : identity
              ? <span><strong>{identity.firmName}</strong><small>Mera Chamber</small></span>
              : <span><strong>{role === "advocate" ? "Mera Chamber" : "Legal Connect"}</strong><small>{role === "advocate" ? "by Legal Connect" : PROXY_ONLY ? "Desk" : "India's Legal OS"}</small></span>}
          </Link>
          <button className="lc-sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close navigation"><X /></button>
        </div>

        <div className="lc-workspace-label">
          <span>{roleMeta[role].title}</span>
          <small>{identity?.firmName || roleMeta[role].subtitle}</small>
        </div>

        <nav className="lc-sidebar-nav" aria-label={`${roleMeta[role].title} navigation`}>
          {items.map((item) => {
            const active = isActive(location, item, home);
            return (
              <Link key={item.href} href={item.href} onClick={() => setSidebarOpen(false)} className={active ? "active" : ""}>
                <item.icon />
                <span>{item.label}</span>
                {item.count && desk.data?.counts[item.count] ? <span className="lc-nav-count">{desk.data.counts[item.count]}</span> : active && <ChevronRight className="lc-nav-chevron" />}
              </Link>
            );
          })}
        </nav>

        <div className="lc-sidebar-profile">
          <div className="lc-profile-avatar">{initials || <CircleUserRound />}</div>
          <div className="lc-profile-copy"><strong>{name}</strong><small>{contact}</small></div>
          <button onClick={handleLogout} aria-label="Sign out" title="Sign out"><LogOut /></button>
        </div>
      </aside>

      <div className="lc-portal-main">
        <header className="lc-portal-header">
          <button className="lc-menu-button" onClick={() => setSidebarOpen(true)} aria-label="Open navigation"><Menu /></button>
          <div>
            <span>{identity?.firmName || roleMeta[role].subtitle}</span>
            <h1>{pageTitle}</h1>
          </div>
          <div className="lc-header-actions">
            <NotificationBell
              token={session?.token}
              role={role}
              onAction={handleNotificationAction}
            />
            <div className="lc-header-date">
              <small>Today</small>
              <strong>{new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" }).format(new Date())}</strong>
            </div>
          </div>
        </header>
        <main className="lc-portal-content">
          {session?.user.email === DEMO_EMAIL ? <p className="mb-4 rounded-lg border border-border bg-card p-3 font-semibold text-foreground">Demo chamber. Everything here is made up. Do not enter real client details.</p> : null}
          <motion.div key={location} initial={{ y: 8 }} animate={{ y: 0 }} transition={{ duration: 0.2 }}>
            {children}
          </motion.div>
        </main>
      </div>
      {role === "client" && <SOSButton />}
      <ActionableNotificationOverlay
        state={notifyAction}
        onClose={() => setNotifyAction(null)}
        onNavigate={(url) => setLocation(spaLocation(url))}
      />
    </div>
  );
}
