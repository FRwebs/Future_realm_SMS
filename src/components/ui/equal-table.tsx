"use client";

import { Children, type CSSProperties, type ReactNode } from "react";

import { useEqualGaps } from "@/lib/ui/equal-gaps";

/**
 * A `<table>` whose columns end the same distance after their longest cell and whose rows are all the usual height.
 *
 * Use it wherever a table is drawn inside another component's markup, where a hook cannot be called: it is the same table with the
 * measuring done for it. Tables with their own state call `useEqualGaps` directly.
 */
export function EqualTable({ className, style, children, watch }: { className?: string; style?: CSSProperties; children: ReactNode; watch?: unknown }) {
  // A table drawn again with more or fewer rows is measured again; one drawn with the same rows is left alone.
  const ref = useEqualGaps("equal-table", [Children.count(children), watch]);
  return (
    <table ref={ref} className={className} style={style}>
      {children}
    </table>
  );
}
