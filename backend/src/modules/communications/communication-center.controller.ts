import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { CsrfGuard } from "../../auth/csrf.guard";
import { CurrentSession } from "../../auth/current-session.decorator";
import { Roles } from "../../auth/roles.decorator";
import { RolesGuard } from "../../auth/roles.guard";
import { SessionGuard } from "../../auth/session.guard";
import { CommunicationCenterService } from "./communication-center.service";
import { EmergencyBroadcastService } from "./emergency.service";

/** Who may look at the school's own sends, and who may decide on one. */
const readRoles = [
  "SUPER_ADMIN",
  "SCHOOL_OWNER",
  "PROPRIETOR",
  "ADMINISTRATOR",
  "PRINCIPAL",
  "HEAD_TEACHER",
  "VICE_PRINCIPAL_ACADEMICS",
  "VICE_PRINCIPAL_ADMINISTRATION",
  "ADMIN_OFFICER",
  "ACCOUNTANT",
] as const;

/** The threshold exists to put a send in front of these two. */
const approveRoles = ["SUPER_ADMIN", "SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] as const;

@ApiTags("communication-center")
@Controller("v1/communication-center")
@UseGuards(SessionGuard, RolesGuard)
export class CommunicationCenterController {
  constructor(private readonly service: CommunicationCenterService, private readonly emergency: EmergencyBroadcastService) {}

  /** Every family, every channel. Without `confirm` it only counts. */
  @Post("emergency")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...approveRoles)
  broadcast(@CurrentSession() session: SessionPayload, @Body() body: unknown) {
    return this.service.ok(this.emergency.broadcast(session, body), "Done.");
  }

  /** The five audiences with a live count each — what Compose opens on. */
  @Get("audience")
  @Roles(...readRoles)
  audience(@CurrentSession() session: SessionPayload, @Query("to") to?: string) {
    return this.service.ok(this.service.audience(session, to));
  }

  /** Everybody who can be picked by name in Compose. */
  @Get("recipients")
  @Roles(...readRoles)
  recipients(@CurrentSession() session: SessionPayload) {
    return this.service.ok(this.service.recipients(session));
  }

  /** Everything the Sent tab paints: stats, campaigns and the failures. */
  @Get("campaigns")
  @Roles(...readRoles)
  campaigns(@CurrentSession() session: SessionPayload) {
    return this.service.ok(this.service.campaigns(session));
  }

  /** What a send would reach, cost and leave the wallet at — worked out, never sent. */
  @Post("campaigns/preview")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...readRoles)
  preview(
    @CurrentSession() session: SessionPayload,
    @Body() body: unknown,
    @Query("to") to?: string,
  ) {
    return this.service.ok(this.service.preview(session, body, to));
  }

  @Post("campaigns")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...readRoles)
  compose(
    @CurrentSession() session: SessionPayload,
    @Body() body: unknown,
    @Query("to") to?: string,
  ) {
    return this.service.ok(this.service.compose(session, body, to), "Send created.");
  }

  @Get("campaigns/:id/draft")
  @Roles(...readRoles)
  draft(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return this.service.ok(this.service.draft(session, id));
  }

  @Delete("campaigns/:id/draft")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...readRoles)
  deleteDraft(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return this.service.ok(this.service.deleteDraft(session, id), "Draft deleted.");
  }

  // The service decides who may do what: approving is a Principal's or Proprietor's; cancelling a scheduled send is also its writer's.
  @Patch("campaigns/:id/decision")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...readRoles)
  decide(
    @CurrentSession() session: SessionPayload,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.ok(this.service.decide(session, id, body, (approveRoles as readonly string[]).includes(session.role)), "Decision recorded.");
  }

  @Get("rules")
  @Roles(...readRoles)
  rules(@CurrentSession() session: SessionPayload) {
    return this.service.ok(this.service.rules(session));
  }

  @Patch("rules/:id")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...readRoles)
  updateRule(
    @CurrentSession() session: SessionPayload,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.ok(this.service.updateRule(session, id, body), "Rule saved.");
  }

  @Get("templates")
  @Roles(...readRoles)
  templates(@CurrentSession() session: SessionPayload) {
    return this.service.ok(this.service.templates(session));
  }
}
