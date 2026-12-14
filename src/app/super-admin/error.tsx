"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

import { HomeLink, PageProblem, primaryAction } from "@/components/feedback/page-problem";

/**
 * A page whose data could not be read or drawn. Without this the whole application — sidebar and all — was replaced by the root
 * fallback, so a builder that could not tolerate a failed read had to pretend it had read nothing. With it, a failure costs the page and
 * only the page, says so, and offers another go, so a read that failed is no longer shown as an empty list.
 */
export default function AppError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <PageProblem
      kicker="Something went wrong"
      title="This page could not be shown"
      reference={error.digest}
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
