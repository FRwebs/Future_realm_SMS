import { ReadOnlyFence } from "@/components/layout/read-only";
import { notFound } from "next/navigation";

import { AccessDenied } from "@/components/feedback/access-denied";
import { CreateWizard } from "@/components/modules/create-wizard";
import { ModuleWorkspace } from "@/components/modules/module-workspace";
import { canOpenModule } from "@/lib/auth/server-access";
import { getServerSession } from "@/lib/auth/session";
import { addGuardianDrawer } from "@/lib/modules/live/m9-forms";
import { familyPage, loadFamilies, loadFamily, loadGuardianOptions } from "@/lib/modules/live/m9-guardians";

/**
 * The pages Parents & Guardians opens from its tabs. Each is a server view: it checks the module is
 * open to the person asking, reads the page from the API, and hands it to the workspace.
 */

export async function FamilyView({ id }: { id: string }) {
  const session = await getServerSession();
  if (!session) return null;
  if (!(await canOpenModule(session, "M09"))) return <AccessDenied backHref="/command-center/today" />;
  // The options serve the forms only: someone who may read this family but change nothing gets the family with empty lists.
  const [family, options, all] = await Promise.all([loadFamily(id).catch(() => null), loadGuardianOptions().catch(() => ({ students: [], guardians: [], consents: [], relations: [], visibility: [] })), loadFamilies()]);
  if (!family) notFound();
  const { content } = familyPage(family, options, all.rows);
  return <ModuleWorkspace eyebrow="Parents & Guardians" title={content.title ?? "Family"} description={content.desc ?? ""} tag={content.tag} tagTone={content.tagTone} primary={content.primary} launchers={content.launchers} rows={content.rows} back={content.crumb} />;
}

/** Adding a guardian is a page of its own, as the mockup has it: Guardian, Children, Review. */
export async function AddGuardianView() {
  const session = await getServerSession();
  if (!session) return null;
  if (!(await canOpenModule(session, "M09"))) return <AccessDenied backHref="/command-center/today" />;
  const spec = addGuardianDrawer(await loadGuardianOptions());
  return (
    <ModuleWorkspace eyebrow="Parents & Guardians" title={spec.title} description={spec.sub ?? ""} rows={[]} back={spec.page?.back}>
      <ReadOnlyFence><CreateWizard spec={spec} /></ReadOnlyFence>
    </ModuleWorkspace>
  );
}
