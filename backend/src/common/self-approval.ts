import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import { isOwnerRole } from "../../../src/lib/auth/role-architecture";
import type { SessionPayload } from "../../../src/lib/auth/session-core";
import { prisma } from "../../../src/lib/db/prisma";
import { flag } from "../../../src/lib/domain/flag";
import { ConfigStore } from "../modules/staff-access/staff-access.shared";

/**
 * One rule for segregation of duties: nobody decides what they asked for or entered. Where nobody else at the school could decide it,
 * the Proprietor may record a standing exception; each decision made under it says so, on the item and in the audit.
 */

export const SELF_LABEL = "Self-approved under exception";

type Exception = { by: string; reason: string; at: string };

const store = (schoolId: string) => new ConfigStore(schoolId, "approval-exception");

export async function standingException(schoolId: string): Promise<Exception | null> {
  return (await store(schoolId).get<Exception>("self"))?.data ?? null;
}

/** Refuses unless this is the school's only authority and the standing exception is recorded. Returns the words to write on the decision. */
export async function assertMayDecideOwn(schoolId: string, someoneElseCan: boolean, what: string): Promise<string> {
  if (someoneElseCan) throw new BadRequestException(`${what}, so someone else must decide it.`);
  if (!(await standingException(schoolId))) {
    throw new BadRequestException(`${what}, and nobody else here can decide it. The Proprietor can record a standing exception under Approvals & Workflow › Workflow, or give another person the right to approve.`);
  }
  return SELF_LABEL;
}

export async function setException(session: SessionPayload, body: unknown) {
  if (!isOwnerRole(session.role)) throw new ForbiddenException("Only the Proprietor records or withdraws a standing exception.");
  const input = z.object({ allow: flag(), reason: z.string().trim().min(8, "Say why, in a sentence.") }).parse(body);
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { firstName: true, lastName: true } });
  const by = `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim() || "The Proprietor";
  if (input.allow) await store(session.schoolId).put("self", "self", { by, reason: input.reason, at: new Date().toISOString() });
  else await store(session.schoolId).remove("self");
  await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.SETTINGS_UPDATE, entityType: "ApprovalException", entityId: "self", metadata: { summary: input.allow ? "Standing exception recorded: the only authority may approve their own work" : "Standing exception withdrawn", reason: input.reason } } });
  return { allow: input.allow };
}
