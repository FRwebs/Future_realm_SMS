import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { feeSightFor } from "../../common/fee-sight";

/** On every route that answers with money: opening the tab is not enough, the person must be one who may see amounts. */
@Injectable()
export class FeeAmountsGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const session = context.switchToHttp().getRequest<Request & { user?: SessionPayload }>().user;
    if (!session || (await feeSightFor(session)) !== "amounts") throw new ForbiddenException("You do not see fee amounts. Ask the Bursar for the figure.");
    return true;
  }
}
