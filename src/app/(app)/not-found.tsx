import { HomeLink, PageProblem } from "@/components/feedback/page-problem";

/** A record or page that is not there: deleted since the link was made, moved, or a link typed wrongly. Shown inside the school's frame. */
export default function AppNotFound() {
  return (
    <PageProblem kicker="Not found" title="We could not find that page" actions={<HomeLink />}>
      <p>It may have been deleted or moved since the link was made, or the address may be incomplete. Use the menu to find what you were looking for.</p>
    </PageProblem>
  );
}
