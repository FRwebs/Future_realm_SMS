"use client";

import { ChevronLeft, ChevronRight, Lock, Plus } from "lucide-react";
import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";

import { useHoldingUnsaved } from "@/lib/offline/unsaved";
import type { DrawerSpec } from "@/lib/modules/panels";
import { CARD_BORDER, INK, MUTED } from "@/lib/modules/tones";
import { cn } from "@/lib/utils/cn";

/**
 * Roles, as the School Admin mockup draws it: the roles down the left grouped by family with the people
 * on each, the protected record groups under them, and the chosen role on the right — who is on it, what
 * it sees and approves, and which areas of the product it opens, each a switch.
 *
 * A switch is held here until it is saved. "Review and save" opens the role's own access map with the
 * ticks the switches describe, so the reason, the review and the audit entry are the ones the map already
 * has — nothing is written by flipping a switch.
 */

type NavRole = { name: string; people: number; href: string };
type Area = { slug: string; name: string; on: boolean; tabsOpen: number; tabsOf: number; tabs: DrawerSpec | null };
type RuleSelect = { label: string; value: string; options: string[]; key: "scope" | "approve" | "fees" };

export type RolesWorkspaceProps = {
  groups: Array<{ name: string; roles: NavRole[] }>;
  selected: string | null;
  /** The address named a role. On a phone the list and the role are two screens; this says which one. */
  chosen: boolean;
  protectedGroups: Array<{ name: string; holders: number; drawer: DrawerSpec }>;
  newRole: DrawerSpec;
  newProtected: DrawerSpec;
  recertify: DrawerSpec;
  detail: null | {
    name: string;
    summary: string;
    custom: boolean;
    /** The Proprietor always has every area; its switches are not offered. */
    always: boolean;
    rename: DrawerSpec | null;
    duplicate: DrawerSpec;
    remove: DrawerSpec | null;
    people: Array<{ name: string; href: string }>;
    addPeople: DrawerSpec | null;
    rules: RuleSelect[];
    /** A custom role's rules are changed in its own form; the form for each choice, filled with it. */
    ruleDrawers: Record<string, Record<string, DrawerSpec>>;
    areas: Area[];
    areaCount: number;
    map: DrawerSpec;
    appliesTo: number;
  };
  openDrawer?: (spec: DrawerSpec) => void;
};

const initialsOf = (name: string) =>
  name
    .replace(/^(Mr|Mrs|Miss|Ms|Dr|Prof|Engr|Chief|Alhaji|Alhaja)\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="relative h-[20px] w-[36px] flex-none rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60"
      style={{ background: on ? "#17714F" : "#D5DED9" }}
    >
      <span className="absolute top-[2px] h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-[left]" style={{ left: on ? 18 : 2 }} />
    </button>
  );
}

export function RolesWorkspace(props: RolesWorkspaceProps) {
  const { groups, protectedGroups, detail, openDrawer } = props;
  // Which areas have been flipped since the role was loaded — by slug, so a reload starts clean.
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const open = (spec: DrawerSpec | null | undefined) => {
    if (spec && openDrawer) openDrawer(spec);
  };

  const dirty = useMemo(() => (detail ? detail.areas.filter((area) => flipped[area.slug] !== undefined && flipped[area.slug] !== area.on) : []), [detail, flipped]);
  // Switches flipped and not saved are unsaved work: the shell asks before a link takes them away (ST-055).
  useHoldingUnsaved(dirty.length);

  const review = () => {
    if (!detail) return;
    const field = detail.map.fields?.[0] as (Record<string, unknown> & { checked?: string[] }) | undefined;
    if (!field) return;
    let ticks = [...(field.checked ?? [])];
    for (const area of dirty) {
      const next = flipped[area.slug];
      ticks = ticks.filter((tick) => !tick.startsWith(`${area.slug}|`));
      if (next) ticks.push(`${area.slug}|View`);
    }
    open({ ...detail.map, fields: [{ ...field, checked: ticks } as never, ...(detail.map.fields?.slice(1) ?? [])] } as DrawerSpec);
  };

  const onCount = detail ? detail.areas.filter((area) => (flipped[area.slug] ?? area.on)).length : 0;

  return (
    <div className="grid items-start gap-[18px] md:grid-cols-[250px_minmax(0,1fr)]">
      <nav aria-label="Roles" className={cn("flex flex-col gap-[6px] md:sticky md:top-[12px]", props.chosen && "max-md:hidden")}>
        <div className="flex items-center justify-between px-[8px] text-[11px] font-bold uppercase tracking-[0.08em] max-md:hidden" style={{ color: MUTED }}>
          <span>Roles</span>
          <span>People</span>
        </div>
        {groups.map((group, groupIndex) => (
          <div key={group.name} className="flex flex-col gap-[2px] max-md:gap-[8px]">
            <div className="flex items-center justify-between">
              <p className="px-[8px] pb-[2px] pt-[10px] text-[11px] font-bold uppercase tracking-[0.08em] max-md:px-[6px] max-md:pt-[14px] max-md:text-[13px] max-md:normal-case max-md:tracking-normal max-md:text-(--color-text-primary)" style={{ color: MUTED }}>
                {group.name}
              </p>
              {groupIndex === 0 ? (
                <button type="button" onClick={() => open(props.newRole)} className="px-[10px] text-[12px] font-bold text-[#17714F] md:hidden">
                  + New role
                </button>
              ) : null}
            </div>
            <div className="flex flex-col gap-[2px] max-md:gap-0 max-md:overflow-hidden max-md:rounded-[16px] max-md:border max-md:bg-white" style={{ borderColor: CARD_BORDER }}>
            {group.roles.map((role) => {
              const active = props.selected === role.name;
              return (
                <Link
                  key={role.name}
                  href={role.href as Route}
                  scroll={false}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-[9px] border px-[10px] py-[8px] text-[13px] no-underline max-md:rounded-none max-md:border-0 max-md:border-b max-md:px-[16px] max-md:py-[16px] max-md:text-[14px] max-md:font-semibold max-md:last:border-b-0",
                    active ? "bg-white font-semibold" : "border-transparent hover:bg-white/70",
                  )}
                  style={{ color: INK, borderColor: active ? CARD_BORDER : "#EDF3EF" }}
                >
                  <span className="min-w-0 truncate">{role.name}</span>
                  <span className="flex flex-none items-center gap-[10px]">
                    <span className="flex flex-col items-end leading-tight">
                      <span className="text-[12px] tabular-nums max-md:text-[16px] max-md:font-extrabold max-md:text-(--color-text-primary)" style={{ color: MUTED }}>
                        {role.people}
                      </span>
                      <span className="text-[11px] font-medium md:hidden" style={{ color: MUTED }}>
                        {role.people === 1 ? "person" : "people"}
                      </span>
                    </span>
                    <ChevronRight size={15} aria-hidden="true" className="md:hidden" style={{ color: "#8C9A92" }} />
                  </span>
                </Link>
              );
            })}
            </div>
          </div>
        ))}
        <button type="button" onClick={() => open(props.newRole)} className="mt-[6px] flex items-center gap-[7px] max-md:hidden rounded-[9px] px-[10px] py-[8px] text-left text-[13px] font-semibold text-[#17714F]">
          <Plus size={13} aria-hidden="true" /> New role
        </button>

        <div className="mt-[14px] flex items-center justify-between border-t px-[8px] pt-[14px] text-[11px] font-bold uppercase tracking-[0.08em] max-md:border-0 max-md:text-[12px] max-md:normal-case max-md:tracking-normal max-md:text-(--color-text-primary)" style={{ color: MUTED, borderColor: CARD_BORDER }}>
          <span>Protected records</span>
          <span>Holders</span>
        </div>
        <div className="flex flex-col gap-[2px]">
          {protectedGroups.map((group) => (
            <button key={group.name} type="button" onClick={() => open(group.drawer)} className="flex items-center justify-between gap-2 rounded-[9px] px-[10px] py-[8px] text-left text-[13px] hover:bg-white/70" style={{ color: INK }}>
              <span className="flex min-w-0 items-center gap-[8px]">
                <Lock size={12} aria-hidden="true" className="flex-none" style={{ color: "#B23B3B" }} />
                <span className="truncate">{group.name}</span>
              </span>
              <span className="flex-none text-[12px] tabular-nums" style={{ color: MUTED }}>
                {group.holders}
              </span>
            </button>
          ))}
          <button type="button" onClick={() => open(props.newProtected)} className="flex items-center gap-[7px] rounded-[9px] px-[10px] py-[8px] text-left text-[13px] font-semibold text-[#17714F]">
            <Plus size={13} aria-hidden="true" /> New protected group
          </button>
          <button type="button" onClick={() => open(props.recertify)} className="px-[10px] py-[6px] text-left text-[12px] font-semibold text-[#17714F] underline-offset-2 hover:underline">
            Review everyone’s access
          </button>
        </div>
      </nav>

      {detail ? (
        <section key={detail.name} className={cn("min-w-0 rounded-[14px] border bg-white", !props.chosen && "max-md:hidden")} style={{ borderColor: CARD_BORDER }} aria-label={`${detail.name} role`}>
          <Link href={"/staff-access/permissions?all=1" as Route} scroll={false} className="flex items-center gap-[4px] px-[16px] pt-[14px] text-[13px] font-semibold text-[#17714F] no-underline md:hidden">
            <ChevronLeft size={14} aria-hidden="true" /> All roles
          </Link>
          <header className="flex flex-wrap items-start justify-between gap-3 px-[20px] pb-[14px] pt-[18px]">
            <div className="min-w-0">
              <h2 className="text-[18px] font-bold leading-tight" style={{ color: INK }}>
                {detail.name}
              </h2>
              <p className="mt-[4px] text-[12px]" style={{ color: MUTED }}>
                {detail.summary}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-[8px]">
              {detail.rename ? (
                <button type="button" onClick={() => open(detail.rename)} className="rounded-[9px] border bg-white px-[13px] py-[7px] text-[12px] font-semibold" style={{ borderColor: CARD_BORDER, color: INK }}>
                  Rename
                </button>
              ) : null}
              <button type="button" onClick={() => open(detail.duplicate)} className="rounded-[9px] border bg-white px-[13px] py-[7px] text-[12px] font-semibold" style={{ borderColor: CARD_BORDER, color: INK }}>
                Duplicate
              </button>
              {detail.remove ? (
                <button type="button" onClick={() => open(detail.remove)} className="rounded-[9px] border bg-white px-[13px] py-[7px] text-[12px] font-semibold" style={{ borderColor: "#F3E0E0", color: "#B23B3B" }}>
                  Delete
                </button>
              ) : null}
            </div>
          </header>

          <div className="flex flex-wrap items-center gap-[8px] px-[20px] pb-[16px]">
            {detail.people.map((person) => (
              <Link key={person.href} href={person.href as Route} className="flex items-center gap-[7px] rounded-full border bg-white py-[4px] pl-[5px] pr-[11px] text-[12px] no-underline" style={{ borderColor: CARD_BORDER, color: INK }}>
                <span aria-hidden="true" className="flex h-[20px] w-[20px] items-center justify-center rounded-full bg-[#EAF6F0] text-[11px] font-bold text-[#17714F]">
                  {initialsOf(person.name)}
                </span>
                {person.name}
              </Link>
            ))}
            {detail.people.length === 0 ? (
              <span className="text-[12px]" style={{ color: MUTED }}>
                Nobody is on this role yet.
              </span>
            ) : null}
            {detail.addPeople ? (
              <button type="button" onClick={() => open(detail.addPeople)} className="flex items-center gap-[6px] rounded-full border border-dashed px-[11px] py-[5px] text-[12px] font-semibold text-[#17714F]" style={{ borderColor: "#B9D3C5" }}>
                <Plus size={12} aria-hidden="true" /> Add people
              </button>
            ) : null}
          </div>

          <div className="grid gap-[14px] px-[20px] pb-[18px] md:grid-cols-3">
            {detail.rules.map((rule) => (
              <label key={rule.key} className="flex flex-col gap-[6px] text-[11px] font-semibold" style={{ color: MUTED }}>
                {rule.label}
                {detail.ruleDrawers[rule.key] ? (
                  // A custom role's rules are its own; choosing one opens the role's form with the choice made, to be reviewed and saved.
                  <select
                    value={rule.value}
                    onChange={(event) => open(detail.ruleDrawers[rule.key]?.[event.target.value])}
                    className="h-[38px] rounded-[10px] border bg-white px-[12px] text-[13px] font-medium"
                    style={{ borderColor: CARD_BORDER, color: INK }}
                  >
                    {rule.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : (
                  <span className="flex h-[38px] items-center rounded-[10px] border bg-[#F7FAF8] px-[12px] text-[13px] font-medium" style={{ borderColor: CARD_BORDER, color: INK }}>
                    {rule.value}
                  </span>
                )}
              </label>
            ))}
          </div>

          <div className="flex items-center justify-between border-y bg-[#F7FAF8] px-[20px] py-[9px] text-[11px] font-bold uppercase tracking-[0.08em]" style={{ borderColor: CARD_BORDER, color: MUTED }}>
            <span>
              Areas · {onCount} of {detail.areaCount} open
            </span>
            <span className="flex items-center gap-[40px]">
              <span>Tabs</span>
              <span>Access</span>
            </span>
          </div>
          <ul>
            {detail.areas.map((area) => {
              const on = flipped[area.slug] ?? area.on;
              return (
                <li key={area.slug} className="flex min-h-[42px] items-center justify-between gap-3 border-b px-[20px] py-[8px] last:border-b-0" style={{ borderColor: "#EDF3EF" }}>
                  <span className="min-w-0 truncate text-[13px]" style={{ color: on ? INK : "#8A9A91", fontWeight: on ? 600 : 500 }}>
                    {area.name}
                  </span>
                  <span className="flex flex-none items-center gap-[22px]">
                    {on && area.tabsOf > 0 && area.tabs && !flipped[area.slug] && area.on ? (
                      <button type="button" onClick={() => open(area.tabs)} className="text-[12px] font-semibold text-[#17714F]">
                        {area.tabsOpen} of {area.tabsOf} tabs ›
                      </button>
                    ) : (
                      <span className="text-[12px]" style={{ color: MUTED }}>
                        {on && area.tabsOf > 0 ? `${area.tabsOf} of ${area.tabsOf} tabs` : ""}
                      </span>
                    )}
                    <Switch
                      on={on}
                      disabled={detail.always}
                      label={`${area.name} for ${detail.name}`}
                      onChange={(next) => setFlipped((current) => ({ ...current, [area.slug]: next }))}
                    />
                  </span>
                </li>
              );
            })}
          </ul>

          {dirty.length ? (
            <div role="status" className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-b-[14px] bg-[#0D2315] px-[20px] py-[12px] text-white">
              <span className="text-[13px]">
                <strong>{dirty.length} unsaved {dirty.length === 1 ? "change" : "changes"}</strong>
                <span className="opacity-70"> · Applies to {detail.appliesTo} {detail.appliesTo === 1 ? "person" : "people"}</span>
              </span>
              <span className="flex items-center gap-[8px]">
                <button type="button" onClick={() => setFlipped({})} className="rounded-[9px] border border-white/30 px-[13px] py-[7px] text-[12px] font-semibold text-white">
                  Discard
                </button>
                <button type="button" onClick={review} className="rounded-[9px] bg-white px-[13px] py-[7px] text-[12px] font-bold" style={{ color: INK }}>
                  Review and save
                </button>
              </span>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="rounded-[14px] border bg-white p-[24px] text-[13px]" style={{ borderColor: CARD_BORDER, color: MUTED }}>
          Choose a role to see who is on it and what it opens.
        </section>
      )}
    </div>
  );
}
