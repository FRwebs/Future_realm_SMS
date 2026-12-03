import { myProfileContract, schoolContextContract } from "@/lib/api/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { HideOnTeacherPhone, OnePageOnPhone, PhoneSection, TabsOnLaptop, TeacherPhoneHead } from "@/components/account/teacher-phone-head";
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

      <TabsOnLaptop>
        <TabBar
          ariaLabel={t("tabs")}
          hideOnTeacherPhone
          items={accountTabs.map((entry) => ({ href: `/account/${entry.slug}`, label: ui(entry.label) }))}
        />

        {content ? <PanelRows rows={content.rows} /> : null}
      </TabsOnLaptop>

      {/* A teacher's phone reads the account as one page: who they are, how the product reaches and opens for them, how it is secured, what was done. */}
      <OnePageOnPhone>
        {([["Your account", "Held by the school office. A change is a request, so the record stays trustworthy.", "profile"], ["Notifications and preferences", "How Nooria reaches you, and how it opens.", "preferences"], ["Security", "Your password, two-step sign-in and where you are signed in.", "security"], ["Recent activity", "Sign-ins and changes on your account.", "my-activity"]] as const).map(([title, sub, key]) => {
          const part = all[key];
          return part ? <PhoneSection key={key} title={title} sub={sub}><PanelRows rows={part.rows} /></PhoneSection> : null;
        })}
      </OnePageOnPhone>
    </div>
  );
}
