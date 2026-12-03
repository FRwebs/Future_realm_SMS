import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ModuleWorkspace } from "@/components/modules/module-workspace";
import { getServerSession } from "@/lib/auth/session";
import { concernRows, loadConcerns } from "@/lib/modules/live/m8-changes";
import { row } from "@/lib/modules/panels";

export const metadata: Metadata = { title: "Safeguarding" };

/** Where a safeguarding notice leads. Whoever holds the concerns reads them here; anyone else is told who does, and nothing more. */
export default async function SafeguardingPage() {
  if (!(await getServerSession())) redirect("/login");
  const concerns = await loadConcerns();
  return (
    <ModuleWorkspace
      eyebrow="Student Records" title="Safeguarding" back={{ label: "Back to Student Records", href: "/student-records/registry" }}
      description="Concerns about a child’s safety or wellbeing."
      rows={concerns.canRead
        ? concernRows(concerns)
        : [row("1fr", [{ type: "note", tone: "neutral", title: "These are not held by your account", body: `At your school, safeguarding concerns are held by ${concerns.holder ?? "the safeguarding lead and the Principal"}. Nothing about any concern is shown to anyone else.` }])]}
    />
  );
}
