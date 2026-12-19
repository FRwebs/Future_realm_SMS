"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

import { TableCard } from "@/components/data-display/table-card";
import { TableFilterBar } from "@/components/data-display/table-filter-bar";
import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import { formatDay } from "@/lib/date-format";
import { ADDRESS_RULE, addressProblem } from "@/lib/domain/reserved-addresses";

interface School {
  id: string;
  name: string;
  subdomain?: string | null;
  schoolCode?: string | null;
  state?: string;
  country?: string | null;
  createdAt: string;
}

interface RegistryRecord {
  id: string;
  address: string;
  schoolId: string | null;
  state: string;
  countryScope: string;
  reservedReason: string | null;
  changeReason: string | null;
  issuedAt: string;
  releaseEligibleAt?: string | null;
}

const registryStateTone: Record<string, { bg: string; fg: string; label: string }> = {
  LIVE: { bg: "var(--color-success-dim)", fg: "var(--color-success)", label: "Live" },
  HELD: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)", label: "Held" },
  RESERVED: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)", label: "Reserved" },
  BLOCKED: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)", label: "Blocked" }
};

function initials(name: string) {
  const letters = name
    .replace(/[^A-Za-z ]/g, "")
    .split(" ")
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return letters || "—";
}

function formatDate(iso: string) {
  return formatDay(new Date(iso), { day: "2-digit", month: "short", year: "numeric" });
}

interface Dispute {
  claimedAddress: string;
  status: string;
}

interface WebAddressesTableProps {
  schools: School[];
  registryRecords: RegistryRecord[];
  disputes: Dispute[];
}

export function WebAddressesTable({ schools, registryRecords, disputes }: WebAddressesTableProps) {
  const [search, setSearch] = useState("");
  const [registryState, setRegistryState] = useState("Any");
  const [issuedYear, setIssuedYear] = useState("Any");
  const [disputeFilter, setDisputeFilter] = useState("Any");

  const recordBySchoolId = useMemo(() => {
    const map = new Map<string, RegistryRecord>();
    for (const record of registryRecords) {
      if (record.schoolId) map.set(record.schoolId, record);
    }
    return map;
  }, [registryRecords]);

  const openDisputeAddresses = useMemo(
    () => new Set(disputes.filter((dispute) => dispute.status !== "DECIDED").map((dispute) => dispute.claimedAddress)),
    [disputes]
  );

  const registryStateOptions = useMemo(() => {
    const present = new Set(registryRecords.map((record) => record.state));
    const options = ["Any"];
    if (present.has("LIVE")) options.push("LIVE");
    if (present.has("HELD")) options.push("HELD");
    if (present.has("RESERVED")) options.push("RESERVED");
    if (present.has("BLOCKED")) options.push("BLOCKED");
    options.push("NOT_YET_REGISTERED");
    return options;
  }, [registryRecords]);

  const issuedYearOptions = useMemo(() => {
    const years = new Set<string>();
    for (const school of schools) {
      const record = recordBySchoolId.get(school.id);
      years.add(String(new Date(record?.issuedAt ?? school.createdAt).getFullYear()));
    }
    return ["Any", ...Array.from(years).sort().reverse()];
  }, [schools, recordBySchoolId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return schools.filter((school) => {
      const record = recordBySchoolId.get(school.id);
      const matchesSearch = !q || school.name.toLowerCase().includes(q) || (school.subdomain ?? "").toLowerCase().includes(q);
      const matchesRegistry =
        registryState === "Any" ||
        (registryState === "NOT_YET_REGISTERED" ? !record : record?.state === registryState);
      const matchesIssued = issuedYear === "Any" || String(new Date(record?.issuedAt ?? school.createdAt).getFullYear()) === issuedYear;
      const hasDispute = Boolean(school.subdomain && openDisputeAddresses.has(school.subdomain));
      const matchesDispute = disputeFilter === "Any" || (disputeFilter === "Yes" ? hasDispute : !hasDispute);
      return matchesSearch && matchesRegistry && matchesIssued && matchesDispute;
    });
  }, [schools, search, registryState, issuedYear, disputeFilter, recordBySchoolId, openDisputeAddresses]);

  return (
    <TableCard
      title="Web address registry"
      description="Every address ever issued, with its school, issue date, and current registry state."
      items={filtered}
      pageSize={false}
      emptyState="No schools match this filter."
      filterBar={
        <TableFilterBar
          search={{ value: search, onChange: setSearch, placeholder: "Search by school or address" }}
          filters={[
            {
              label: "State",
              value: registryState,
              options: registryStateOptions.map((value) => ({
                label: value === "Any" ? "Any" : value === "NOT_YET_REGISTERED" ? "Not yet in registry" : registryStateTone[value]?.label ?? value,
                value
              })),
              onChange: setRegistryState
            },
            { label: "Country", value: "Nigeria" },
            { label: "Issued", value: issuedYear, options: issuedYearOptions.map((value) => ({ label: value, value })), onChange: setIssuedYear },
            { label: "Dispute", value: disputeFilter, options: [{ label: "Any", value: "Any" }, { label: "Yes", value: "Yes" }, { label: "No", value: "No" }], onChange: setDisputeFilter }
          ]}
          note={`${filtered.length} of ${schools.length} shown`}
        />
      }
      columns={[
        {
          key: "school",
          header: "School",
          render: (school) => (
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-(--color-bg-subtle) font-(--font-mono) text-[12px] font-black text-(--color-text-primary)">
                {initials(school.name)}
              </span>
              <Link href={`/super-admin/schools/${school.id}`} className="font-bold text-(--color-text-primary) hover:text-(--color-text-accent)">
                {school.name}
              </Link>
            </div>
          )
        },
        {
          key: "address",
          header: "Address",
          render: (school) =>
            school.subdomain ? (
              <span className="rounded-[5.5px] bg-(--color-bg-subtle) px-2 py-1 font-(--font-mono) text-[11px] text-(--color-text-primary)">{school.subdomain}</span>
            ) : (
              <span className="text-[11px] font-semibold text-(--color-warning)">Not assigned</span>
            )
        },
        {
          key: "state",
          header: "State",
          render: (school) => {
            const record = recordBySchoolId.get(school.id);
            if (!record) return <span className="text-[11px] text-(--color-text-muted)">Not yet in registry</span>;
            const tone = registryStateTone[record.state] ?? registryStateTone.LIVE;
            return (
              <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>
                {tone.label}
              </span>
            );
          }
        },
        {
          key: "issued",
          header: "Issued",
          render: (school) => {
            const record = recordBySchoolId.get(school.id);
            return formatDate(record?.issuedAt ?? school.createdAt);
          }
        },
        {
          key: "note",
          header: "Note",
          render: (school) => {
            const record = recordBySchoolId.get(school.id);
            const note = record?.state === "HELD" && record.releaseEligibleAt ? `Account closed. Held until ${formatDate(record.releaseEligibleAt)}, then released.` : (record?.reservedReason ?? record?.changeReason);
            return note ? <span className="text-[11px] text-(--color-text-secondary)">{note}</span> : <span className="text-(--color-text-muted)">—</span>;
          }
        },
        {
          key: "history",
          header: "",
          render: (school) => (
            <Link href={`/super-admin/audit-logs?schoolId=${school.id}`} className="text-[11px] font-semibold text-(--color-text-accent) underline">
              History
            </Link>
          )
        },
        {
          key: "actions",
          header: "Actions",
          render: (school) => (
            <ResourceActionDialog
              triggerLabel="Change address"
              title={`Change web address — ${school.name}`}
              description="Super Admin only. Creates a 90-day redirect from the old address and notifies every user of the school. The bar is deliberately high — every invitation already sent carries the old address."
              endpoint="/api/super-admin/web-address-registry/records/change"
              variant="menu"
              submitLabel="Change address"
              confirmLabel="Confirm change"
              confirmMessage="This immediately updates the school's live web address and starts a 90-day redirect."
              fields={[
                { name: "schoolId", label: "School", type: "select", defaultValue: school.id, options: [{ label: school.name, value: school.id }] },
                { name: "newAddress", label: "New address", placeholder: "for example queens-ibadan", required: true },
                { name: "addressCheck", label: "Check", type: "static", compute: (values) => addressProblem(values.newAddress ?? "", school.country) ?? (values.newAddress?.trim() ? "Looks fine. Whether somebody already holds it is checked when you review." : ADDRESS_RULE) },
                { name: "reason", label: "Reason", type: "textarea", required: true }
              ]}
            />
          )
        }
      ]}
    />
  );
}

/** The words no school may hold, with why and where. */
export function ReservedWordsTable({ records }: { records: RegistryRecord[] }) {
  const [search, setSearch] = useState("");
  const [country, setCountry] = useState("Any");
  const words = records.filter((record) => record.state === "RESERVED" || record.state === "BLOCKED");
  const countries = ["Any", ...Array.from(new Set(words.map((record) => record.countryScope))).sort()];
  /* A country's list is its own words and the ones that apply everywhere: both bind a school there. */
  const filtered = words.filter((record) => (!search.trim() || record.address.includes(search.trim().toLowerCase())) && (country === "Any" || record.countryScope === country || record.countryScope === "All countries"));
  return (
    <TableCard
      title="Reserved and blocked words"
      description="No school can be given an address that uses one of these."
      items={filtered}
      getRowKey={(record) => record.id}
      emptyState="No words match this filter."
      filterBar={
        <TableFilterBar
          search={{ value: search, onChange: setSearch, placeholder: "Search words" }}
          filters={[{ label: "Country", value: country, options: countries.map((value) => ({ label: value, value })), onChange: setCountry }]}
        />
      }
      columns={[
        { key: "word", header: "Word", render: (record) => <span className="font-(--font-mono) text-(--color-text-primary)">{record.address}</span> },
        { key: "country", header: "Applies in", render: (record) => record.countryScope },
        { key: "why", header: "Why", render: (record) => record.reservedReason ?? "—" },
        { key: "state", header: "State", render: (record) => <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: registryStateTone[record.state]?.bg, color: registryStateTone[record.state]?.fg }}>{registryStateTone[record.state]?.label}</span> }
      ]}
    />
  );
}
