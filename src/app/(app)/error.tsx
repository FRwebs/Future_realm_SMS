"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect, useState } from "react";

import { HomeLink, PageProblem, primaryAction } from "@/components/feedback/page-problem";

/**
 * A page whose data could not be read or drawn. Without this the whole application — sidebar and all — was replaced by the root
 * fallback, so a builder that could not tolerate a failed read had to pretend it had read nothing. With it, a failure costs the page and
 * only the page, says so, and offers another go, so a read that failed is no longer shown as an empty list.
 */
export default function AppError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  /*
    A reference the page can actually quote.

    `digest` is set by Next for an error thrown on the server and for nothing else, so a page that
    failed while drawing in the browser offered "quote the reference below" and then showed none
    (ST-038). Sentry hands back the id it filed the report under, which is the reference that finds
    it — so there is always one, whichever side the failure came from.
  */
  const [reference, setReference] = useState<string | undefined>(error.digest);
  useEffect(() => {
    const filed = Sentry.captureException(error);
    setReference(error.digest ?? filed ?? undefined);
  }, [error]);

  return (
    <PageProblem
      kicker="Something went wrong"
      title="This page could not be shown"
      reference={reference}
      actions={
        <>
          <button type="button" onClick={() => retry()} className={primaryAction}>Try again</button>
          <HomeLink />
        </>
      }
    >
      <p>Nothing you saved has been lost. Try again in a moment; if it keeps happening, tell your school office and quote the reference below.</p>
    </PageProblem>
  );
}
