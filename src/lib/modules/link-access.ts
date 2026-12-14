import { schoolModulesBySlug, schoolPermissionKey } from "@/lib/modules/school-modules";

/**
 * Whether a person may open the page a link points at.
 *
 * A page built for everyone who can open it (Today, above all) was offering each person every shortcut the school has, and the pages
 * those shortcuts lead to turned them away: a librarian was shown the term's fee collection and a link into it. The product's own rule is
 * that something a person cannot open is absent for them, never shown and then refused — so a link is offered only when the person's
 * own permissions (the school's grid, not only the role they were hired into) let them view the tab it opens.
 *
 * `held` is the person's permissions, or null for somebody who is not school staff, who is not held to the grid. An address that is not
 * a school module page (a portal, an account page) is not decided here.
 */
export function canOpenHref(held: ReadonlySet<string> | null, href: string): boolean {
  if (!held) return true;
  const [, slug, tab] = href.split(/[?#]/)[0]!.split("/");
  const module = slug ? schoolModulesBySlug[slug] : undefined;
  if (!module) return true;
  // A module's own address opens the first tab they hold, so any tab of it will do.
  const tabs = tab ? module.tabs.filter((candidate) => candidate.slug === tab) : module.tabs;
  if (!tabs.length) return true;
  return tabs.some((candidate) => held.has(schoolPermissionKey(module.slug, candidate.slug, "View")));
}
