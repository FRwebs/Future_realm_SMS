import { isOwnerRole, isPlatformRole } from "../../../src/lib/auth/role-architecture";
import { prisma } from "../../../src/lib/db/prisma";
import { feeSightOf, ownSight, TEMPLATE_FEES, widestSight, type FeeSight } from "../../../src/lib/domain/fee-sight";
import { roleTemplateFor } from "../../../src/lib/modules/school-access";
import { isOwnRole } from "./added-roles";

/** What each of these added roles lets somebody see of the fees: a school's own role says so itself, a built-in one follows its template. */
export async function addedRoleSights(schoolId: string, roles: Array<{ id: string; isSystem: boolean; systemRole: string | null }>): Promise<FeeSight[]> {
  if (!roles.length) return [];
  const rows = await prisma.configurationItem.findMany({ where: { schoolId, resource: "role-profiles", code: { in: roles.filter((role) => !role.isSystem).map((role) => role.id) }, deletedAt: null }, select: { code: true, data: true } });
  const said = new Map(rows.map((row) => [row.code, (row.data as { fees?: string } | null)?.fees]));
  return roles.map((role) => feeSightOf(role.isSystem ? TEMPLATE_FEES[roleTemplateFor(role.systemRole as never) ?? ""] : said.get(role.id)));
}

/** The one answer to "may this person be sent fee amounts?" — read fresh, so a role taken off them counts on their very next request. */
export async function feeSightFor(person: { userId: string; schoolId: string; role: string }): Promise<FeeSight> {
  if (isPlatformRole(person.role)) return "amounts";
  const { userId, schoolId } = person;
  const user = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null }, select: { role: true } });
  const role = user?.role ?? person.role;
  if (isOwnerRole(role)) return "amounts";
  const [profile, assignments] = await Promise.all([
    prisma.configurationItem.findFirst({ where: { schoolId, resource: "access-profiles", code: userId, deletedAt: null }, select: { data: true } }),
    prisma.userRoleAssignment.findMany({ where: { schoolId, userId, role: { deletedAt: null } }, select: { role: { select: { id: true, isSystem: true, systemRole: true } } } })
  ]);
  const added = await addedRoleSights(schoolId, assignments.map((item) => item.role).filter((held) => !isOwnRole(held, role)));
  return widestSight(ownSight(roleTemplateFor(role as never), profile?.data as { fees?: string; feesSet?: boolean } | null), ...added);
}
