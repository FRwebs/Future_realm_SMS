import { Logger } from "@nestjs/common";

import type { SessionPayload } from "../../../src/lib/auth/session-core";
import { StructuresService } from "../modules/fee-management/structures.service";

/**
 * Called wherever a child is placed in a class — enrolment, conversion from admissions, a move — so one who arrives after a fee structure
 * was published is billed on it at once. A billing fault never undoes the placement: the structure itself goes on showing who has no
 * invoice, with a button to bill them.
 */
export async function billNewArrivals(session: Pick<SessionPayload, "schoolId" | "userId">, studentIds: string[]) {
  try {
    return await new StructuresService().billArrivals(session as SessionPayload, studentIds);
  } catch (error) {
    new Logger("FeeBilling").warn(`New arrivals were not billed: ${error instanceof Error ? error.message : error}`);
    return [];
  }
}
