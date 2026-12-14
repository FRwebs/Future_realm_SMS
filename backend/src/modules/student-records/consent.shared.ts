import { BadRequestException } from "@nestjs/common";
import { prisma } from "../../../../src/lib/db/prisma";
import { RETIRED_CHANNEL_BLOCKS, WITHOUT_CHANNEL_CONSENT } from "../../common/duty-to-tell";

/**
 * The consents a school needs are not a fixed list — they are a list it owns, and every coverage
 * figure on the Consent tab is counted against it. Until a school defines its own, these five.
 */
export type ConsentType = {
  code: string; name: string; short: string; who: string; required: boolean; covers: string; blocks: string;
  /** "child": answered separately for each child. "family": one answer from the guardian, whatever the number of children. */
  scope: "child" | "family";
  /** The basis on which the school holds the record at all: a parent cannot switch it off in the portal, and is pointed to the school. Every other consent can be withdrawn there as easily as it was given. */
  basis: boolean;
  /** The wording a guardian answered: the day the school last edited this consent, or "standard" for the built-in one. */
  version: string;
};

/**
 * A student under 18 signs in only once a guardian has agreed to it. It is built in — every school's list has it, whatever the
 * school has defined for itself — because the rule is the law's, not the school's.
 */
const STUDENT_ACCOUNT: ConsentType = {
  code: "student-account", name: "Student account", short: "Account", who: "Every guardian of a student under 18", required: true,
  covers: "Your child having their own sign-in to the student portal", blocks: "Your child cannot sign in to the student portal",
  scope: "child", basis: false, version: "standard"
};

export const CONSENT_DEFAULTS: ConsentType[] = [
  { code: "core", name: "Core record processing", short: "Core", who: "Every guardian", required: true, covers: "Holding and processing the child's record", blocks: "Nothing can be published to this family", scope: "child", basis: true, version: "standard" },
  { code: "health", name: "Health and welfare", short: "Health", who: "Every guardian", required: true, covers: "Medical, dietary and sick-bay records", blocks: "No health note can be held", scope: "child", basis: false, version: "standard" },
  { code: "photo", name: "Photography and image use", short: "Photo", who: "Every guardian", required: false, covers: "Photographs, video and the website", blocks: "Excluded from every publication", scope: "child", basis: false, version: "standard" },
  { code: "third-party", name: "Result publication to third parties", short: "3rd party", who: "Exam candidates", required: false, covers: "WAEC, NECO, IGCSE and equivalents", blocks: "Entries cannot be forwarded", scope: "child", basis: false, version: "standard" },
  STUDENT_ACCOUNT,
  { code: "channels", name: "Notification channels", short: "Channels", who: "Every guardian", required: true, covers: "SMS, email and WhatsApp", blocks: WITHOUT_CHANNEL_CONSENT, scope: "family", basis: false, version: "standard" }
];

export async function loadConsentTypes(schoolId: string): Promise<ConsentType[]> {
  const rows = await prisma.configurationItem.findMany({ where: { schoolId, resource: "consent-types", deletedAt: null }, orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }] });
  if (!rows.length) return CONSENT_DEFAULTS;
  const own: ConsentType[] = rows.map((row) => {
    const data = (row.data ?? {}) as Record<string, unknown>;
    return {
      code: row.code ?? row.id,
      name: row.name,
      short: String(data.short ?? row.name.split(/\s+/)[0]),
      who: String(data.who ?? "Every guardian"),
      required: Boolean(data.required),
      covers: String(data.covers ?? ""),
      // What this consent withholds is a fact about the software, not a school's copy: a list set up before the correction
      // still promises that only an emergency gets through. Only the retired wording is replaced; a school's own stands.
      blocks: String(data.blocks ?? "").trim() === RETIRED_CHANNEL_BLOCKS ? WITHOUT_CHANNEL_CONSENT : String(data.blocks ?? ""),
      // A school's own consent is answered per child unless it says otherwise; only notification channels belong to the guardian.
      scope: data.scope === "family" || (data.scope === undefined && (row.code ?? row.id) === "channels") ? "family" : "child",
      // Only the consent that lets the school hold the record at all is the school's to change; the school may mark another the same way.
      basis: data.basis === undefined ? (row.code ?? row.id) === "core" : Boolean(data.basis),
      version: row.updatedAt.toISOString().slice(0, 10)
    };
  });
  return own.some((type) => type.code === STUDENT_ACCOUNT.code) ? own : [...own, STUDENT_ACCOUNT];
}

/** The child a consent answer is about, or "" for one that belongs to the guardian. */
export const FAMILY_LEVEL = "";

export const answerKey = (guardianId: string, typeCode: string, studentId: string = FAMILY_LEVEL) => ({ guardianId_typeCode_studentId: { guardianId, typeCode, studentId } });

/**
 * What a family has said, folded to one answer for a consent that is asked per child: given only when every child has it,
 * withdrawn when any child's is, and otherwise not given. The school's register of families reads this; a child's own page
 * reads the child's row.
 */
export function familyAnswer(rows: Array<{ status: string }>, children: number): "GIVEN" | "WITHDRAWN" | "NOT_GIVEN" {
  if (rows.some((row) => row.status === "WITHDRAWN")) return "WITHDRAWN";
  return children > 0 && rows.filter((row) => row.status === "GIVEN").length >= children ? "GIVEN" : "NOT_GIVEN";
}

/**
 * What a guardian signs at enrolment, however the child is enrolled. It is signed for this child: a sibling already at the school keeps
 * the answer, and the date, it already had, and the guardian's own notification channels are asked once and never rewritten by a later child.
 */
/** How the person at the desk was given consent, as the form words it, and as the record keeps it. */
export const CONSENT_MEANS: Record<string, string> = { "In person": "IN_PERSON", "On a signed form": "PAPER", "By phone, noted here": "PHONE" };
export const CONSENT_MEANS_CHOICES = Object.keys(CONSENT_MEANS);

/** The means a form named, or a refusal saying it must be named: consent is never recorded as given "in person" because nobody was asked. */
export function consentMeansOf(value: string | undefined | null): string {
  const means = value ? CONSENT_MEANS[value] : undefined;
  if (!means) throw new BadRequestException("Say how the guardian gave consent — in person, on a signed form, or by phone.");
  return means;
}

export async function recordEnrolmentConsent(db: Pick<typeof prisma, "familyConsent">, entry: { schoolId: string; guardianId: string; studentId: string; labels: string[]; userId: string; means: string }) {
  const { schoolId, guardianId, userId, means } = entry;
  const code = (label: string) =>
    label.startsWith("Core record") ? "core" : label.startsWith("Health") ? "health" : label.startsWith("Photography") ? "photo" : label.startsWith("Result publication") ? "third-party" : label.startsWith("Notification") ? "channels" : label.toLowerCase().replace(/[^a-z]+/g, "-");
  const types = await loadConsentTypes(schoolId);
  for (const label of entry.labels) {
    const typeCode = code(label);
    const type = types.find((item) => item.code === typeCode);
    const studentId = type?.scope === "family" ? FAMILY_LEVEL : entry.studentId;
    const key = answerKey(guardianId, typeCode, studentId);
    if (studentId === FAMILY_LEVEL && (await db.familyConsent.findUnique({ where: key }))?.status === "GIVEN") continue;
    await db.familyConsent.upsert({
      where: key,
      update: { status: "GIVEN", means, recordedById: userId, recordedAt: new Date(), noticeVersion: type?.version ?? "standard" },
      create: { schoolId, guardianId, typeCode, studentId, status: "GIVEN", means, recordedById: userId, noticeVersion: type?.version ?? "standard" }
    });
  }
}
