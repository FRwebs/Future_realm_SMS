import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

/**
 * What a page shows when it cannot show what was asked for: a record that is gone, or a read that failed.
 *
 * It is drawn inside the school's own frame, so the sidebar and the way back stay where they were. It says in plain words what happened
 * and what to do; it never prints the error itself, which is for the log (the reference quoted here finds it).
 */
export function PageProblem({
  kicker,
  title,
  children,
  reference,
  actions
}: {
  kicker: string;
  title: string;
  children: ReactNode;
  /** The code that finds this failure in the server's log, when it has one. */
  reference?: string;
  actions: ReactNode;
}) {
  return (
    <section role="alert" className="mx-auto my-10 max-w-[560px] rounded-[18px] border border-(--color-border) bg-(--color-surface) p-8 text-center shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-(--color-text-accent)">{kicker}</p>
      <h1 className="mt-3 text-[22px] font-extrabold tracking-tight text-(--color-text-primary)">{title}</h1>
      <div className="mt-3 text-[14px] leading-7 text-(--color-text-secondary)">{children}</div>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{actions}</div>
      {reference ? <p className="mt-5 text-[12px] text-(--color-text-secondary)">Reference <span className="font-mono">{reference}</span></p> : null}
    </section>
  );
}

const BUTTON = "inline-flex h-[42px] items-center justify-center rounded-[11px] px-5 text-[14px] font-semibold";

export const primaryAction = `${BUTTON} bg-[#0D2315] text-white hover:bg-[#143A22]`;
export const quietAction = `${BUTTON} border border-(--color-border) text-(--color-text-primary) hover:bg-(--color-surface-muted,#F1F8F4)`;

export function HomeLink({ href = "/", children = "Go to my workspace" }: { href?: string; children?: ReactNode }) {
  return <Link href={href as Route} className={quietAction}>{children}</Link>;
}
