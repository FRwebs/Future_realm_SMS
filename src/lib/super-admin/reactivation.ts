import type { ResourceField } from "@/components/forms/resource-form";

/** How long a reactivation lasts. The same words go to the server, which reads them (`reactivationEnd`). */
export const REACTIVATION_LENGTHS = ["Indefinitely", "7 days", "14 days", "30 days", "90 days", "Until a date"] as const;

/** The two fields every status dialog carries: they matter only when the new status is Active. */
export const REACTIVATION_FIELDS: ResourceField[] = [
  {
    name: "duration",
    label: "If the new status is Active — for how long",
    type: "select",
    defaultValue: "Indefinitely",
    options: REACTIVATION_LENGTHS.map((value) => ({ label: value, value })),
    showWhen: { field: "status", equals: ["ACTIVE"] },
    note: "Indefinitely keeps the school active until somebody changes it. A period suspends the school again by itself when it ends, and the owner is told.",
  },
  { name: "until", label: "End date, when “Until a date” is chosen", type: "date", showWhen: [{ field: "status", equals: ["ACTIVE"] }, { field: "duration", equals: ["Until a date"] }], note: "The school stays active through this day." },
];
