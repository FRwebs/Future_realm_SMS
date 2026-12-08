import { roleLabels } from "../../../src/lib/auth/roles";
import { prisma } from "../../../src/lib/db/prisma";
import type { Role } from "../../../src/lib/domain/types";
import { standingException } from "./self-approval";

/**
 * Said before a request is sent: which people at this school can actually decide it. A role nobody holds is not an answer, so where there
 * is nobody it says that, and what to do about it. Pass the same roles the module's own deciding step checks.
 */

export type Decider = { id: string; firstName: string; lastName: string; role: string };

export type WhoDecides = {
  nobody: boolean;
  /** The people by name, or "Nobody but you". */
  line: string;
  note: string;
  facts: Array<[string, string, string]>;
  canSend: boolean;
};

const roleName = (role: string) => roleLabels[role as Role] ?? role.toLowerCase().replace(/_/g, " ");

export async function peopleHolding(schoolId: string, roles: Iterable<string>, exceptId: string): Promise<Decider[]> {
  const rows = await prisma.user.findMany({
    where: { schoolId, isActive: true, deletedAt: null, id: { not: exceptId }, role: { in: Array.from(roles) as never[] } },
    select: { id: true, firstName: true, lastName: true, role: true },
    orderBy: { firstName: "asc" },
  });
  return rows.map((row) => ({ ...row, role: String(row.role) }));
}

/**
 * `exception` is false where the school's standing exception does not reach — leave, which nobody ever approves for themselves.
 * `twoSteps` is for a decision that needs two different people once a family has seen the result.
 */
export async function sayWhoDecides(schoolId: string, people: Decider[], o: { exception?: boolean; twoSteps?: boolean } = {}): Promise<WhoDecides> {
  if (people.length) {
    const line = `${people.slice(0, 3).map((person) => `${person.firstName} ${person.lastName} (${roleName(person.role)})`).join(", ")}${people.length > 3 ? ` and ${people.length - 3} more` : ""}`;
    const short = o.twoSteps && people.length < 2 ? " A result a family has already seen needs a second person as well, and there is only this one." : "";
    return { nobody: false, line, note: `Nothing changes until one of them decides.${short}`, facts: [["Who can decide it", line, "Anyone but you"]], canSend: true };
  }
  const exception = o.exception !== false;
  const excepted = exception && Boolean(await standingException(schoolId));
  const note = excepted
    ? "Nobody else here can decide this, so you will decide it yourself under the standing exception. The record and the audit log will say so."
    : exception
      ? "Nobody else here can decide this. It will wait until you give another person the right to approve (Staff & Access), or the Proprietor records a standing exception (Approvals & Workflow › Workflow)."
      : "Nobody else here can decide this. Add a person who can in Staff & Access, or it will wait.";
  return {
    nobody: true,
    line: "Nobody but you",
    note,
    facts: [["Who can decide it", "Nobody but you", excepted ? "A standing exception is recorded" : exception ? "No standing exception is recorded" : "Nobody decides their own"]],
    canSend: true,
  };
}
