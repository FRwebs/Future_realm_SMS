import { schoolContextContract } from "@/lib/api/contracts";
import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DashboardShell } from "@/components/layout/dashboard-shell";
import { apiGet } from "@/lib/api/server";
import { ttlCached } from "@/lib/cache/ttl";
import { getPlatformSync } from "@/lib/api/platform-sync";
import { getStudentBadges, getStudentChrome } from "@/lib/api/student-workspace";
import { getTeacherBadges, getTeacherWorkspace } from "@/lib/api/teacher-workspace";
import { getParentChrome, getParentRail } from "@/lib/api/parent-workspace";
import { PARENT_PHONE_TABS, parentHref, parentNavigation, parentPages, parentPhoneTabLabel, visibleParentPages } from "@/lib/modules/parent-workspace";
import { STUDENT_PHONE_TABS, studentHref, studentNavigation, studentPages, studentPhoneTabLabel } from "@/lib/modules/student-workspace";
import { teacherNavigation, teacherPhoneTabLabelFor, teacherPhoneTabOrder } from "@/lib/modules/teacher-workspace";
import { SCHOOL_MODULE_SLUG, SCHOOL_PHONE_ICON, SCHOOL_PHONE_LABEL, schoolPhoneTabs } from "@/lib/modules/school-phone";
import { getVisibleWorkflowNavGroups } from "@/lib/navigation/workflows";
import { getServerAccount, getServerPermissions } from "@/lib/auth/server-access";
import { getServerSession } from "@/lib/auth/session";
import { getDefaultPermissionsForRole, isPlatformRole } from "@/lib/navigation/registry";

export const metadata: Metadata = {
  title: "FutureRealm SMS",
};

const getCachedSchoolContext = cache(async (schoolId: string) => {
  try {
    const session = await getServerSession();
    const read = () => apiGet("/api/v1/dashboard/context", schoolContextContract);
    // The school's name, session and term barely move, and the context stamp ends this the moment they do.
    return session ? await ttlCached(`ctx:${schoolId}:${session.userId}`, 600_000, read, { stamped: true }) : await read();
  } catch {
    return null;
  }
});

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession();

  if (!session) {
    redirect("/login");
  }

  const [permissions, schoolContext, platformSync, teacher, teacherBadges, studentBadges, studentChrome, parentRail, parentChrome] = await Promise.all([
    getServerPermissions(session).catch(() => getDefaultPermissionsForRole(session.role)),
    getCachedSchoolContext(session.schoolId),
    getPlatformSync(session.schoolId),
    getTeacherWorkspace(session.role, session.schoolId),
    getTeacherBadges(session.role, session.schoolId),
    getStudentBadges(session.role),
    getStudentChrome(session.role),
    getParentRail(session.role),
    getParentChrome(session.role),
  ]);

  // A teacher's rail: the teacher modules their permissions reach, in the teacher's order, then anything more the school has granted.
  const teacherRail = teacher
    ? teacherNavigation(teacher.persona, permissions)
    : session.role === "STUDENT"
      ? studentNavigation(platformSync?.switchedOff.map((module) => module.slug) ?? [], studentBadges.hidden)
      : session.role === "PARENT" && parentRail
        ? parentNavigation(parentRail.sees)
        : null;
  // The bottom bar on a phone. Only the portals whose mockups draw one get it;
  // which four tabs is each portal's own rule.
  // The School Admin rail, in its own sections: the phone's More sheet is this, and the bar is four of it.
  // The Back Office is its own portal with its own design; this is only the school's own administrators.
  const adminGroups = !teacher && !parentRail && session.role !== "STUDENT" && !isPlatformRole(session.role)
    ? getVisibleWorkflowNavGroups(session.role, permissions, "school")
    : [];
  const phoneTabs = (() => {
    if (adminGroups.length) {
      // A module is its own first path segment, so the rail's items map back to the mockup's m1–m16 by that.
      const codeOf = (href: string) => Object.entries(SCHOOL_MODULE_SLUG).find(([, slug]) => href.split("?")[0]!.split("/").filter(Boolean)[0] === slug)?.[0] ?? null;
      /*
       * Everything the rail offers, not only the sixteen modules. An area with no module code of its own —
       * Lesson Notes — was dropped by the filter here, so it was on the computer's menu and nowhere on the
       * phone's, and the pages under it could only be reached from a notice in the bell (MO-040). An unknown
       * area now keeps its own label, href and a notebook glyph instead of disappearing.
       */
      const slugOf = (href: string) => href.split("?")[0]!.split("/").filter(Boolean)[0] ?? "";
      const OTHER_GLYPH = "M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17zM9 8.5h5M9 12h5";
      const entries = adminGroups.flatMap((group, at) =>
        group.items.map((item) => {
          const code = codeOf(item.href);
          return {
            at,
            id: code ? `a_${code}` : `a_x_${slugOf(item.href)}`,
            code,
            label: item.label,
            short: (code ? SCHOOL_PHONE_LABEL[code] : undefined) ?? item.label,
            icon: (code ? SCHOOL_PHONE_ICON[code] : undefined) ?? OTHER_GLYPH,
            href: code ? `/${SCHOOL_MODULE_SLUG[code]}` : item.href,
          };
        }),
      );
      const sections = adminGroups.map((group, at) => ({ title: group.title, ids: entries.filter((entry) => entry.at === at).map((entry) => entry.id) }));
      const reachable = entries.map((entry) => entry.code).filter((code): code is string => Boolean(code));
      const items = entries.map(({ id, label, short, icon, href }) => ({ id, label, short, icon, href }));
      if (!items.length) return null;
      return { items, primaryIds: schoolPhoneTabs(session.role, reachable).map((code) => `a_${code}`), label: "School admin", sections };
    }
    if (session.role === "STUDENT" && studentChrome) {
      // Everything in the rail, plus the phone's own Sync page, which the desktop has no use for.
      const left = new Set(studentBadges.hidden);
      // The rail has already worked out what this school shows its students and what the Back Office has switched off.
      const rail = studentNavigation(platformSync?.switchedOff.map((module) => module.slug) ?? [], studentBadges.hidden);
      const reachable = new Set((rail.groups ?? []).flatMap((group) => group.items.map((item) => item.id)));
      const items = studentPages
        .filter((page) => page.slug === "sync" || (reachable.has(`s_${page.slug}`) && !left.has(page.slug)))
        .map((page) => ({ id: `s_${page.slug}`, label: page.label, short: studentPhoneTabLabel[page.slug] ?? page.label, icon: page.icon, href: studentHref(page.slug) }));
      return { items, primaryIds: STUDENT_PHONE_TABS.map((slug) => `s_${slug}`).filter((id) => items.some((item) => item.id === id)), label: "Student portal" };
    }
    if (session.role === "PARENT" && parentRail) {
      const visible = visibleParentPages(parentRail.sees);
      const items = parentPages
        .filter((page) => visible.includes(page.slug))
        .map((page) => ({ id: `p_${page.slug}`, label: page.label, short: parentPhoneTabLabel[page.slug] ?? page.label, icon: page.icon, href: parentHref(page.slug) }));
      return { items, primaryIds: PARENT_PHONE_TABS.map((slug) => `p_${slug}`).filter((id) => items.some((item) => item.id === id)), label: "Parent portal" };
    }
    if (session.role === "STUDENT" && teacherRail && "groups" in teacherRail && teacherRail.groups) {
      const items = teacherRail.groups.flatMap((group) => group.items).map((item) => {
        const slug = item.id.replace(/^s_/, "");
        return { id: item.id, label: item.label, short: studentPhoneTabLabel[slug as keyof typeof studentPhoneTabLabel] ?? item.label, icon: item.iconPath, href: item.href };
      });
      return { items, primaryIds: STUDENT_PHONE_TABS.map((slug) => `s_${slug}`).filter((id) => items.some((item) => item.id === id)), label: "Student portal" };
    }
    if (teacher && teacherRail && "items" in teacherRail) {
      const items = teacherRail.items.map((item) => ({
        id: item.id,
        label: item.label,
        short: teacherPhoneTabLabelFor(item.id.replace(/^t_/, ""), teacher.persona) || item.label,
        icon: item.iconPath ?? "",
        href: item.href,
      }));
      const primaryIds = teacherPhoneTabOrder.map((code) => `t_${code}`).filter((id) => items.some((item) => item.id === id)).slice(0, 4);
      return { items, primaryIds, label: "Teaching workspace" };
    }
    return null;
  })();

  const navBadges = session.role === "STUDENT" ? studentBadges.counts : session.role === "PARENT" ? (parentRail?.counts ?? {}) : teacherBadges;
  const navBadgeTones = session.role === "STUDENT" ? studentBadges.tones : session.role === "PARENT" ? parentRail?.tones : undefined;

  /*
    How many decisions are waiting on this person, for the Approvals tab.

    No tab in the School Admin bar carried a count at all, because the bar's counts were only ever
    passed for a teacher — so six approvals could be waiting for the Principal with nothing on the
    bar to say so (MO-023, decided 29 Dec: a count on Approvals and nowhere else). Approvals is the
    one tab where a number means "you are holding someone up"; a fee that is overdue or a register
    that is unmarked is the page's business, not the bar's. Read only for someone who has an
    Approvals tab to put it on, and never allowed to fail the layout.
  */
  const adminBadges = adminGroups.length && phoneTabs?.primaryIds.includes("a_m13")
    ? await apiGet<{ waiting: number }>("/api/v1/approvals-hub/count").then((answer) => ({ a_m13: answer.waiting })).catch(() => ({}))
    : {};

  // A person limited to a department or a campus is told so on every page, so a short list is never read as the whole school.
  const account = adminGroups.length ? await getServerAccount(session.schoolId, session.userId) : null;
  const limited = account?.limited ?? null;

  return (
    <DashboardShell
      session={session}
      permissions={permissions}
      schoolName={schoolContext?.schoolName}
      schoolSlug={schoolContext?.schoolSlug}
      currentSessionName={schoolContext?.currentSession}
      currentTermName={schoolContext?.currentTerm}
      platformSync={platformSync}
      teacherRail={teacherRail}
      navBadges={teacherRail ? navBadges : Object.keys(adminBadges).length ? adminBadges : undefined}
      navBadgeTones={teacherRail ? navBadgeTones : undefined}
      studentChrome={studentChrome}
      parentChrome={parentChrome}
      phoneTabs={phoneTabs}
      adminPhone={adminGroups.length > 0}
      homePath={limited?.home}
      viewOnly={limited ? `Your account is limited to ${limited.place}, view only.` : undefined}
    >
      {limited ? (
        <p role="note" className="mb-[12px] rounded-[10px] border border-[#E5D3A8] bg-[#FBF5E6] px-[14px] py-[9px] text-[12px] font-semibold text-[#6B4E0E]">
          Limited to {limited.place} · view only. You can open: {limited.screens.join(", ")}.
        </p>
      ) : null}
      {account?.secondStepMissing ? (
        <p role="note" className="mb-[12px] rounded-[10px] border border-[#E5D3A8] bg-[#FBF5E6] px-[14px] py-[9px] text-[12px] font-semibold text-[#6B4E0E]">
          Your role needs a second step at sign-in, and email codes are not connected yet. <Link href="/account/security" className="underline">Turn on an authenticator app</Link>
        </p>
      ) : null}
      {children}
    </DashboardShell>
  );
}
