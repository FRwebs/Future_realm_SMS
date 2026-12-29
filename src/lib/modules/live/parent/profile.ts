import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { name as nameCell, row, text } from "@/lib/modules/panels";
import type { DrawerSpec, FormField, ListItem, PanelFact, PanelTone, TableRow } from "@/lib/modules/panels";
import { PW, dLong, loadMe, stillHere } from "@/lib/modules/live/parent/shared";
import type { ParentContent } from "@/lib/modules/live/parent/shared";

type Pending = { id: string; type: string; detail: string; state: string; owner: string | null; role: string | null; opened: string };
type Kid = {
  id: string; name: string; title: string; first: string; initials: string; admissionNumber: string;
  dob: string; gender: string; arm: string; level: string; tutor: string | null; house: string | null;
  boarding: { boarder: boolean; where: string }; enrolled: string; status: string; left?: boolean;
  health: { bloodGroup: string | null; genotype: string | null; allergies: string | null; conditions: string | null; notes: string | null } | null;
  collectors: Array<{ id: string; name: string; relation: string; phone: string | null; hasPhoto: boolean; until: string | null; kind: "guardian" | "named"; authorised: boolean }>;
  guardians: Array<{ id: string; name: string; relation: string; primary: boolean; me: boolean; phone: string | null; email: string | null }>;
  documents: Array<{ id: string; label: string; fileName: string; source: string; on: string; checked: boolean; declined?: string | null; note: string | null; hasFile: boolean; size: number }>;
  pending: Pending[];
};
type Profile = { school: { name: string; short: string; place: string; curriculum: string }; children: Kid[] };

const SHIELD = "M12 3.2 19 6v6c0 4-3 7.4-7 8.3-4-.9-7-4.3-7-8.3V6zM9.3 12l2 2 3.4-3.7";
const TABS = ["Details", "Health", "Collection", "Family", "Documents"];
const CHANGES = ["Name", "Date of birth", "Gender", "Home address", "Health information", "Class or house", "Something else"];
// The same names the school's checklist uses, so an upload fills the line the school is waiting on.
const DOCUMENTS = ["Birth certificate", "Photograph", "Immunisation record", "Previous school report", "Transfer certificate", "Medical letter", "Other"];
const RELATIONS = ["Mother", "Father", "Grandparent", "Aunt or uncle", "Sibling (adult)", "Family friend", "Driver", "Other"];
const none = (value: string | null | undefined, word = "None recorded") => (value?.trim() ? value.trim() : word);
const initialsOf = (value: string) => value.split(/\s+/).map((part) => part[0] ?? "").join("").slice(0, 2).toUpperCase();

export async function profilePage(child: string, query: Record<string, string | undefined>): Promise<ParentContent> {
  const [, data] = await Promise.all([loadMe(), apiGet(`${PW}/profile?child=${encodeURIComponent(child)}`, observe<Profile>(localContracts["src/lib/modules/live/parent/profile.ts#1964de19"]))]);
  const one = child === "all" ? null : data.children.find((entry) => entry.id === child) ?? null;
  return one ? childProfile(one, data.school, query) : familyProfile(data);
}

/** A correction is a request, never an edit: the school corrects its own record and keeps the history. */
export function correctionDrawer(kids: Array<Pick<Kid, "id" | "first" | "name">>, chosen?: Pick<Kid, "id" | "first" | "name">, what?: string): DrawerSpec {
  const fields: FormField[] = [
    ...(chosen ? [] : [{ kind: "select", label: "Which child?", required: true, value: kids[0]?.name ?? "", options: kids.map((kid) => kid.name) } as FormField]),
    { kind: "select", label: "What needs changing?", required: true, value: what ?? CHANGES[0]!, options: CHANGES },
    { kind: "area", label: "What should it say?", required: true, value: "", placeholder: "The right spelling, date or detail — in your own words" },
    { kind: "text", label: "What backs it up?", optional: true, value: "", placeholder: "For example: birth certificate, seen at the office" },
  ];
  return {
    kicker: "Child profile", title: chosen ? `Ask for a correction to ${chosen.first}’s record` : "Ask for a correction", mode: "form",
    sub: "The school checks it and changes its own record. You can follow the request under Requests.",
    fields, confirmTitle: "Send this to the school?",
    commitLabel: "Send the request", commitDone: "Sent to the school",
    commitDoneBody: "The record changes only when the school accepts it. You can follow it under Requests.",
    submit: {
      endpoint: "/api/v1/parent-portal/ws/profile/requests", method: "POST",
      map: { "What needs changing?": "what", "What should it say?": "change", "What backs it up?": "evidence", ...(chosen ? {} : { "Which child?": "child" }) },
      body: chosen ? { child: chosen.id } : {},
      ...(chosen ? {} : { encode: { "Which child?": Object.fromEntries(kids.map((kid) => [kid.name, kid.id])) } }),
    },
  };
}

function personDrawer(kid: Kid): DrawerSpec {
  return {
    kicker: "Collection", title: `Someone new to collect ${kid.first}`, mode: "form",
    sub: "The school checks them before the gate will release your child. Someone new for one day only? Send a note from Requests.",
    fields: [
      { kind: "text", label: "Their full name", required: true, value: "" },
      { kind: "select", label: "Who are they to " + kid.first + "?", required: true, value: RELATIONS[0]!, options: RELATIONS },
      { kind: "text", label: "Their phone number", required: true, value: "", placeholder: "A number the gate can call" },
      { kind: "file", label: "Their photograph", optional: true, accept: "image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif", hint: "A clear photo of their face, straight off a phone — it is shrunk here before it is sent, iPhone photos included. The gate checks people against it; without one the school has to take it before they can collect." } as FormField,
    ],
    confirmTitle: "Send this to the school?",
    commitLabel: "Send the request", commitDone: "Sent to the school",
    commitDoneBody: "They are added once the school has checked them. You can follow it under Requests.",
    submit: {
      endpoint: "/api/v1/parent-portal/ws/profile/requests", method: "POST",
      body: { child: kid.id, what: "Add a collection person" },
      nest: { "Their full name": ["person", "name"], ["Who are they to " + kid.first + "?"]: ["person", "relation"], "Their phone number": ["person", "phone"], "Their photograph": ["person", "photo"] },
    },
  };
}

/** Taking a named person off the list takes effect at once — the gate stops releasing the child to them from this moment. */
function removePersonDrawer(kid: Kid, person: Kid["collectors"][number]): DrawerSpec {
  return {
    mode: "commit", tone: "attention", kicker: "Collection", title: `Take ${person.name} off ${kid.first}’s collection list?`,
    sub: `From now on the gate will not release ${kid.first} to ${person.name}. You can add them again later, and the school checks them again.`,
    confirmTitle: "Remove them now?", commitLabel: "Remove them", commitDone: "Removed",
    commitDoneBody: `${person.name} can no longer collect ${kid.first}. The school has a record of who removed them and when.`,
    submit: { endpoint: `/api/v1/parent-portal/ws/profile/collectors/${person.id}/remove`, method: "POST", body: { child: kid.id } },
  };
}

/** The honest version of an upload: what it is and what it is called are kept; the paper stays with the family until the registrar asks. */
function uploadDrawer(kids: Kid[], chosen?: Kid): DrawerSpec {
  return {
    kicker: "Documents", title: chosen ? `A document for ${chosen.first}’s record` : "A document for the record", mode: "form",
    sub: "The registrar checks it before it counts. Attach a scan or a clear photo of the paper — a photo straight off a phone is fine — or leave it off and bring the paper to the office.",
    fields: [
      ...(chosen ? [] : [{ kind: "select", label: "Which child?", required: true, value: kids[0]?.name ?? "", options: kids.map((kid) => kid.name) } as FormField]),
      { kind: "select", label: "What is it?", required: true, value: DOCUMENTS[0]!, options: DOCUMENTS },
      { kind: "file", label: "The paper", optional: true, hint: "A scan or a photo. It is kept on the child’s record and only you and the school can open it." } as FormField,
      { kind: "text", label: "A note for the registrar", optional: true, value: "" },
    ],
    confirmTitle: "Put this on the record?",
    commitLabel: "Add to the record", commitDone: "Added, being checked",
    commitDoneBody: "It shows as Being checked until the registrar has seen it.",
    submit: {
      endpoint: "/api/v1/parent-portal/ws/profile/documents", method: "POST",
      map: { "What is it?": "type", "The paper": "file", "A note for the registrar": "note", ...(chosen ? {} : { "Which child?": "child" }) },
      body: chosen ? { child: chosen.id } : {},
      ...(chosen ? {} : { encode: { "Which child?": Object.fromEntries(kids.map((kid) => [kid.name, kid.id])) } }),
    },
  };
}

const requestItem = (item: Pending, kid: Kid, withChild: boolean): ListItem => ({
  label: `${withChild ? `${kid.first} · ` : ""}${item.type}`,
  sub: `${item.detail.length > 90 ? `${item.detail.slice(0, 88)}…` : item.detail} · ${item.owner ? `With ${item.owner}${item.role ? `, ${item.role}` : ""}` : /resolved|declined/i.test(item.state) ? "Answered by the school" : "Not yet with anyone"} · sent ${dLong(item.opened)}`,
  pill: item.state, tone: "progress",
  href: "/portals/parent/requests",
});

function familyProfile(data: Profile): ParentContent {
  const { school, children: all } = data;
  const kids = stillHere(all);
  const gone = all.filter((kid) => !kids.includes(kid));
  const changing: ListItem[] = kids.flatMap((kid) => [
    ...kid.pending.map((item) => requestItem(item, kid, true)),
    ...kid.documents.filter((doc) => !doc.checked).map((doc): ListItem => ({
      label: `${kid.first} · ${doc.label}`, sub: `${doc.source === "Uploaded by the family" ? "Uploaded by you" : doc.source || "Added"} · ${dLong(doc.on)}${doc.declined ? ` · Declined: ${doc.declined}` : ""}`, pill: doc.declined ? "Declined" : "Being checked", tone: doc.declined ? "attention" : "submitted",
      href: `/portals/parent/profile?child=${kid.id}&tab=Documents`,
    })),
  ]);
  const health: ListItem[] = kids.map((kid) => ({
    label: `${kid.first} · allergies: ${none(kid.health?.allergies, "none recorded").toLowerCase()}`,
    sub: `Conditions: ${none(kid.health?.conditions, "none recorded").toLowerCase()}`,
    href: `/portals/parent/profile?child=${kid.id}&tab=Health`,
  }));

  return {
    eyebrow: "Whole family", title: "Child profiles",
    desc: "What each school holds. To change anything, send a request.",
    primary: { label: "Request a correction", drawer: correctionDrawer(kids) },
    rows: [
      row("1fr", [{
        type: "table", title: "On record at each school", noun: "child", nounPlural: "children", dense: true,
        head: ["Child", "Class", "School", "Boarding", "Date of birth", "Collection", ""],
        rows: kids.map((kid): TableRow => {
          const dobAsked = kid.pending.some((item) => /date of birth/i.test(item.detail));
          return {
            href: `/portals/parent/profile?child=${kid.id}`,
            keywords: `${kid.name} ${kid.admissionNumber} ${kid.arm}`,
            cells: [
              nameCell(kid.name, kid.admissionNumber, { avatar: false }),
              nameCell(kid.arm, kid.tutor ? `Form master · ${kid.tutor}` : kid.level, { avatar: false }),
              nameCell(school.name, school.place, { avatar: false }),
              nameCell(kid.boarding.boarder ? "Boarder" : "Day student", kid.boarding.boarder ? kid.boarding.where : kid.house ?? "", { avatar: false }),
              nameCell(dLong(kid.dob), dobAsked ? "Correction requested" : "", { avatar: false }),
              text(`${kid.collectors.length} ${kid.collectors.length === 1 ? "person" : "people"}`),
              { kind: "action", label: "Open", href: `/portals/parent/profile?child=${kid.id}` },
            ],
          };
        }),
        empty: "No child is linked to your account yet.",
      }]),
      ...(gone.length ? [row("1fr", [{
        type: "list", title: "Left the school", sub: "Their past records stay here to read.", empty: "",
        items: gone.map((kid): ListItem => ({ label: kid.name, sub: kid.admissionNumber, pill: "Left the school", tone: "neutral", href: `/portals/parent/profile?child=${kid.id}` })),
      }])] : []),
      row("minmax(0,1fr) minmax(0,1fr)", [
        { type: "list", title: "Being checked or changed", sub: "Corrections and documents the school is working on.", items: changing, empty: "Nothing is being changed." },
        { type: "list", title: "Health notes the school holds", sub: "Open a child for the full health record.", items: health, empty: "No child is linked to your account yet." },
      ]),
    ],
  };
}

function childProfile(kid: Kid, school: Profile["school"], query: Record<string, string | undefined>): ParentContent {
  const tab = TABS.includes(query.tab ?? "") ? query.tab! : TABS[0]!;
  const head = {
    eyebrow: `${kid.admissionNumber} · ${school.name}`, title: kid.title,
    tabs: TABS.map((label) => ({ label })), tab,
    desc: `What ${school.name} holds about ${kid.first}. To change it, send a request.`,
    primary: { label: "Request a correction", drawer: correctionDrawer([kid], kid) },
  };

  if (tab === "Health") {
    const h = kid.health;
    const facts: PanelFact[] = h
      ? [
          ["Blood group", none(h.bloodGroup)], ["Genotype", none(h.genotype)], ["Allergies", none(h.allergies)],
          ["Conditions", none(h.conditions)], ["Notes", none(h.notes, "Nothing further recorded")],
        ]
      : [];
    return {
      ...head,
      rows: [
        row("1fr", [h
          ? { type: "facts", title: "Health and welfare", sub: "As the school’s health record stands today.", per: 3, facts }
          : { type: "note", tone: "neutral", title: "No health record is held yet", body: `${school.name} has not recorded anything about ${kid.first}’s health. If something should be known, send a correction so the nurse can add it.` }]),
        row("1fr", [{ type: "note", tone: "sensitive", icon: SHIELD, title: "Sensitive information", body: `This is health information about ${kid.first}. You cannot edit it here — send a request and the school changes its own record.` }]),
      ],
    };
  }

  if (tab === "Collection") {
    return {
      ...head,
      primary: { label: "Add a person", drawer: personDrawer(kid) },
      rows: [row("1fr", [{
        type: "list", title: `Authorised to collect ${kid.first}`,
        sub: "The gate checks each person against the school’s list. Someone new, even for one day? Use Add a person.",
        items: kid.collectors.map((person): ListItem => ({
          lead: { value: initialsOf(person.name), tone: "neutral" },
          label: person.name,
          sub: person.kind === "guardian"
            ? `${person.relation}${person.phone ? ` · ${person.phone}` : ""} · on ${kid.first}’s record`
            : `${person.relation} · ${person.phone}${person.hasPhoto ? " · photograph on file" : " · no photograph yet"}`,
          pill: !person.authorised ? "Needs a photograph" : person.until ? `Until ${dLong(person.until)}` : "Authorised", tone: person.authorised ? "positive" : "attention",
          // A person the family named can be taken off at once; a guardian is the school's record, changed through the school.
          ...(person.kind === "named" ? { viewLabel: "Remove", drawer: removePersonDrawer(kid, person) } : {}),
        })),
        empty: `Nobody is on ${kid.first}’s collection list yet. Add the people who may collect them.`,
      }])],
    };
  }

  if (tab === "Family") {
    return {
      ...head,
      rows: [row("1fr", [{
        type: "list", title: `Guardians linked to ${kid.first}`,
        sub: "Each guardian has their own login and settings. You see who is linked, not how to reach them.",
        items: kid.guardians.map((person): ListItem => ({
          lead: { value: initialsOf(person.name), tone: person.me ? "positive" : "neutral" },
          label: person.me ? `${person.name} · you` : person.name,
          sub: [person.relation, person.primary ? "primary contact" : "secondary contact", person.phone, person.email].filter(Boolean).join(" · "),
          pill: "Linked", tone: "positive",
        })),
        empty: "No guardian is linked to this child.",
      }])],
    };
  }

  if (tab === "Documents") {
    return {
      ...head,
      primary: { label: "Add a document", drawer: uploadDrawer([kid], kid) },
      rows: [row("1fr", [{
        type: "list", title: `On ${kid.first}’s record`, sub: "Anything you add shows as Being checked until the registrar has seen it.",
        items: kid.documents.map((doc): ListItem => ({
          label: doc.label,
          sub: [doc.source === "Uploaded by the family" ? "Uploaded by you" : doc.source || "Held by the school", dLong(doc.on), doc.hasFile ? `${doc.fileName} · ${Math.max(1, Math.round(doc.size / 1024))} KB` : doc.source === "Uploaded by the family" ? "No file attached" : "", doc.declined ? `Declined: ${doc.declined}` : "", doc.note].filter(Boolean).join(" · "),
          pill: doc.checked ? "Accepted" : doc.declined ? "Declined" : "Being checked", tone: doc.checked ? "positive" : doc.declined ? "attention" : "submitted",
          ...(doc.hasFile ? { viewLabel: "Open", href: `/api/v1/parent-portal/ws/profile/documents/${doc.id}/file` } : {}),
        })),
        empty: `No document is on ${kid.first}’s record yet.`,
      }])],
    };
  }

  // A request the family has sent about a detail is said beside that detail, not in a list of its own.
  const asked = (what: string) => kid.pending.find((item) => item.detail.startsWith(`${what} for `));
  const hint = (what: string) => { const found = asked(what); return found ? `A correction is with ${found.owner ?? "the school"}` : ""; };
  const mark = (what: string): PanelTone | "" => (asked(what) ? "submitted" : "");
  const facts: PanelFact[] = [
    ["Full name", kid.name, hint("Name"), mark("Name")], ["Admission number", kid.admissionNumber],
    ["Date of birth", dLong(kid.dob), hint("Date of birth"), mark("Date of birth")],
    ["Gender", kid.gender, hint("Gender"), mark("Gender")], ["Class", kid.arm, kid.level || hint("Class or house"), mark("Class or house")],
    ["Form master", kid.tutor ?? "Not assigned yet"], ["House", kid.house ?? "Not assigned"], ["Boarding", kid.boarding.boarder ? "Boarder" : "Day student", kid.boarding.where],
    ["Enrolled", dLong(kid.enrolled)], ["School", school.name, school.place], ["Curriculum", school.curriculum || "Not recorded"],
    ["Status", kid.status === "ACTIVE" ? "Enrolled" : kid.status.charAt(0) + kid.status.slice(1).toLowerCase(), "", kid.status === "ACTIVE" ? "positive" : "attention"],
  ];
  return { ...head, rows: [row("1fr", [{ type: "facts", title: "Identity", per: 4, facts }])] };
}
