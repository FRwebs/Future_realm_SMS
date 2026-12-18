"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { ChevronDown, FileText, HelpCircle, LogOut, PanelLeftClose, PanelLeftOpen, Search, Settings, User, X } from "lucide-react";

import { roleLabels } from "@/lib/auth/roles";
import type { ParentChrome } from "@/lib/api/parent-workspace";
import type { StudentChrome } from "@/lib/api/student-workspace";
import { dropdownItemsFor } from "@/components/layout/topbar";
import { SessionUser } from "@/lib/domain/types";
import type { PortalType } from "@/lib/navigation/registry";
import { getVisibleWorkflowNavGroups, teacherRailGroups, type TeacherRail } from "@/lib/navigation/workflows";
import { useUiText } from "@/hooks/use-ui-text";
import { cn } from "@/lib/utils/cn";

type SidebarProps = {
  session: SessionUser;
  permissions?: string[];
  collapsed: boolean;
  mobileOpen: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  portalType?: PortalType;
  theme?: "default" | "finance-dark" | "finance-light";
  navBadges?: Record<string, number | undefined>;
  /** A badge that needs its own colour, by item id — the mockup's amber "work to do", red once any of it is late. */
  navBadgeTones?: Record<string, "warning" | "danger" | undefined>;
  studentChrome?: StudentChrome | null;
  parentChrome?: ParentChrome | null;
  hiddenNavIds?: string[];
  /** The teaching workspace's rail, when the signed-in person is a teacher. */
  teacherRail?: TeacherRail | null;
};

function normalizePath(path: string) {
  return path.replace(/\/+$/, "") || "/";
}

function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function SidebarContent({
  session,
  permissions,
  collapsed,
  pathname,
  onToggleCollapse,
  onCloseMobile,
  portalType = "school",
  isMobile = false,
  navBadges,
  navBadgeTones,
  studentChrome,
  parentChrome,
  hiddenNavIds,
  teacherRail,
}: {
  session: SessionUser;
  permissions?: string[];
  collapsed: boolean;
  pathname: string;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  portalType?: PortalType;
  isMobile?: boolean;
  navBadges?: Record<string, number | undefined>;
  /** A badge that needs its own colour, by item id — the mockup's amber "work to do", red once any of it is late. */
  navBadgeTones?: Record<string, "warning" | "danger" | undefined>;
  studentChrome?: StudentChrome | null;
  parentChrome?: ParentChrome | null;
  hiddenNavIds?: string[];
  teacherRail?: TeacherRail | null;
}) {
  const router = useRouter();
  /** Modules already asked for on this visit, so running a pointer down the rail costs one each. */
  const asked = useRef<Set<string>>(new Set());
  const warm = (href: string) => {
    if (asked.current.has(href)) return;
    asked.current.add(href);
    router.prefetch(href as Route);
  };
  const [search, setSearch] = useState("");
  const [tooltip, setTooltip] = useState<{ label: string; top: number; left: number } | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const profilePath = dropdownItemsFor(session)[0]?.path ?? "/dashboard";

  const t = useTranslations("shell");
  const ui = useUiText();
  /**
   * A family portal's search looks through this parent's or student's own pages and nothing else.
   *
   * No child and no member of staff is searchable from here — the people lists below are asked for
   * only on a school portal — so a box that offered them was promising a search that never ran.
   */
  const family = Boolean(parentChrome || studentChrome);
  const untranslatedGroups =
    teacherRail && portalType === "school"
      ? teacherRailGroups(teacherRail, navBadges)
      : getVisibleWorkflowNavGroups(session.role, permissions, portalType, hiddenNavIds);
  // Titles and entries are named in English where they are defined; they are put into the person's language here, so searching the
  // sidebar searches what is on screen.
  const visibleGroups = untranslatedGroups.map((group) => ({ ...group, title: ui(group.title), items: group.items.map((item) => ({ ...item, label: ui(item.label) })) }));

  const normalizedPath = normalizePath(pathname);

  const allNavHrefs = visibleGroups
    .flatMap((group) => group.items)
    .map((item) => normalizePath(item.href));

  const bestMatch =
    allNavHrefs
      .filter((href) => {
        if (normalizedPath === href) return true;
        // A single-segment href (e.g. the portal root "/super-admin") is a prefix of
        // every nested route, including ones with no dedicated nav item (like Profile).
        // Only exact matches count for it — deeper hrefs can still prefix-match normally.
        if (href.split("/").filter(Boolean).length <= 1) return false;
        return normalizedPath.startsWith(`${href}/`);
      })
      .sort((a, b) => b.length - a.length)[0] ?? null;

  const query = search.trim().toLowerCase();
  const filteredGroups = useMemo(() => {
    if (!query) return visibleGroups;
    return visibleGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.label.toLowerCase().includes(query)),
      }))
      .filter((group) => group.items.length > 0);
  }, [query, visibleGroups]);

  // A person, too: the office, and a teacher, looks a child or a colleague up while somebody waits. Only what this person may open is asked for, and a
  // refusal simply finds nothing.
  const [people, setPeople] = useState<{ for: string; items: Array<{ id: string; name: string; detail: string; href: string }> }>({ for: "", items: [] });
  useEffect(() => {
    if ((portalType !== "school" && portalType !== "super_admin") || query.length < 2) return;
    const controller = new AbortController();
    const ask = async (url: string, to: (id: string) => string) => {
      const response = await fetch(`${url}?q=${encodeURIComponent(query)}`, { credentials: "include", signal: controller.signal });
      if (!response.ok) return [];
      const body = (await response.json()) as { data?: Array<{ id: string; name: string; detail: string }> };
      return (body.data ?? []).map((item) => ({ ...item, href: to(item.id) }));
    };
    // The back office looks up schools and people by name, the way the school portal looks up children and staff.
    const askBackOffice = async <Row,>(url: string, toItem: (row: Row) => { id: string; name: string; detail: string; href: string }) => {
      const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}search=${encodeURIComponent(query)}&limit=5`, { credentials: "include", signal: controller.signal });
      if (!response.ok) return [];
      const body = (await response.json()) as { data?: Row[] };
      return (body.data ?? []).map(toItem);
    };
    const timer = window.setTimeout(() => {
      // Each list is asked for on its own: a refusal or a slow answer from one must not hide what the other found.
      const lists = portalType === "super_admin"
        ? [
            askBackOffice<{ id: string; name: string; city?: string; state?: string; ownerName?: string }>("/api/super-admin/schools", (row) => ({ id: row.id, name: row.name, detail: ["School", [row.city, row.state].filter(Boolean).join(", ")].filter(Boolean).join(" · "), href: `/super-admin/schools/${row.id}` })),
            askBackOffice<{ id: string; name: string; email: string; role: string; schoolName: string }>("/api/super-admin/users", (row) => ({ id: row.id, name: row.name, detail: `${row.role.replaceAll("_", " ").toLowerCase()} · ${row.schoolName} · ${row.email}`, href: `/super-admin/users/${row.id}` }))
          ]
        : [ask("/api/v1/student-records/search", (id) => `/student-records/registry/${id}`), ask("/api/v1/staff-access/search", (id) => `/staff-access/directory/${id}`)];
      void Promise.allSettled(lists)
        .then((answers) => {
          if (controller.signal.aborted) return;
          setPeople({ for: query, items: answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : [])) });
        });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, portalType]);
  const found = query.length >= 2 && people.for === query ? people.items : [];
  // Until the people lists have answered, "nothing matches" is not yet true: saying it while the question is still out is what made a child
  // look unsearchable.
  const asking = (portalType === "school" || portalType === "super_admin") && query.length >= 2 && people.for !== query;

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
      router.push("/login");
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  }

  useEffect(() => {
    if (!accountMenuOpen) return;

    function handleOutsideClick(event: MouseEvent) {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [accountMenuOpen]);

  return (
    <div
      className={cn(
        "flex h-full flex-col bg-[#0d2315] font-(--font-body) text-white",
        collapsed && !isMobile ? "overflow-visible" : "overflow-hidden",
      )}
    >
      <div
        className={cn(
          "border-b border-transparent",
          collapsed ? "px-3 py-4" : "px-5 pb-4 pt-5",
        )}
      >
        {collapsed && !isMobile ? (
          <div className="flex flex-col items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-white font-(--font-heading) text-[12px] font-black text-[#0d2315] shadow-[0_8px_18px_-10px_rgba(0,0,0,0.7)]">
              FR
            </div>

            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={t("expandSidebar")}
              className="inline-flex h-9 w-9 items-center justify-center rounded-[9px] border border-[rgba(255,255,255,0.16)] bg-[rgba(255,255,255,0.08)] text-[rgba(255,255,255,0.7)] transition hover:bg-[rgba(255,255,255,0.14)] hover:text-white"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate font-(--font-heading) text-[18px] font-extrabold leading-none text-white">
                FutureRealm
              </p>
            </div>

            <div className="flex items-center gap-2">
              {!isMobile && (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  aria-label={t("collapseSidebar")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[9px] border border-[rgba(255,255,255,0.16)] bg-[rgba(255,255,255,0.08)] text-[rgba(255,255,255,0.7)] transition hover:bg-[rgba(255,255,255,0.14)] hover:text-white"
                >
                  <PanelLeftClose className="h-4 w-4" />
                </button>
              )}

              {isMobile && (
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label={t("closeMobileSidebar")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[9px] border border-[rgba(255,255,255,0.16)] bg-[rgba(255,255,255,0.08)] text-[rgba(255,255,255,0.7)] transition hover:bg-[rgba(255,255,255,0.14)] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="px-4 pb-[14px] pt-0">
          <label className="flex items-center gap-[9px] rounded-[11px] border border-[rgba(255,255,255,0.13)] bg-[rgba(255,255,255,0.09)] px-[11px] py-[9px] focus-within:border-[rgba(255,255,255,0.55)]">
            <Search className="h-[15px] w-[15px] shrink-0 text-[rgba(255,255,255,0.6)]" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={portalType === "super_admin" ? t("searchEverything") : family ? ui("Search your pages") : t("searchStudentsStaff")}
              className="min-w-0 flex-1 bg-transparent text-[13px] leading-[1.2] text-white placeholder:text-[rgba(255,255,255,0.55)] outline-hidden"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label={t("clearSearch")}
                className="shrink-0 text-[rgba(255,255,255,0.55)] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <span className="shrink-0 rounded-[5px] border border-[rgba(255,255,255,0.2)] px-[5px] py-px text-[11px] font-semibold leading-[1.2] text-[rgba(255,255,255,0.66)]">
                ⌘K
              </span>
            )}
          </label>
        </div>
      )}

      <div className="relative min-h-0 flex-1 pb-2">
        <div className="pointer-events-none absolute inset-x-3 top-2 z-10 h-6 bg-linear-to-b from-[#0d2315] to-transparent" />
        <div className="pointer-events-none absolute inset-x-3 bottom-2 z-10 h-6 bg-linear-to-t from-[#0d2315] to-transparent" />

        {/*
          Padding lives on <nav> itself (not the wrapping div above) so the active item's
          left-edge "bump" — positioned at -left-3, intentionally poking out past the nav
          item into the dark sidebar background — lands inside nav's own padding-box.
          overflow-y-auto forces overflow-x:auto too (CSS default when only one axis is
          set), which clips anything outside the padding-box; put the padding on a
          different element than the scroll container and the bump gets clipped.
        */}
        <nav
          className={cn(
            "sidebar-scroll h-full",
            // A flat rail (a teacher's) has no section title to sit under the top fade, so its first item needs the room instead.
            !filteredGroups[0]?.title && "pt-[14px]",
            collapsed && !isMobile
              ? "overflow-x-visible overflow-y-auto px-1.5"
              : "overflow-y-auto px-3",
          )}
        >
          <div className="grid gap-0 pb-3">
            {filteredGroups.map((group) => (
              <section key={group.title} className="grid gap-0">
                {!collapsed && group.title && (
                  <div className="px-[9px] pb-[5px] pt-[11px]">
                    <p className="text-[11px] font-bold uppercase leading-[1.2] tracking-widest text-[rgba(255,255,255,0.62)]">
                      {group.title}
                    </p>
                  </div>
                )}

                <div className="grid gap-[1.5px]">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const normalizedHref = normalizePath(item.href);
                    const active = bestMatch === normalizedHref;
                    /* Only a count the server sent: a placeholder number would read as live work that is not there. */
                    const badgeValue = navBadges?.[item.id] ?? item.badge;
                    const badgeTone = navBadgeTones?.[item.id];

                    return (
                      <div
                        key={item.href}
                        className="group/item relative"
                        onMouseEnter={
                          collapsed && !isMobile
                            ? (event) => {
                                const rect = event.currentTarget.getBoundingClientRect();
                                setTooltip({ label: item.label, top: rect.top + rect.height / 2, left: rect.right + 12 });
                              }
                            : undefined
                        }
                        onMouseLeave={collapsed && !isMobile ? () => setTooltip(null) : undefined}
                      >
                        <Link
                          href={item.href}
                          onClick={isMobile ? onCloseMobile : undefined}
                          // Fetch the module the moment the pointer or the keyboard reaches it, so
                          // the page is usually in hand before it is clicked. Once per rail per visit.
                          onMouseEnter={() => warm(item.href)}
                          onFocus={() => warm(item.href)}
                          className={cn(
                            // The module you are on is a solid white pill with ink
                            // text — the only white surface in the rail.
                            "group relative flex items-center rounded-full text-[12px] leading-[1.2] transition-[background,color] duration-150",
                            collapsed
                              ? "mx-auto h-11 w-11 justify-center p-0"
                              : "gap-[9px] px-[11px] py-[7.5px]",
                            active
                              ? "bg-white font-semibold text-[#0d2315]"
                              : "font-medium text-[rgba(255,255,255,0.72)] hover:bg-[rgba(255,255,255,0.08)] hover:text-white",
                          )}
                        >
                          {item.iconPath ? (
                            <svg
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={1.7}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                              className={cn(
                                "relative z-1 shrink-0",
                                collapsed ? "h-[18px] w-[18px]" : "h-[15.5px] w-[15.5px]",
                              )}
                            >
                              <path d={item.iconPath} />
                            </svg>
                          ) : (
                            <Icon
                              className={cn(
                                "relative z-1 shrink-0",
                                collapsed ? "h-[18px] w-[18px]" : "h-[15.5px] w-[15.5px]",
                              )}
                              strokeWidth={1.7}
                            />
                          )}

                          {!collapsed && (
                            <span className="relative z-1 flex-1 truncate">
                              {item.label}
                            </span>
                          )}

                          {!collapsed && badgeValue ? (
                            <span
                              className={cn(
                                "relative z-1 shrink-0 rounded-full px-[6px] py-[1.5px] text-[11px] font-bold leading-[1.2] text-white",
                                badgeTone === "danger"
                                  ? "bg-[#C93F3F]"
                                  : badgeTone === "warning"
                                    ? "bg-[#E0A526] text-[#0d2315]"
                                    : active
                                      ? "bg-[#0d2315]"
                                      : "bg-[rgba(255,255,255,0.16)]",
                              )}
                            >
                              {badgeValue}
                            </span>
                          ) : null}

                          {/* An unresolved problem in that module. It drops away
                              once you are on the page, where the problem itself
                              is visible. */}
                          {!collapsed && item.dot && !active ? (
                            <span
                              title={t("unresolvedProblem")}
                              className="relative z-1 h-[6px] w-[6px] shrink-0 rounded-full bg-[#D99A0B]"
                            />
                          ) : null}
                        </Link>

                      </div>
                    );
                  })}
                </div>
              </section>
            ))}

            {collapsed && !isMobile && tooltip
              ? createPortal(
                  <div
                    className="pointer-events-none fixed z-(--z-dropdown) -translate-y-1/2"
                    style={{ top: tooltip.top, left: tooltip.left }}
                  >
                    <div className="relative whitespace-nowrap rounded-xl border border-(--color-border-default) bg-(--color-bg-surface) px-3 py-2 text-xs font-medium text-(--color-text-primary) shadow-[0_12px_24px_rgba(15,23,42,0.08)]">
                      {tooltip.label}
                      <span className="absolute left-0 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border-b border-l border-(--color-border-default) bg-(--color-bg-surface)" />
                    </div>
                  </div>,
                  document.body,
                )
              : null}

            {found.length ? (
              <ul className="mt-2 px-1" aria-label="People">
                {found.map((person) => (
                  <li key={person.href}>
                    <Link href={person.href as Route} onClick={() => setSearch("")} className="block rounded-xl px-2 py-[7px] hover:bg-[rgba(255,255,255,0.08)]">
                      <span className="block text-[13px] font-semibold text-white">{person.name}</span>
                      <span className="block text-[11px] text-[rgba(255,255,255,0.55)]">{person.detail}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}

            {query && filteredGroups.length === 0 && !found.length && !asking ? (
              <p className="px-3 text-[13px] text-[rgba(255,255,255,0.5)]">{family ? ui("No page of yours matches what you typed.") : t("noPagesMatch", { query: search })}</p>
            ) : null}
          </div>
        </nav>
      </div>

      {portalType === "super_admin" && !collapsed ? (
        <div className="flex items-center gap-1 border-t border-[rgba(255,255,255,0.13)] px-4 py-2.5">
          <Link
            href="/super-admin/standards"
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-[9px] px-2 py-[7px] text-[12px] font-semibold leading-[1.2] transition hover:bg-[rgba(255,255,255,0.09)] hover:text-white",
              normalizedPath === "/super-admin/standards" ? "bg-[rgba(255,255,255,0.14)] text-white" : "text-[rgba(255,255,255,0.6)]",
            )}
          >
            <FileText className="h-[15px] w-[15px] shrink-0" />
            {t("docs")}
          </Link>
          <Link
            href="/super-admin/settings"
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-[9px] px-2 py-[7px] text-[12px] font-semibold leading-[1.2] transition hover:bg-[rgba(255,255,255,0.09)] hover:text-white",
              normalizedPath === "/super-admin/settings" ? "bg-[rgba(255,255,255,0.14)] text-white" : "text-[rgba(255,255,255,0.6)]",
            )}
          >
            <Settings className="h-[15px] w-[15px] shrink-0" />
            {ui("Settings")}
          </Link>
          <Link
            href="/super-admin/help"
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-[9px] px-2 py-[7px] text-[12px] font-semibold leading-[1.2] transition hover:bg-[rgba(255,255,255,0.09)] hover:text-white",
              normalizedPath === "/super-admin/help" ? "bg-[rgba(255,255,255,0.14)] text-white" : "text-[rgba(255,255,255,0.6)]",
            )}
          >
            <HelpCircle className="h-[15px] w-[15px] shrink-0" />
            {t("help")}
          </Link>
        </div>
      ) : null}

      {/* A student's rail ends with their school, not with themselves — who
          they are is already the chip in the top corner, and what they need
          reminding of is which term it is and who their form master is. */}
      {studentChrome && !collapsed ? (
        <div className="border-t px-[13px] pb-[14px] pt-[11px]" style={{ borderColor: "rgba(255,255,255,0.1)" }}>
          <p className="mb-[7px] text-[11px] font-bold uppercase tracking-widest" style={{ color: "rgba(255,255,255,0.55)" }}>
            {t("yourSchool")}
          </p>
          <p className="truncate text-[11px] font-semibold text-white">{studentChrome.school.name}</p>
          <p className="mt-[2px] truncate text-[11px] font-semibold" style={{ color: "#3EE08A" }}>{studentChrome.school.term}</p>
          <p className="mt-[2px] truncate text-[11px]" style={{ color: "rgba(255,255,255,0.6)" }}>{studentChrome.school.formMaster}</p>
        </div>
      ) : null}

      {/* A parent's rail ends with the school office. They know who they are;
          what they reach for is the school's phone number. */}
      {parentChrome && !collapsed ? (
        <div className="border-t px-[13px] pb-[14px] pt-[11px]" style={{ borderColor: "rgba(255,255,255,0.1)" }}>
          <p className="mb-[7px] text-[11px] font-bold uppercase tracking-[0.1em]" style={{ color: "rgba(255,255,255,0.55)" }}>
            School office
          </p>
          <p className="truncate text-[11px] font-semibold text-white">{parentChrome.office.name}</p>
          <p className="mt-[2px] truncate text-[11px] font-semibold" style={{ color: "#3EE08A" }}>{parentChrome.office.term}</p>
          <p className="mt-[2px] truncate text-[11px]" style={{ color: "rgba(255,255,255,0.6)" }} title={parentChrome.office.line}>{parentChrome.office.line}</p>
        </div>
      ) : null}

      {studentChrome || parentChrome ? null : (
      <div ref={accountMenuRef} className="relative border-t border-[rgba(255,255,255,0.13)] px-4 py-3.5">
        {accountMenuOpen && (
          <div
            className={cn(
              "absolute bottom-[calc(100%+8px)] z-50 w-[calc(100%-2rem)] overflow-hidden rounded-[14px] border border-(--color-border-strong) bg-(--color-bg-overlay) shadow-(--shadow-lg)",
              collapsed && !isMobile ? "left-[calc(100%+8px)] bottom-0 w-56" : "left-4",
            )}
          >
            <div className="border-b border-(--color-border-default) px-4 py-3.5">
              <p className="truncate text-[13px] font-semibold text-(--color-text-primary)">{session.name}</p>
              <p className="truncate text-[11px] text-(--color-text-secondary)">{roleLabels[session.role]}</p>
            </div>
            <div className="py-1.5">
              <Link
                href={profilePath as never}
                onClick={() => {
                  setAccountMenuOpen(false);
                  if (isMobile) onCloseMobile();
                }}
                className="mx-2 flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[13px] text-(--color-text-secondary) transition hover:bg-(--color-bg-subtle) hover:text-(--color-text-primary)"
              >
                <User className="h-4 w-4 text-(--color-text-muted)" />
                {ui("My Profile")}
              </Link>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={signingOut}
                className="mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[13px] transition disabled:opacity-60"
                style={{ color: "var(--color-danger)" }}
              >
                <LogOut className="h-4 w-4" />
                {signingOut ? t("signingOut") : t("signOut")}
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setAccountMenuOpen((value) => !value)}
          aria-haspopup="menu"
          aria-expanded={accountMenuOpen}
          className={cn(
            "flex w-full items-center gap-[10px] rounded-[11px] transition",
            collapsed && !isMobile ? "justify-center p-1.5" : "px-1 py-1 hover:bg-[rgba(255,255,255,0.06)]",
          )}
        >
          <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[11px] bg-white text-[13px] font-bold font-(--font-heading) text-[#0d2315]">
            {initials(session.name)}
          </span>
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-[13px] font-semibold leading-[1.2] text-white">{session.name}</span>
                <span className="block truncate text-[11px] leading-[1.3] text-[rgba(255,255,255,0.62)]">{roleLabels[session.role]}</span>
              </span>
              <ChevronDown className={cn("h-[15px] w-[15px] shrink-0 text-[rgba(255,255,255,0.55)] transition-transform", accountMenuOpen ? "rotate-0" : "-rotate-90")} />
            </>
          )}
        </button>
      </div>
      )}
    </div>
  );
}

export function Sidebar({
  session,
  permissions = [],
  collapsed,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  portalType = "school",
  navBadges,
  navBadgeTones,
  studentChrome,
  parentChrome,
  hiddenNavIds,
  teacherRail,
}: SidebarProps) {
  const pathname = usePathname();

  return (
    <>
      <aside
        className={cn(
          "sticky top-0 z-40 hidden h-screen shrink-0 p-0 transition-all duration-200 md:block",
          "bg-[#0d2315]",
          collapsed
            ? "w-(--layout-sidebar-collapsed) min-w-(--layout-sidebar-collapsed)"
            : "w-(--layout-sidebar-width) min-w-(--layout-sidebar-width)",
        )}
      >
        <SidebarContent
          session={session}
          permissions={permissions}
          collapsed={collapsed}
          pathname={pathname}
          onToggleCollapse={onToggleCollapse}
          onCloseMobile={onCloseMobile}
          portalType={portalType}
          navBadges={navBadges}
          navBadgeTones={navBadgeTones}
          studentChrome={studentChrome}
          parentChrome={parentChrome}
          hiddenNavIds={hiddenNavIds}
          teacherRail={teacherRail}
        />
      </aside>

      {mobileOpen && (
        <aside className="fixed inset-y-0 left-0 z-50 w-(--layout-sidebar-width) max-w-[calc(100vw-1rem)] bg-[#0d2315] md:hidden">
          <SidebarContent
            session={session}
            permissions={permissions}
            collapsed={false}
            pathname={pathname}
            onToggleCollapse={onToggleCollapse}
            onCloseMobile={onCloseMobile}
            portalType={portalType}
            navBadges={navBadges}
            navBadgeTones={navBadgeTones}
            studentChrome={studentChrome}
            parentChrome={parentChrome}
            hiddenNavIds={hiddenNavIds}
            teacherRail={teacherRail}
            isMobile
          />
        </aside>
      )}
    </>
  );
}
