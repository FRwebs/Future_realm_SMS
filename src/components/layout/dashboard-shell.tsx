"use client";

import { PortalProvider } from "@/components/layout/portal-context";
import { cn } from "@/lib/utils/cn";
import { IdleSignOut } from "@/components/layout/idle-sign-out";
import { OutboxSync } from "@/components/layout/outbox-sync";
import { PageLoadBeacon } from "@/components/layout/page-load-beacon";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

import { PermissionProvider } from "@/components/auth/permission-provider";
import { ImpersonationBanner } from "@/components/layout/impersonation-banner";
import { PhoneKindProvider, PhoneShellProvider } from "@/components/layout/phone-shell";
import { PhoneParentBar, PhoneParentChips } from "@/components/layout/phone-parent-bar";
import { PhonePortalBar } from "@/components/layout/phone-portal-bar";
import { roleLabels } from "@/lib/auth/roles";
import { PhoneTeacherBar } from "@/components/layout/phone-teacher-bar";
import { PortalTabBar } from "@/components/layout/portal-tab-bar";
import type { TabBarItem } from "@/components/layout/portal-tab-bar";
import { PlatformNotices } from "@/components/layout/platform-notices";
import { ReadOnlyProvider } from "@/components/layout/read-only";
import type { ParentChrome } from "@/lib/api/parent-workspace";
import type { StudentChrome } from "@/lib/api/student-workspace";
import { NavigationNoticeListener } from "@/components/layout/navigation-notice-listener";
import { useTheme } from "@/components/theme/theme-provider";
import type { PlatformSyncView, SessionUser } from "@/lib/domain/types";
import { getDefaultPathForRole } from "@/lib/auth/roles";
import type { PortalType } from "@/lib/navigation/registry";
import type { TeacherRail } from "@/lib/navigation/workflows";
import { canAccessPathWithPermissions, isUnknownModuleAddress } from "@/lib/navigation/registry";

import { Sidebar } from "@/components/layout/sidebar";
import { Topbar } from "@/components/layout/topbar";
import { KeepUnsavedWork } from "@/components/layout/keep-unsaved-work";
import { OpenAtTheTop } from "@/components/layout/open-at-the-top";

/**
 * The name to greet somebody by.
 *
 * An administrator's account is sometimes the school itself rather than a person — the owner of
 * Living Academy is on file as "Living Academy", and the first word of that is "Living", so the
 * phone greeted them "Good morning, Living" (MO-032). A name that is the school's own, or that
 * starts with it, is not a person's name, so the greeting drops it rather than inventing one.
 * Honorifics go the same way a teacher's greeting already drops them: "Dr Ngozi Eze" is Ngozi.
 */
const HONORIFIC = /^(mr|mrs|ms|miss|dr|prof|engr|chief|rev|pastor|alhaji|alhaja|sir|madam)\.?$/i;
export function givenName(name: string, schoolName?: string): string {
  const tidy = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  const whole = tidy(name);
  const school = schoolName ? tidy(schoolName) : "";
  if (school && (whole === school || whole.startsWith(`${school} `) || school.startsWith(`${whole} `))) return "";
  return name.split(/\s+/).filter(Boolean).find((word) => !HONORIFIC.test(word)) ?? name;
}

export function DashboardShell({
  session,
  permissions = [],
  portalType = "school",
  schoolName,
  schoolSlug,
  currentSessionName,
  currentTermName,
  platformStats,
  navBadges,
  navBadgeTones,
  studentChrome,
  parentChrome,
  phoneTabs,
  adminPhone,
  homePath,
  viewOnly,
  hiddenNavIds,
  platformSync,
  teacherRail,
  children,
}: {
  session: SessionUser;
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
  navBadges?: Record<string, number | undefined>;
  navBadgeTones?: Record<string, "warning" | "danger" | undefined>;
  /** The student portal's own chrome: the lesson running now, and the school block at the foot of the rail. */
  studentChrome?: StudentChrome | null;
  /** The parent portal's own chrome: the child switcher in the bar, the school office at the foot of the rail. */
  parentChrome?: ParentChrome | null;
  /** Which parent pages this school shows, for the phone's bottom bar. */
  /** The bottom bar on a phone: which items, and which four get their own tab. */
  phoneTabs?: { items: TabBarItem[]; primaryIds: string[]; label: string; sections?: Array<{ title: string; ids: string[] }> } | null;
  /** True when this is an administrator's own portal, which has its own phone design. */
  adminPhone?: boolean;
  /** Where a refused page sends this person, when their role's usual first page is not theirs: someone limited to a department or campus. */
  homePath?: string;
  /** Why this person may change nothing but their own account, when that is so. Forms and save buttons are withheld as in a read-only school. */
  viewOnly?: string;
  hiddenNavIds?: string[];
  /** What the Back Office has decided for this school: read-only state, modules switched off, announcements, maintenance. */
  platformSync?: PlatformSyncView | null;
  /** The teaching workspace's rail, when the signed-in person is a teacher. */
  teacherRail?: TeacherRail | null;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const pathname = usePathname();
  const router = useRouter();
  const { theme: activeTheme, toggleTheme } = useTheme();
  // A wrong address is left to say "page not found"; only a real page somebody may not open is a refusal.
  const canOpenRoute = isUnknownModuleAddress(pathname) || canAccessPathWithPermissions(session.role, pathname, permissions);
  const theme = activeTheme === "light" ? "finance-light" : "finance-dark";

  // A module the Back Office has switched off is gone for everyone, so say that, rather than "not authorised".
  const switchedOff = platformSync?.switchedOff.find((module) => pathname === `/${module.slug}` || pathname.startsWith(`/${module.slug}/`));

  useEffect(() => {
    if (!canOpenRoute && portalType === "school") {
      const notice = switchedOff ? `module-off&module=${encodeURIComponent(switchedOff.name)}&scope=${switchedOff.scope}` : "not-authorized";
      // Their own first page, so a refusal never sends them to another refusal. Arriving at the usual landing page is not worth a notice.
      const usual = getDefaultPathForRole(session.role);
      router.replace((homePath ? (pathname === usual ? homePath : `${homePath}?notice=${notice}&from=${encodeURIComponent(pathname)}`) : `${usual}?notice=${notice}&from=${encodeURIComponent(pathname)}`) as never);
    }
  }, [canOpenRoute, homePath, pathname, portalType, router, session.role, switchedOff]);

  if (!canOpenRoute && portalType === "super_admin") {
    return (
      <div className="mx-auto flex min-h-[60vh] w-full max-w-5xl items-center justify-center">
        <section className="w-full">
          <div className="surface-hero p-8 md:p-10">
            <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-(--color-text-accent)">
              Permission Check
            </p>
            <h1 className="mt-3 text-[28px] font-extrabold tracking-tight text-(--color-text-primary) md:text-[32px]">
              Super Admin permission required
            </h1>
            <p className="mt-3 max-w-2xl text-[14px] leading-7 text-(--color-text-secondary)">
              Your internal platform role can sign in, but it cannot open this Super Admin section.
            </p>
          </div>
        </section>
      </div>
    );
  }

  if (!canOpenRoute) return null;

  // The platform's messages to a school are written for whoever runs it. A parent or a student gets only what reaches them (downtime) — on a laptop and on a phone alike.
  const noticesForStaff = session.role !== "STUDENT" && session.role !== "PARENT";

  return (
    <PortalProvider value={portalType}>
    <ReadOnlyProvider value={portalType === "school" ? viewOnly ?? platformSync?.readOnly?.reason ?? null : null}>
    <PermissionProvider permissions={permissions}>
    <PhoneShellProvider value={Boolean(phoneTabs?.items.length)}>
    <PhoneKindProvider value={phoneTabs?.items.length ? (parentChrome ? "parent" : studentChrome ? "student" : adminPhone ? "admin" : teacherRail ? "teacher" : null) : null}>
      <div
        data-shell-theme={theme}
        data-phone-skin={phoneTabs?.items.length ? "on" : undefined}
        /*
         * The whole frame has a width, and the page it sits on shows past it.
         *
         * Only the page body used to be capped, so on a wide screen the top bar and the notices
         * ran the full width while the panels under them stopped at 1,480px and were centred in
         * what was left — which opened a hole between the sidebar and the content and left the
         * header floating over nothing. Capping the frame instead keeps the rail against the
         * content it belongs to and centres the application as one thing. Under the cap nothing
         * moves: a laptop is narrower than this and still fills it edge to edge.
         */
        className="finance-shell mx-auto flex h-screen w-full max-w-(--app-frame) overflow-hidden"
      >
        {mobileSidebarOpen && (
          <button
            type="button"
            aria-label="Close sidebar overlay"
            onClick={() => setMobileSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-md md:hidden"
          />
        )}

        <Sidebar
          session={session}
          permissions={permissions}
          collapsed={collapsed}
          mobileOpen={mobileSidebarOpen}
          onToggleCollapse={() => setCollapsed((prev) => !prev)}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          portalType={portalType}
          theme={theme}
          navBadges={navBadges}
          navBadgeTones={navBadgeTones}
          studentChrome={studentChrome}
          parentChrome={parentChrome}
          hiddenNavIds={hiddenNavIds}
          teacherRail={teacherRail}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {parentChrome && phoneTabs?.items.length ? <PhoneParentBar session={session} portalType={portalType} kids={Object.fromEntries(parentChrome.children.map((child) => [child.id, child.first]))} schools={parentChrome.family.schools} pages={Object.fromEntries(phoneTabs.items.map((item) => [item.id.replace(/^p_/, ""), item.label]))} /> : null}
          {studentChrome && phoneTabs?.items.length ? (
            <PhonePortalBar
              session={session}
              portalType={portalType}
              eyebrow="Students"
              home={["/portals/student", "/portals/student/today"]}
              accountHref="/portals/student/account"
              syncHref="/portals/student/sync"
              school={studentChrome.school.name}
              pages={Object.fromEntries(phoneTabs.items.map((item) => [item.href.split("?")[0]!, item.label]))}
              subtitle={studentChrome.who.line}
              greetingName={studentChrome.who.name.split(" ")[0] ?? session.name}
              dateLine={[new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }), studentChrome.school.term.split("·").pop()?.trim()].filter(Boolean).join(" · ")}
              ownDepth={3}
              leftAction={null}
            />
          ) : null}
          {adminPhone && phoneTabs?.items.length ? (
            <PhonePortalBar
              session={session}
              portalType={portalType}
              eyebrow="School Admin"
              home={["/command-center", "/command-center/today"]}
              accountHref="/account"
              syncHref="/sync-support"
              school={schoolName ?? ""}
              pages={Object.fromEntries(phoneTabs.items.map((item) => [item.href.split("?")[0]!, item.label]))}
              subtitle={[currentTermName, currentSessionName].filter(Boolean).join(" · ")}
              greetingName={givenName(session.name, schoolName)}
              dateLine={[new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }), currentTermName].filter(Boolean).join(" · ")}
              ownDepth={2}
              leftAction={null}
            />
          ) : null}
          {teacherRail && !parentChrome && !studentChrome && phoneTabs?.items.length ? <PhoneTeacherBar session={session} schoolName={schoolName} portalType={portalType} rail={teacherRail} /> : null}
          <Topbar
            hideOnPhone={Boolean((teacherRail || parentChrome || studentChrome || adminPhone) && phoneTabs?.items.length)}
            session={session}
            onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
            permissions={permissions}
            portalType={portalType}
            schoolName={schoolName}
            schoolSlug={schoolSlug}
            currentSessionName={currentSessionName}
            currentTermName={currentTermName}
            platformStats={platformStats}
            theme={theme}
            onToggleTheme={toggleTheme}
            currentThemeMode={activeTheme}
            studentChrome={studentChrome}
            parentChrome={parentChrome}
          />
          <ImpersonationBanner session={session} />
          {portalType === "school" && platformSync ? (
            // On a teacher's phone the notices scroll away with the page they sit on, instead of staying pinned under the bar; the laptop keeps them where they were.
            <div className={(teacherRail || parentChrome || studentChrome || adminPhone) && phoneTabs?.items.length ? "max-md:hidden" : undefined}>
              <PlatformNotices sync={platformSync} operational={noticesForStaff} />
            </div>
          ) : null}
          <OutboxSync />
          {portalType !== "super_admin" ? <IdleSignOut /> : null}
          <PageLoadBeacon />
          <OpenAtTheTop />
          <KeepUnsavedWork />
          <main
            // A phone's page can be taller than its window with nothing in it to tab to; the page itself takes focus so a keyboard can scroll it.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={phoneTabs?.items.length ? 0 : undefined}
            data-portal={portalType}
            className={cn(
              "finance-scroll min-w-0 flex-1 overflow-y-auto px-4 pb-5 pt-4 focus:outline-none",
              // The bottom bar is a sibling below this, not an overlay, so it
              // takes its own space and needs none reserved here. The floating
              // button is the last row of the grid, so it makes its own room.
              // The Back Office page frame: 24px above, 28px at the sides, 64px below.
              portalType === "super_admin" ? "md:px-7 md:pb-16 md:pt-6" : "md:px-6 md:pb-8 md:pt-5"
            )}
          >
            {/* No `key={pathname}` here on purpose: keying this on the route forces React to
                tear the whole subtree down and rebuild it on every navigation, which discards
                the Suspense boundary Next.js already wraps `children` in — so instead of
                showing the previous page until the next one (or its loading.tsx fallback) is
                ready, the screen goes blank for a beat first. That read as a flicker/refresh.
                Leaving the wrapper's identity stable lets Suspense do its normal swap; the
                incoming content is still a freshly-inserted child each time, so it still gets
                its own page-shell-enter entrance below. */}
            <div className="page-shell-enter mx-auto w-full max-w-[1480px]">
              {portalType === "school" && platformSync && (teacherRail || parentChrome || studentChrome || adminPhone) && phoneTabs?.items.length ? (
                <div className="md:hidden"><PlatformNotices sync={platformSync} operational={noticesForStaff} inline /></div>
              ) : null}
              {parentChrome && phoneTabs?.items.length ? <PhoneParentChips chrome={parentChrome} /> : null}
              <NavigationNoticeListener />
              {children}
            </div>
          </main>

          {phoneTabs?.items.length ? <div id="phone-fab-lane" className="flex-none empty:hidden md:hidden" /> : null}

          {phoneTabs?.items.length ? (
            <PortalTabBar
              items={phoneTabs.items}
              primaryIds={phoneTabs.primaryIds}
              label={phoneTabs.label}
              sections={phoneTabs.sections}
              account={{ session, schoolName: studentChrome?.school.name ?? schoolName, kids: parentChrome?.children.length, schools: parentChrome?.family.schools, line: studentChrome?.who.line ?? (adminPhone ? roleLabels[session.role] : undefined) }}
              counts={Object.fromEntries(Object.entries(navBadges ?? {}).map(([key, value]) => [key, value ?? 0]))}
              urgent={Object.fromEntries(Object.entries(navBadgeTones ?? {}).map(([key, tone]) => [key, tone === "danger"]))}
            />
          ) : null}
        </div>
      </div>
    </PhoneKindProvider>
    </PhoneShellProvider>
    </PermissionProvider>
    </ReadOnlyProvider>
    </PortalProvider>
  );
}
