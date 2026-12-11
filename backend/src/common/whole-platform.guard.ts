import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";

import type { SessionPayload } from "../../../src/lib/auth/session-core";
import { schoolScopeWhere } from "../modules/team-access/team-access.service";

/** Figures that add up every school are for accounts whose data scope is the whole platform. */
@Injectable()
export class WholePlatformGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const session = context.switchToHttp().getRequest<{ user?: SessionPayload }>().user;
    if (!session) return false;
    if (await schoolScopeWhere(session)) throw new ForbiddenException("Platform-wide analytics needs a Global data scope.");
    return true;
  }
}
