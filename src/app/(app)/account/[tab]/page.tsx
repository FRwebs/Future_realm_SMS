import { myProfileContract, schoolContextContract } from "@/lib/api/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { HideOnTeacherPhone, TeacherPhoneHead } from "@/components/account/teacher-phone-head";
import { ModuleHero } from "@/components/data-display/module-hero";
import { PanelRows } from "@/components/modules/panel-renderer";
import { TabBar } from "@/components/modules/tab-bar";
import { LOCALES } from "@/i18n/locales";
import { getUiText } from "@/i18n/ui-text";
import { accountContentFor, accountTabs, roleLabelOf, type AccountWords, type MyAccess, type MyActivity, type MyProfile } from "@/lib/modules/account";
import { getServerSession } from "@/lib/auth/session";
import { apiGet } from "@/lib/api/server";

type PageProps = { params: Promise<{ tab: string }> };

export async function generateStaticParams() {
  return accountTabs.map((tab) => ({ tab: tab.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { tab: tabSlug } = await params;
  const tab = accountTabs.find((entry) => entry.slug === tabSlug);
  return tab ? { title: `My account · ${tab.label}` } : {};
}

export default async function AccountTabPage({ params }: PageProps) {
  const { tab: tabSlug } = await params;

  const tab = accountTabs.find((entry) => entry.slug === tabSlug);
  if (!tab) notFound();

  const session = await getServerSession();
  if (!session) return null;

  // The page is about the person, so it is written against them and the school
  // they are signed in to — never a fixed name.
  const schoolContext = await apiGet("/api/v1/dashboard/context", schoolContextContract).catch(
    () => null,
  );
  const schoolName = schoolContext?.schoolName ?? "your school";

  // What is actually on file, so a field that has a value shows it and one that
  // does not says so — rather than the page assuming either way.
  const profile = await apiGet("/api/v1/profile/me", myProfileContract).catch(() => ({}) as MyProfile);

  const t = await getTranslations("shell.account");
  const ui = await getUiText();
  const words: AccountWords = {
    language: t("language"),
    languageSub: t("languageSub"),
    languageHint: LOCALES.length > 1 ? t("languageHint") : t("languageHintOff"),
    saved: t("savedLanguage"),
    save: t("saveLanguage"),
  };

  // Read only where it is shown, and left saying "not available" where it cannot be — never filled with an example.
  const access = tab.slug === "security" ? await apiGet<MyAccess>("/api/v1/profile/me/access").catch(() => null) : null;
  const activity = tab.slug === "my-activity" ? await apiGet<MyActivity>("/api/v1/profile/me/activity").catch(() => null) : null;
  const all = accountContentFor(session, schoolName, profile, words, { access, activity });
  const content = all[tab.slug];

  return (
    <div className="grid gap-5">
      <HideOnTeacherPhone>
        <ModuleHero
          eyebrow={t("eyebrow")}
          title={ui(content?.title ?? tab.label)}
          description={content?.desc ?? ""}
        />
      </HideOnTeacherPhone>
      <TeacherPhoneHead eyebrow={roleLabelOf(session.role)} name={session.name} line={`${session.email} · ${schoolName}`} />

      {/*
        The same four tabs on a phone as on a laptop, one at a time.

        A teacher's phone used to read the whole account as one page, with the tabs hidden; every
        other phone got the hiding without the one page, so My activity could not be reached at all
        and Preferences only opened from the foot of the bell. One page also put four screens'
        worth of account into a single scroll (MO-063).
      */}
      <div className="grid gap-5">
        <TabBar
          ariaLabel={t("tabs")}
          items={accountTabs.map((entry) => ({ href: `/account/${entry.slug}`, label: ui(entry.label) }))}
        />

        {content ? <PanelRows rows={content.rows} /> : null}
      </div>
    </div>
  );
}
