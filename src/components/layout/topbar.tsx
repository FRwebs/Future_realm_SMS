"use client";

import { useBackCloses } from "@/lib/ui/back-closes";

import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { accountPath } from "@/lib/modules/account";
import {
  Activity,
  AlertCircle,
  Award,
  BarChart2,
  Bell,
  BellRing,
  BookMarked,
  BookOpen,
  Brain,
  Briefcase,
  Building2,
  Bus,
  Calendar,
  CalendarDays,
  CalendarOff,
  CheckSquare,
  ChevronDown,
  Clock,
  CreditCard,
  DollarSign,
  Eye,
  FileCheck,
  FileText,
  Flag,
  GraduationCap,
  Headphones,
  HeartPulse,
  HelpCircle,
  Key,
  KeyRound,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Plus,
  RefreshCcw,
  ScrollText,
  Settings,
  Shield,
  Sun,
  Terminal,
  TrendingUp,
  User,
  UserCog,
  UserPlus,
  Users,
  Moon,
  Zap,
} from "lucide-react";

import { apiJson, getUrl } from "@/lib/api/client";
import { membershipsContract, myProfileContract, notificationsContract } from "@/lib/api/contracts";
import { PhoneNotificationSheet } from "@/components/layout/phone-teacher-notifications";
import { roleLabels } from "@/lib/auth/roles";
import { useDeviceSync } from "@/lib/offline/use-held";
import { useUnsavedHere } from "@/lib/offline/unsaved";
import type {
  SessionUser,
  StudentPortalNotificationView,
} from "@/lib/domain/types";
import type { PortalType } from "@/lib/navigation/registry";
import { useHasPhoneBar } from "@/components/layout/phone-shell";
import type { ParentChrome } from "@/lib/api/parent-workspace";
import type { StudentChrome } from "@/lib/api/student-workspace";
import { useUiText } from "@/hooks/use-ui-text";
import { cn } from "@/lib/utils/cn";
import { stampAt } from "@/lib/school-clock";

type TopbarProps = {
  session: SessionUser;
  onOpenMobileSidebar: () => void;
  permissions?: string[];
  portalType?: PortalType;
  schoolName?: string;
  schoolSlug?: string;
  currentSessionName?: string;
  currentTermName?: string;
  platformStats?: {
    totalSchools?: number;
    reviewQueueCount?: number;
  };
  theme?: "default" | "finance-dark" | "finance-light";
  onToggleTheme?: () => void;
  currentThemeMode?: "dark" | "light";
  studentChrome?: StudentChrome | null;
  parentChrome?: ParentChrome | null;
  /** The teacher's phone draws its own bar, so this one stays on tablets and desktops only. */
  hideOnPhone?: boolean;
};

type DropdownItem = {
  label: string;
  icon: keyof typeof iconMap;
  path?: string;
  action?: "logout";
  permission?: string;
  danger?: boolean;
  note?: string;
  badge?: number;
};

const iconMap = {
  Activity,
  AlertCircle,
  Award,
  BarChart2,
  Bell,
  BookMarked,
  BookOpen,
  Brain,
  Briefcase,
  Building2,
  Bus,
  Calendar,
  CalendarDays,
  CalendarOff,
  CheckSquare,
  Clock,
  CreditCard,
  DollarSign,
  Eye,
  FileCheck,
  FileText,
  Flag,
  GraduationCap,
  Headphones,
  HeartPulse,
  HelpCircle,
  Key,
  KeyRound,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCcw,
  ScrollText,
  Settings,
  Shield,
  Terminal,
  TrendingUp,
  User,
  UserCog,
  UserPlus,
  Users,
  Zap,
};

function chromeButton() {
  return "inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-(--color-border-default) bg-(--color-bg-surface) text-(--color-text-secondary) shadow-(--shadow-sm) transition hover:border-(--color-border-strong) hover:bg-(--color-bg-subtle) hover:text-(--color-text-primary)";
}

export function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function compactAcademicSession(value?: string) {
  if (!value) return null;
  return value.replace(/\/20(\d{2})$/, "/$1");
}

function formatCount(value: number | undefined, fallback: string) {
  return typeof value === "number" ? value.toLocaleString() : fallback;
}

function notificationsEndpoint(session: SessionUser) {
  // The Back Office reads the same personal feed: platform alerts (a failed backup, a breach, slow provisioning) are written to it.
  if (session.role === "PARENT") return "/api/v1/parent-portal/notifications";
  if (session.role === "STUDENT") return "/api/v1/student-portal/notifications";
  // Every other member of staff — a teacher, a head of department, a principal, a counsellor — reads the same personal feed.
  return "/api/v1/notifications/mine";
}

export function dropdownItemsFor(
  session: SessionUser,
  context?: { reviewQueueCount?: number },
): DropdownItem[] {
  if (session.role === "SUPER_ADMIN" || session.role.startsWith("PLATFORM_")) {
    return [
      {
        label: "Your admin profile",
        icon: "User",
        path: "/super-admin/profile",
        note: "Role, portfolio, logged actions",
      },
      {
        label: "Risk review queue",
        icon: "List",
        path: "/super-admin/schools?tab=approval-queue",
        note: "Flagged schools — never gating",
        badge: context?.reviewQueueCount,
      },
      {
        label: "Security & audit",
        icon: "Shield",
        path: "/super-admin/security",
        note: "Your sessions and audit trail",
      },
      {
        label: "Internal team",
        icon: "Users",
        path: "/super-admin/internal-team",
        note: "Who else has Platform Admin access",
      },
    ];
  }

  // Staff share one account page, reached from this menu rather than the
  // sidebar; students and guardians keep the profile inside their own portal.
  const profilePath =
    session.role === "PARENT"
      ? "/portals/parent/account"
      : session.role === "STUDENT"
        ? "/portals/student/profile"
        : accountPath;

  const common: DropdownItem[] = [
    {
      label: "My Profile",
      icon: "User",
      path: profilePath,
    },
  ];

  // A student's menu is the one their mockup draws: the three "Me" pages of
  // their own rail, so the menu and the rail never disagree about what they
  // are called. (Sign out sits below this list, for every role.)
  if (session.role === "STUDENT") {
    return [
      { label: "My profile", icon: "User", path: "/portals/student/profile" },
      { label: "Notifications", icon: "Bell", path: "/portals/student/notifications" },
      { label: "Account and security", icon: "Shield", path: "/portals/student/account" },
    ];
  }

  if (session.role === "PARENT") {
    return common;
  }

  // Staff: the mockup's account menu — the four account tabs, then help.
  return [
    { label: "View profile", icon: "User", path: accountPath },
    { label: "Preferences", icon: "Settings", path: "/account/preferences" },
    {
      label: "Security and sessions",
      icon: "Shield",
      path: "/account/security",
    },
    { label: "My activity", icon: "Activity", path: "/account/my-activity" },
    {
      label: "Help and support",
      icon: "HelpCircle",
      path: "/sync-support/help-support",
    },
  ];
}

function Icon({
  name,
  className,
}: {
  name: keyof typeof iconMap;
  className?: string;
}) {
  const Component = iconMap[name];
  return <Component className={cn("h-3.5 w-3.5", className)} />;
}

export function DropdownShell({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "absolute right-0 top-[calc(100%+0.85rem)] z-200 origin-top-right transition-all duration-200 ease-out",
        open
          ? "pointer-events-auto translate-y-0 scale-100 opacity-100"
          : "pointer-events-none -translate-y-1 scale-95 opacity-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function NotificationBell({
  session,
  portalType: _portalType,
  phone,
}: {
  session: SessionUser;
  portalType: PortalType;
  /** The teacher's phone bar draws the bell as a bare icon with a count: dark on the light home bar, white on the curved one. */
  phone?: "light" | "dark";
}) {
  const [open, setOpen] = useState(false);
  // The phone's own Back shuts the bell instead of leaving the page (MO-065).
  useBackCloses(open, () => setOpen(false));
  /*
   * The More menu's "Notifications" row pointed at /account/notifications, which is not a page and never was,
   * so it answered "We could not find that page" (MO-040). There is no notifications page for school staff —
   * the notices live in this sheet, on the bell — so the row asks for the sheet instead, with ?notices=open.
   */
  const askedForNotices = useSearchParams().get("notices") === "open";
  useEffect(() => {
    if (askedForNotices) setOpen(true);
  }, [askedForNotices]);
  const bellRef = useRef<HTMLDivElement>(null);
  const endpoint = notificationsEndpoint(session);
  const queryClient = useQueryClient();
  const router = useRouter();
  const t = useTranslations("shell");
  const ui = useUiText();
  // Kept fresh while the tab is open: a notice sent after the page loaded shows up in the count within a minute, without a reload.
  const feed = useQuery({
    queryKey: ["notifications", endpoint],
    queryFn: ({ signal }) => apiJson(endpoint!, signal, notificationsContract),
    enabled: Boolean(endpoint),
    refetchInterval: 60_000,
    staleTime: 15_000,
  });
  const notifications = feed.data ?? [];
  // Until the first answer is in, the bell has not found nothing: it is still looking, and says that instead of "0 unread".
  const looking = Boolean(endpoint) && feed.isPending;
  // A teacher's phone says what the person's own quiet hours are under the list, so it reads the setting only there.
  const quiet = useQuery({
    queryKey: ["profile", "me", "quiet-hours"],
    queryFn: ({ signal }) => apiJson(getUrl("/api/v1/profile/me"), signal, myProfileContract),
    enabled: Boolean(phone) && open,
    staleTime: 5 * 60_000,
  });
  const mark = useMutation({
    mutationFn: async (id: string | null) => {
      const token = document.cookie.split("; ").find((item) => item.startsWith("fr_csrf="))?.split("=")[1];
      const response = await fetch("/api/v1/notifications/read", { method: "POST", credentials: "include", headers: { "x-csrf-token": token ?? "", ...(id ? { "content-type": "application/json" } : {}) }, body: id ? JSON.stringify({ id }) : undefined });
      if (!response.ok) throw new Error("Could not mark the notification read.");
    },
    onSuccess: (_, id) => {
      queryClient.setQueryData<StudentPortalNotificationView[]>(["notifications", endpoint], (current) => (current ?? []).map((item) => (!id || item.id === id ? { ...item, status: "READ" } : item)));
      // The side rail's Messages count is drawn on the server from the same notices; it follows the bell without a reload.
      if (String(session.role).toUpperCase() === "PARENT") router.refresh();
    },
  });

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      // The phone's sheet is drawn on the page, outside this element, and closes itself.
      if ((event.target as Element).closest?.('[role="dialog"][aria-label="Notifications"], [aria-label="Close notifications"]')) return;
      if (bellRef.current && !bellRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  if (!endpoint) return null;

  const count = notifications.filter((item) => item.status !== "READ").length;

  // Opening one notice reads that one. Looking at the list reads nothing, so the count stays what is really unread; "Mark all read" clears it.
  function markRead(id: string | null) {
    if (!endpoint || !count) return;
    if (id && notifications.find((item) => item.id === id)?.status === "READ") return;
    mark.mutate(id);
  }

  return (
    <div ref={bellRef} className="relative">
      {phone ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="relative flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full transition-colors active:bg-black/10"
          aria-label={t("unreadNotifications", { count })}
          aria-expanded={open}
        >
          <Bell className="h-[22px] w-[22px]" strokeWidth={1.8} style={{ color: phone === "dark" ? "#fff" : "#0D2315" }} />
          {count ? (
            <span
              className="absolute right-[4px] top-[5px] flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[4px] text-[11px] font-extrabold text-white"
              style={{ background: "#C93F3F", border: `2px solid ${phone === "dark" ? "#0D2315" : "#F4F7F5"}` }}
            >
              {count > 99 ? "99+" : count}
            </span>
          ) : null}
        </button>
      ) : (
<button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="relative flex flex-none items-center gap-[6px] rounded-[9px] border border-[#DEE8E2] bg-(--color-bg-surface) px-[10px] py-[6.5px] transition hover:border-[#BFDCD1] hover:bg-[#F7FAF8]"
        aria-label={t("unreadNotifications", { count })}
        aria-expanded={open}
      >
        <Bell
          className="h-[13.5px] w-[13.5px] text-[#435048]"
          strokeWidth={1.8}
        />
        <span className="text-[11px] font-semibold tabular-nums text-[#435048]">
          {count > 99 ? "99+" : count}
        </span>
      </button>

)}

      {phone ? (
        open ? (
          <PhoneNotificationSheet
            notices={notifications.map((item) => ({ id: item.id, title: item.title, body: item.body, href: (item as { href?: string | null }).href ?? null, unread: item.status !== "READ" }))}
            unread={count}
            settingsHref={session.role === "PARENT" ? "/portals/parent/prefs" : undefined}
            quietHours={quiet.data ? String((quiet.data.preferences as { quietHours?: string } | null | undefined)?.quietHours ?? "None") : null}
            onClose={() => setOpen(false)}
            onOpen={markRead}
            onReadAll={() => markRead(null)}
          />
        ) : null
      ) : null}
      <DropdownShell open={open} className={cn("w-72", phone && "hidden")}>
        <div className="overflow-hidden rounded-2xl border border-(--color-border-default) bg-(--color-bg-surface) shadow-(--shadow-lg)">
          <div className="border-b border-(--color-border-default) px-4 py-3.5">
            <p className="text-sm font-semibold text-(--color-text-primary)">
              {ui("Notifications")}
            </p>
            <p className="text-xs text-(--color-text-secondary)">
              {looking ? ui("Checking what is waiting…") : t("unreadSummary", { count })}
            </p>
            {count ? <button type="button" onClick={() => markRead(null)} className="mt-1 text-[11px] font-semibold text-[#12796A] hover:underline">Mark all read</button> : null}
          </div>

          <div className="max-h-72 overflow-y-auto p-2">
            {notifications.length ? (
              notifications.slice(0, 8).map((notification) => {
                const href = (notification as { href?: string | null }).href;
                const body = (
                  <>
                    <p className="text-xs font-semibold text-(--color-text-primary)">
                      {notification.status !== "READ" ? <span aria-hidden className="mr-[6px] inline-block h-[6px] w-[6px] rounded-full bg-[#12796A]" /> : null}
                      {notification.title}
                    </p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-(--color-text-secondary)">
                      {notification.body}
                    </p>
                    {notification.sentAt ? <p className="mt-0.5 text-[11px] text-(--color-text-secondary)">{stampAt(notification.sentAt)}</p> : null}
                  </>
                );
                return href ? (
                  <Link key={notification.id} href={href as never} onClick={() => { setOpen(false); markRead(notification.id); }} className="block rounded-2xl px-3 py-2.5 text-left transition hover:bg-(--color-bg-subtle)">
                    {body}
                  </Link>
                ) : (
                  <button key={notification.id} type="button" onClick={() => markRead(notification.id)} className="block w-full rounded-2xl px-3 py-2.5 text-left transition hover:bg-(--color-bg-subtle)">
                    {body}
                  </button>
                );
              })
            ) : (
              <div className="px-3 py-6 text-center">
                <p className="text-xs text-(--color-text-secondary)">
                  {looking ? ui("Checking what is waiting…") : t("nothingRouted")}
                </p>
                {!endpoint ? (
                  <Link
                    href="/approvals-workflow/queue"
                    className="mt-2 inline-block text-[11px] font-semibold text-[#12796A] hover:underline"
                  >
                    {t("openApprovals")}
                  </Link>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </DropdownShell>
    </div>
  );
}

/**
 * Which child the portal is about, in the bar.
 *
 * It is here rather than above the page because the choice belongs to the
 * session: a parent who picks a child keeps that child as they move between
 * attendance, results and fees. Each chip carries what is outstanding for that
 * child, so a parent can see where the problem is without opening each one.
 *
 * On the two pages that are about the parent rather than a child — their
 * notification choices and their own account — the chips give way to who they
 * are and what those settings cover, as the mockup does.
 */
function ParentSwitcher({ chrome }: { chrome: ParentChrome }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const page = pathname.replace(/^\/portals\/parent\/?/, "") || "overview";
  const selected = params.get("child") ?? "all";

  const order = useMemo(() => ["all", ...chrome.children.map((child) => child.id)], [chrome.children]);
  const href = useMemo(() => {
    const base = `/portals/parent${page === "overview" ? "" : `/${page}`}`;
    return (child: string) => (child === "all" ? base || "/portals/parent" : `${base}?child=${child}`);
  }, [page]);

  // The bar promises "0–3" and "[ ]"; a promise in the interface has to work.
  // Typing in a field is never a shortcut, so inputs are left alone.
  useEffect(() => {
    if (PARENT_ACCOUNT_PAGES.includes(page) || !chrome.children.length) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      const at = order.indexOf(selected);
      let next: string | undefined;
      if (/^[0-9]$/.test(event.key)) next = order[Number(event.key)];
      else if (event.key === "[") next = order[Math.max(0, at - 1)];
      else if (event.key === "]") next = order[Math.min(order.length - 1, at + 1)];
      if (!next || next === selected) return;
      event.preventDefault();
      router.push(href(next) as Route);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, selected, page, href, router, chrome.children.length]);

  if (PARENT_ACCOUNT_PAGES.includes(page)) {
    return (
      <div className="min-w-0">
        <p className="truncate font-[family-name:var(--font-heading)] text-[13px] font-bold leading-[1.25] text-(--color-text-primary)">{chrome.account.title}</p>
        <p className="truncate text-[11px] leading-[1.3]" style={{ color: "#67766D" }}>{chrome.account.sub}</p>
      </div>
    );
  }
  if (!chrome.children.length) return null;

  /** The line under a child's name is the one for the page being read. */
  const lineFor = (stats: ParentChrome["family"]["stats"]): [string, string] => {
    const own = page === "overview" ? stats.home : page === "attendance" ? stats.attendance : page === "fees" ? stats.fees : null;
    return own && own[0] ? own : stats.fallback;
  };
  const ink = (tone: string) =>
    tone === "negative" ? "#B23B3B" : tone === "attention" ? "#8A6410" : tone === "positive" ? "#17714F" : tone === "progress" ? "#2A5A96" : "#5C6B62";

  const chip = (
    key: string,
    initials: string,
    name: string,
    stats: ParentChrome["family"]["stats"],
    swatch: [string, string, string],
    needs: number,
    urgent: boolean,
    photo: string | null,
  ) => {
    const on = key === selected;
    const [line, tone] = lineFor(stats);
    return (
      <Link
        key={key}
        href={href(key) as Route}
        aria-current={on ? "true" : undefined}
        title={`${name}${needs ? ` · ${needs} ${needs === 1 ? "thing needs" : "things need"} you` : ""} · press ${order.indexOf(key)}`}
        className="flex min-w-0 max-w-[236px] flex-[0_1_auto] items-center gap-[8px] rounded-[9px] py-[4px] pl-[4px] pr-[13px] transition-[background,box-shadow] duration-150"
        style={on ? { background: "#0D2315", boxShadow: "0 6px 14px -8px rgba(13,35,21,0.6)" } : { background: "transparent" }}
      >
        <span className="relative flex-none">
          <span
            className="flex h-[28px] w-[28px] items-center justify-center overflow-hidden rounded-full border font-[family-name:var(--font-heading)] text-[11px] font-extrabold"
            style={{ background: swatch[0], color: swatch[1], borderColor: swatch[2] }}
          >
            {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : initials}
          </span>
          {needs ? (
            <span
              className="absolute -right-[5px] -top-[4px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-[4px] text-[11px] font-extrabold leading-none"
              style={{ background: urgent ? "#C93F3F" : "#E0A526", color: urgent ? "#fff" : "#0D2315", border: `1.5px solid ${on ? "#0D2315" : "#F2F7F4"}` }}
            >
              {needs}
            </span>
          ) : null}
        </span>
        <span className="hidden min-w-0 sm:block">
          <span className="block truncate text-[12px] font-bold leading-[1.25]" style={{ color: on ? "#fff" : "#0D2315" }}>{name}</span>
          {line ? (
            <span
              className="block truncate text-[11px] leading-[1.3]"
              style={{ color: on ? "rgba(255,255,255,0.76)" : ink(tone), fontWeight: on ? 500 : 600 }}
            >
              {line}
            </span>
          ) : null}
        </span>
      </Link>
    );
  };

  return (
    <>
      <div
        className="flex min-w-0 items-center gap-[3px] overflow-x-auto overflow-y-hidden rounded-[12px] border p-[3px]"
        style={{ background: "#F2F7F4", borderColor: "#E4EDE8", scrollbarWidth: "none" }}
      >
        {chip("all", "All", "Whole family", chrome.family.stats, ALL_SWATCH, chrome.family.needs, chrome.family.urgent, null)}
        {chrome.children.map((child) => chip(child.id, child.initials, child.first, child.stats, child.swatch, child.needs, child.urgent, child.photoUrl))}
      </div>
      <span
        title="Switch child from the keyboard: 0 for the whole family, 1 onwards for each child, [ and ] to step through. You stay on the same page."
        className="hidden flex-none cursor-help rounded-[6px] border border-b-2 bg-white px-[6px] py-[2px] text-[11px] font-bold whitespace-nowrap lg:inline-block"
        style={{ borderColor: "#DEE8E2", color: "#6B7A71" }}
      >
        0–{chrome.children.length}
      </span>
    </>
  );
}

/** The whole-family chip's own colour, distinct from any one child's. */
const ALL_SWATCH: [string, string, string] = ["#E6F2EC", "#12796A", "#CFE4DB"];

/** The parent pages that are about the parent, where the switcher gives way to their own name. */
const PARENT_ACCOUNT_PAGES = ["prefs", "account", "privacy", "sync"];

/**
 * The lesson running now, and the one after it.
 *
 * This is the student portal's whole top bar on the left: a pill that is lit
 * while a lesson is running and grey when none is, then the next lesson in
 * plain text. It is the question a student actually has at any moment of the
 * school day, and answering it here means they do not open the timetable to
 * find out.
 */
function NowPill({ chrome }: { chrome: StudentChrome }) {
  const live = chrome.live;
  const running = live?.tag === "Now";
  const swatch = running
    ? { bg: "#EBF1FA", bd: "#DCE7F5", dot: "#22A06B" }
    : { bg: "#F2F7F4", bd: "#E4EDE8", dot: "#5E6D64" };
  if (!live) return null;
  const tagInk = running ? "#2A5A96" : "#5F6E65";
  return (
    <>
      <Link
        href="/portals/student/timetable"
        className="flex min-w-0 max-w-[72%] flex-none items-center gap-[7px] rounded-full border py-[5px] pl-[10px] pr-[12px] transition-colors hover:border-[#BFDCD1]"
        style={{ background: swatch.bg, borderColor: swatch.bd }}
      >
        <span
          className="h-[7px] w-[7px] flex-none rounded-full"
          style={{ background: swatch.dot, boxShadow: running ? "0 0 0 3px rgba(34,160,107,0.18)" : undefined }}
        />
        <span className="flex-none text-[11px] font-extrabold uppercase tracking-[0.08em]" style={{ color: tagInk }}>
          {live.tag}
        </span>
        <span className="min-w-0 truncate text-[12px] font-semibold" style={{ color: "#0D2315" }}>
          {live.text}
        </span>
      </Link>
      {chrome.next ? (
        <span className="hidden min-w-0 flex-[1_1_auto] truncate text-[11px] md:block" style={{ color: "#5E6D64" }}>
          {chrome.next}
        </span>
      ) : null}
    </>
  );
}

/** Only the head of the school may send to every family at once. */
function canBroadcast(session: SessionUser) {
  return ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"].includes(session.role);
}

/**
 * Whether the work on this device is saved. The mockup keeps it in the top bar on every screen. It follows the browser's own
 * connectivity, and it counts what this device is actually holding to send: "All work saved" is only said when nothing is waiting, and
 * "kept on this device" only when something really is.
 */
function SyncPill({ href }: { href: string }) {
  const t = useTranslations("shell");
  const { online, queued: waiting } = useDeviceSync();
  /*
   * The pill counts what this device is holding rather than the school. The outbox is one way work is held;
   * an editor with marks typed into it and not yet saved is another, and it was not counted — so the pill
   * read "All work saved" at the moment leaving the page would have thrown the marks away.
   */
  const typing = useUnsavedHere();
  const held = waiting + (typing ? 1 : 0);

  const tone = held
    ? { bg: "#FBF3E4", fg: "#8A5A0B", dot: "#D08A12", bd: "#F1DFB8" }
    : online
      ? { bg: "#EAF6F0", fg: "#17714F", dot: "#22A06B", bd: "#CFE4DB" }
      : { bg: "#F4F6F5", fg: "#5A6862", dot: "#5E6D64", bd: "#E2E8E5" };

  return (
    <Link
      href={href as Route}
      title={t("syncStatus")}
      className="hidden flex-none items-center gap-[6px] whitespace-nowrap rounded-full border px-[12px] py-[6px] text-[11px] font-semibold lg:flex"
      style={{ background: tone.bg, borderColor: tone.bd, color: tone.fg }}
    >
      <span
        className="h-[6px] w-[6px] flex-none rounded-full"
        style={{ background: tone.dot }}
      />
      <span>{held ? (online ? t("waitingToSend", { count: held }) : t("offlineKept", { count: held })) : online ? t("allWorkSaved") : t("offlineClear")}</span>
    </Link>
  );
}

export function ProfileDropdown({
  session,
  schoolName,
  permissions,
  portalType,
  reviewQueueCount,
  onClose,
  onToggleTheme,
  currentThemeMode,
}: {
  session: SessionUser;
  schoolName?: string;
  permissions: string[];
  portalType: PortalType;
  reviewQueueCount?: number;
  onClose: () => void;
  onToggleTheme?: () => void;
  currentThemeMode?: "dark" | "light";
}) {
  const router = useRouter();
  const t = useTranslations("shell");
  const ui = useUiText();
  const isSuperAdmin = portalType === "super_admin";
  const memberships = useQuery({
    queryKey: ["memberships", "mine"],
    queryFn: ({ signal }) => apiJson(getUrl("/api/v1/memberships/mine"), signal, membershipsContract),
    enabled: !isSuperAdmin,
  });
  const schools = memberships.data ?? [];

  async function switchSchool(schoolId: string) {
    const csrf = document.cookie.split("; ").find((item) => item.startsWith("fr_csrf="))?.split("=")[1] ?? "";
    const response = await fetch(`/api/v1/memberships/switch/${schoolId}`, { method: "POST", credentials: "include", headers: { "x-csrf-token": csrf } });
    if (response.ok) window.location.assign("/");
  }

  const items = useMemo(
    () =>
      dropdownItemsFor(session, { reviewQueueCount }).filter(
        (item) => !item.permission || permissions.includes(item.permission),
      ),
    [permissions, session, reviewQueueCount],
  );

  async function handleAction(item: DropdownItem) {
    if (item.action === "logout") {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
      router.push("/login");
      router.refresh();
      return;
    }

    if (item.path) {
      router.push(item.path as Parameters<typeof router.push>[0]);
    }

    onClose();
  }

  if (!isSuperAdmin) {
    // The mockup's account menu: who you are in a tinted band, the account
    // pages, then sign-out with the reassurance that unsynced work is kept.
    return (
      <div className="w-[246px] overflow-hidden rounded-[13px] border border-[#DEE8E2] bg-(--color-bg-surface) shadow-[0_20px_44px_-18px_rgba(13,35,21,0.42)]">
        <div className="flex items-center gap-[10px] border-b border-[#EDF3EF] bg-[#F7FAF8] px-[14px] py-[13px]">
          <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-[#0D2315] font-(family-name:--font-heading) text-[11px] font-extrabold text-white">
            {initials(session.name)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-semibold text-[#0D2315]">
              {session.name}
            </p>
            <p className="truncate text-[11px] text-[#5E6D64]">
              {roleLabels[session.role]}
              {schoolName ? ` · ${schoolName}` : ""}
            </p>
          </div>
        </div>
        {session.impersonation ? (
          <div className="mx-[6px] mt-[6px] rounded-[9px] border border-(--color-warning) bg-(--color-warning-dim) px-[11px] py-[7px] text-[11px] font-semibold text-(--color-warning)">
            {t("impersonating")}
          </div>
        ) : null}
        {schools.length > 1 ? (
          <div className="border-b border-[#EDF3EF] p-[6px]">
            <p className="px-[11px] pb-[3px] pt-[4px] text-[11px] font-bold uppercase tracking-[0.06em] text-[#5f6e65]">{t("switchSchool")}</p>
            {schools.map((entry) => (
              <button key={entry.schoolId} type="button" disabled={entry.current} onClick={() => void switchSchool(entry.schoolId)} className="flex w-full items-center justify-between gap-2 rounded-[9px] px-[11px] py-[7px] text-left text-[12px] font-medium text-[#2A3B31] transition hover:bg-[#F1F8F4] disabled:cursor-default disabled:bg-[#F7FAF8]">
                <span className="min-w-0 truncate">{entry.schoolName}</span>
                <span className="flex-none text-[11px] text-[#5E6D64]">{entry.current ? t("hereNow") : entry.role.replaceAll("_", " ").toLowerCase()}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="p-[6px]">
          {items.map((item) => (
            <button
              key={`${item.label}-${item.path ?? item.action}`}
              type="button"
              onClick={() => handleAction(item)}
              className="flex w-full items-center gap-[9px] rounded-[9px] px-[11px] py-[8px] text-left text-[12px] font-medium text-[#2A3B31] transition hover:bg-[#F1F8F4]"
            >
              <Icon
                name={item.icon}
                className="h-[14px] w-[14px] flex-none text-[#5F6E65]"
              />
              <span className="min-w-0 flex-1 truncate">{ui(item.label)}</span>
            </button>
          ))}
          {onToggleTheme ? (
            <button
              type="button"
              onClick={() => {
                onToggleTheme();
                onClose();
              }}
              className="flex w-full items-center gap-[9px] rounded-[9px] px-[11px] py-[8px] text-left text-[12px] font-medium text-[#2A3B31] transition hover:bg-[#F1F8F4]"
            >
              {currentThemeMode === "dark" ? (
                <Sun className="h-[14px] w-[14px] flex-none text-[#5F6E65]" />
              ) : (
                <Moon className="h-[14px] w-[14px] flex-none text-[#5F6E65]" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {currentThemeMode === "dark" ? t("lightMode") : t("darkMode")}
              </span>
            </button>
          ) : null}
        </div>
        <div className="border-t border-[#EDF3EF] p-[6px]">
          <button
            type="button"
            onClick={() =>
              handleAction({
                label: "Sign out",
                icon: "LogOut",
                action: "logout",
                danger: true,
              })
            }
            className="flex w-full items-center gap-[9px] rounded-[9px] px-[11px] py-[8px] text-left text-[12px] font-semibold text-[#B23B3B] transition hover:bg-[#FDF3F3]"
          >
            <LogOut className="h-[14px] w-[14px] flex-none" strokeWidth={1.9} />
            <span>{t("signOut")}</span>
          </button>
          <p className="px-[11px] pb-[5px] pt-[2px] text-[11px] leading-[1.45] text-[#6B7A71]">
            {t("unsyncedSaved")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-72 overflow-hidden rounded-2xl border border-(--color-border-default) bg-(--color-bg-surface) shadow-(--shadow-lg)">
      <div className="border-b border-(--color-border-default) px-4 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] bg-[#0d2315] text-xs font-black text-white shadow-[0_10px_24px_-8px_rgba(13,35,21,0.4)]">
            {initials(session.name)}
          </div>

          <div className="min-w-0">
            <p className="truncate text-[0.84rem] font-semibold text-(--color-text-primary)">
              {session.name}
            </p>
            {isSuperAdmin ? (
              <p className="truncate text-[0.72rem] text-(--color-text-secondary)">
                {session.email}
              </p>
            ) : (
              <p className="truncate text-[0.72rem] text-(--color-text-secondary)">
                {roleLabels[session.role]}
              </p>
            )}
            {schoolName ? (
              <p className="truncate text-[0.72rem] text-(--color-text-muted)">
                {schoolName}
              </p>
            ) : null}
          </div>
        </div>
        {isSuperAdmin ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-(--color-bg-subtle) px-2.5 py-1 text-[0.66rem] font-bold text-(--color-text-secondary)">
              {roleLabels[session.role]}
            </span>
          </div>
        ) : null}
        {session.impersonation ? (
          <div className="mt-3 rounded-[12px] border border-(--color-warning) bg-(--color-warning-dim) px-3 py-2 text-[12px] font-semibold text-(--color-warning)">
            {t("impersonating")}
          </div>
        ) : null}
      </div>

      <div className="p-2">
        {items.map((item) => (
          <button
            key={`${item.label}-${item.path ?? item.action}`}
            type="button"
            onClick={() => handleAction(item)}
            className={cn(
              "flex w-full items-center gap-3 rounded-[12px] px-3 py-2.5 text-left transition",
              item.danger
                ? "text-danger hover:bg-(--color-danger-dim)"
                : "text-(--color-text-secondary) hover:bg-(--color-bg-subtle) hover:text-(--color-text-primary)",
            )}
          >
            <Icon
              name={item.icon}
              className={
                item.danger
                  ? "text-danger"
                  : "text-(--color-text-muted)"
              }
            />
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block text-[0.82rem] font-semibold",
                  item.danger
                    ? "text-danger"
                    : "text-(--color-text-primary)",
                )}
              >
                {ui(item.label)}
              </span>
              {item.note ? (
                <span className="mt-0.5 block truncate text-[0.68rem] font-normal text-(--color-text-muted)">
                  {ui(item.note)}
                </span>
              ) : null}
            </span>
            {typeof item.badge === "number" && item.badge > 0 ? (
              <span className="shrink-0 rounded-full bg-(--color-warning-dim) px-2 py-0.5 text-[0.66rem] font-bold text-(--color-warning)">
                {t("openCount", { count: item.badge })}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div className="border-t border-(--color-border-default) p-2">
        <button
          type="button"
          onClick={() =>
            handleAction({
              label: "Sign Out",
              icon: "LogOut",
              action: "logout",
              danger: true,
            })
          }
          className="flex w-full items-center gap-3 rounded-[12px] px-3 py-2.5 text-left text-[0.82rem] font-semibold text-danger transition hover:bg-(--color-danger-dim)"
        >
          <LogOut className="h-3.5 w-3.5 text-danger" />
          <span>{t("signOut")}</span>
        </button>
      </div>
    </div>
  );
}

export function Topbar({
  session,
  onOpenMobileSidebar,
  permissions = [],
  portalType = "school",
  schoolName,
  schoolSlug,
  currentSessionName,
  currentTermName,
  platformStats,
  onToggleTheme,
  currentThemeMode,
  studentChrome,
  parentChrome,
  hideOnPhone,
}: TopbarProps) {
  const t = useTranslations("shell");
  const hasPhoneBar = useHasPhoneBar();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  /* The platform keeps one clock, Lagos: every date and time in Back Admin is written on it, so the bar names it rather than the browser's own zone. */
  const timeZone = "Africa/Lagos";
  const compactSession = compactAcademicSession(currentSessionName);
  const academicContextLabel =
    currentTermName && compactSession
      ? `${currentTermName} ${compactSession}`
      : (currentTermName ?? compactSession ?? null);
  const schoolAddress = schoolSlug
    ? `${schoolSlug}.futurerealm.school`
    : "futurerealm.school";
  const contextTitle =
    portalType === "super_admin"
      ? "FutureRealm Platform Admin"
      : (schoolName ?? "School Admin");
  const contextMeta =
    portalType === "super_admin"
      ? [
          `${formatCount(platformStats?.totalSchools, "All")} schools`,
          `${formatCount(platformStats?.reviewQueueCount, "0")} open review cases`,
          timeZone,
        ]
      : [schoolAddress, academicContextLabel].filter(Boolean);
  /** The term, lifted out of the meta line into its own chip. */
  const termChipLabel =
    portalType === "super_admin" ? null : academicContextLabel;
  const isProduction = process.env.NODE_ENV === "production";

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <header className={cn("sticky top-0 z-30 w-full shrink-0 border-b border-(--color-border-default) bg-(--color-bg-surface)", hideOnPhone && "max-md:hidden")}>
      <div className="relative flex h-(--layout-topbar-height) items-center justify-between gap-4 overflow-visible px-4 md:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-[10px]">
          {/* A portal with a bar at the bottom of a phone navigates from
              there, so the burger would open a rail nobody needs. */}
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className={cn(chromeButton(), hasPhoneBar ? "hidden" : "md:hidden")}
            aria-label={t("toggleMenu")}
          >
            <Menu className="h-4 w-4" />
          </button>

          {/* A student already knows the school's name, its address and the
              term — all three are at the foot of their rail. What they ask is
              which lesson is running and what follows it, so the mockup gives
              the top bar over to that. */}
          {studentChrome ? <NowPill chrome={studentChrome} /> : null}

          {/* "Which child" belongs to the session, not to one screen: a parent
              who picks a child keeps that choice as they move around, so the
              switcher lives in the bar. */}
          {parentChrome ? <ParentSwitcher chrome={parentChrome} /> : null}

          {portalType === "super_admin" ? (
            <span className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#0d2315] text-[0.68rem] font-black text-white sm:flex">
              FR
            </span>
          ) : null}

          {studentChrome || parentChrome ? null : (
          <div className="min-w-[96px] max-w-[340px] flex-[0_1_auto]">
            <p
              className={cn(
                // Drawn as the heading it used to be (the page's own title is the h1): same face, same tightening.
                "truncate font-(family-name:--font-heading) tracking-[-0.02em] text-(--color-text-primary)",
                portalType === "super_admin"
                  ? "text-[14px] font-semibold leading-[1.22]"
                  : "font-(family-name:--font-heading) text-[13px] font-bold leading-tight",
              )}
            >
              {contextTitle}
            </p>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-medium leading-[1.3] text-(--color-text-muted)">
              {contextMeta
                .filter(
                  (item) =>
                    portalType === "super_admin" || item !== termChipLabel,
                )
                .map((item, index) => (
                  <span
                    key={item}
                    className="inline-flex min-w-0 items-center gap-1.5"
                  >
                    {index > 0 ? (
                      <span className="text-(--color-text-muted)">·</span>
                    ) : null}
                    <span className="truncate">{item}</span>
                  </span>
                ))}
            </div>
          </div>
          )}

          {/* The term is the one piece of context every screen is read against,
              so the mockup gives it its own chip rather than a meta clause. */}
          {portalType !== "super_admin" && termChipLabel && !studentChrome && !parentChrome ? (
            <>
              <span className="hidden h-[22px] w-px flex-none bg-[#E6EEE9] sm:block" />
              <span
                className="hidden flex-none items-center gap-1.5 rounded-full border px-[11px] py-[5px] sm:inline-flex"
                style={{ background: "#F4F0E7", borderColor: "#EBE1CC" }}
              >
                <CalendarDays
                  className="h-3 w-3"
                  style={{ color: "#8A6410" }}
                  strokeWidth={1.9}
                />
                <span
                  className="whitespace-nowrap text-[11px] font-semibold"
                  style={{ color: "#8A6410" }}
                >
                  {termChipLabel}
                </span>
              </span>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {portalType === "super_admin" ? (
            <div className="hidden items-center gap-2 lg:flex">
              <span className="inline-flex items-center gap-2 rounded-full border border-(--color-border-default) bg-(--color-success-dim) px-3 py-1.5 text-[12px] font-semibold leading-[1.2] text-(--color-success)">
                <span className="h-1.5 w-1.5 rounded-full bg-(--color-success)" />
                {isProduction ? "Production" : "Development"}
              </span>
              <Link
                href="/super-admin/schools?tab=approval-queue"
                className="relative inline-flex items-center gap-1.5 rounded-[9px] border border-(--color-border-default) px-[11px] py-[7px] text-[13px] font-semibold leading-[1.2] text-(--color-text-secondary) transition hover:border-(--color-border-strong) hover:text-(--color-text-primary)"
              >
                <BellRing className="h-3.5 w-3.5" />
                Alerts
                {platformStats?.reviewQueueCount ? (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[0.6rem] font-bold leading-none text-white">
                    {platformStats.reviewQueueCount > 99
                      ? "99+"
                      : platformStats.reviewQueueCount}
                  </span>
                ) : null}
              </Link>
            </div>
          ) : null}

          {portalType !== "super_admin" ? <SyncPill href={session.role === "PARENT" ? "/portals/parent/sync" : session.role === "STUDENT" ? "/portals/student/sync" : "/sync-support/sync"} /> : null}

          {portalType !== "super_admin" && canBroadcast(session) ? (
            <Link
              href="/communication-center/emergency"
              className="hidden flex-none items-center gap-[6px] rounded-[9px] border border-[#F0D3D3] bg-[#FDF3F3] px-[10px] py-[6.5px] transition hover:bg-[#FAE7E7] sm:flex"
              title={t("emergencyBroadcast")}
            >
              <Megaphone
                className="h-[13px] w-[13px] text-[#B23B3B]"
                strokeWidth={1.9}
              />
              <span className="whitespace-nowrap text-[11px] font-semibold text-[#B23B3B]">
                Emergency
              </span>
            </Link>
          ) : null}

          <NotificationBell session={session} portalType={portalType} />

          {portalType === "super_admin" && onToggleTheme ? (
            <button
              type="button"
              onClick={onToggleTheme}
              className={chromeButton()}
              aria-label={currentThemeMode === "dark" ? t("switchToLight") : t("switchToDark")}
              title={`Switch to ${currentThemeMode === "dark" ? "light" : "dark"} mode`}
            >
              {mounted && currentThemeMode === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          ) : null}

          {portalType === "super_admin" ? (
            <Link
              href="/super-admin/support"
              className={chromeButton()}
              aria-label={t("help")}
            >
              <HelpCircle className="h-4 w-4" />
            </Link>
          ) : null}

          <div className="mx-0.5 hidden h-6 w-px bg-[#E6EEE9] md:block" />

          <div ref={dropdownRef} className="relative">
            {portalType === "super_admin" ? (
              <button
                type="button"
                onClick={() => setDropdownOpen((value) => !value)}
                aria-expanded={dropdownOpen}
                className="flex items-center gap-1.5 rounded-full border border-(--color-border-default) py-1 pl-1 pr-2.5 transition hover:border-(--color-border-strong)"
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#0d2315] text-[0.6rem] font-black text-white">
                  {initials(session.name)}
                </span>
                <span className="hidden text-left leading-tight sm:block">
                  <span className="block truncate text-[0.76rem] font-semibold text-(--color-text-primary)">
                    {session.name}
                  </span>
                  <span className="block truncate text-[0.64rem] text-(--color-text-muted)">
                    {roleLabels[session.role]}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 text-(--color-text-muted) transition-transform duration-200",
                    dropdownOpen && "rotate-180",
                  )}
                />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDropdownOpen((value) => !value)}
                aria-expanded={dropdownOpen}
                className="flex items-center gap-2 rounded-full border border-[#DEE8E2] py-[3.5px] pl-1 pr-[10px] transition-[background,border-color] duration-150 hover:border-[#BFDCD1] hover:bg-[#F7FAF8]"
              >
                <span
                  className="flex h-[27px] w-[27px] flex-none items-center justify-center rounded-full font-(family-name:--font-heading) text-[11px] font-extrabold"
                  style={studentChrome || parentChrome ? { background: "#EBF1FA", color: "#2A5A96", border: "1px solid #C9DAF0" } : { background: "#0D2315", color: "#fff" }}
                >
                  {initials(session.name)}
                </span>
                <span className="hidden min-w-0 text-left sm:block">
                  <span className="block whitespace-nowrap text-[11px] font-semibold leading-tight text-(--color-text-primary)">
                    {session.name}
                  </span>
                  {/* A student's class is the half of "who they are" that
                      actually varies between two people with the same role. */}
                  <span className="block whitespace-nowrap text-[11px] leading-tight text-[#5E6D64]">
                    {studentChrome ? studentChrome.who.line : roleLabels[session.role]}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "h-3 w-3 flex-none text-[#6B7A71] transition-transform duration-200",
                    dropdownOpen && "rotate-180",
                  )}
                  strokeWidth={2.4}
                />
              </button>
            )}

            <DropdownShell open={dropdownOpen}>
              <ProfileDropdown
                session={session}
                portalType={portalType}
                reviewQueueCount={platformStats?.reviewQueueCount}
                schoolName={schoolName}
                permissions={permissions}
                onClose={() => setDropdownOpen(false)}
                onToggleTheme={onToggleTheme}
                currentThemeMode={currentThemeMode}
              />
            </DropdownShell>
          </div>
        </div>
      </div>
    </header>
  );
}
