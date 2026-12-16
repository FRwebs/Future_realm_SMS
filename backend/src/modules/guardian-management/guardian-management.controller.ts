import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { CsrfGuard } from "../../auth/csrf.guard";
import { CurrentSession } from "../../auth/current-session.decorator";
import { PermissionsGuard } from "../../auth/permissions.guard";
import { refuseTeaching } from "../../common/teaching-scope";
import { RequirePermission } from "../../auth/require-permission.decorator";
import { SessionGuard } from "../../auth/session.guard";
import { ok } from "../student-records/records.shared";
import { ConsentService } from "./consent.service";
import { FamiliesService } from "./families.service";
import { FormsService } from "./forms.service";
import { SubmissionsService } from "./submissions.service";

/**
 * Parents & Guardians: families, what they have sent in, and the consent the school holds for
 * them. Literal paths come before parameters so `:id` never swallows a word.
 */
@ApiTags("parents-guardians")
@Controller("v1/parents-guardians")
@UseGuards(SessionGuard, PermissionsGuard)
export class GuardianManagementController {
  constructor(
    private readonly families: FamiliesService,
    private readonly consent: ConsentService,
    private readonly submissions: SubmissionsService,
    private readonly forms: FormsService
  ) {}

  /* guardians */

  @Get("guardians")
  @RequirePermission("parents-guardians.guardians.view")
  overview(@CurrentSession() session: SessionPayload) {
    return ok(this.families.overview(session));
  }

  @Get("guardians/options")
  @RequirePermission("parents-guardians.guardians.view")
  async options(@CurrentSession() session: SessionPayload) {
    await refuseTeaching(session, "Guardians — your own class’s families");
    return ok(this.families.options(session));
  }

  @Post("guardians")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.create")
  add(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.families.add(session, body), "Guardian created.");
  }

  @Post("guardians/invite")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  invite(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.families.invite(session, body), "Invitations resent.");
  }

  @Post("guardians/merge")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  merge(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.families.merge(session, body), "Guardians merged.");
  }

  @Post("guardians/phone-only")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  phoneOnlyFamily(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    const family = Array.isArray(body.family) ? String(body.family[0] ?? "") : String(body.family ?? "");
    return ok(this.families.phoneOnly(session, family, body), "Marked phone-only.");
  }

  @Get("guardians/:id")
  @RequirePermission("parents-guardians.guardians.view")
  family(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return ok(this.families.family(session, id));
  }

  @Post("guardians/:id/contact")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  editContact(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.families.editContact(session, id, body), "Contact updated.");
  }

  @Post("guardians/:id/children")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  mapChild(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.families.mapChild(session, id, body), "Child mapped.");
  }

  @Post("guardians/:id/phone-only")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.guardians.edit")
  phoneOnly(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.families.phoneOnly(session, id, body), "Marked phone-only.");
  }

  /* submissions */

  @Get("submissions")
  @RequirePermission("parents-guardians.submissions.view")
  submissionsOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.submissions.overview(session));
  }

  @Get("submissions/options")
  @RequirePermission("parents-guardians.submissions.view")
  async submissionOptions(@CurrentSession() session: SessionPayload) {
    await refuseTeaching(session, "Guardians — what your class’s families send in");
    return ok(this.submissions.options(session));
  }

  /** The paper a family attached — the bank slip behind "I have paid", the hospital card behind an absence. */
  @Get("submissions/:id/proof")
  @RequirePermission("parents-guardians.submissions.view")
  async submissionProof(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Res() response: Response) {
    const file = await this.submissions.proof(session, id);
    response.setHeader("Content-Type", file.mime);
    response.setHeader("Content-Disposition", `inline; filename="${file.name.replace(/[^\w.\- ]/g, "_")}"`);
    response.setHeader("Cache-Control", "private, no-store");
    response.send(file.bytes);
  }

  @Post("submissions")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.submissions.create")
  logSubmission(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.submissions.log(session, body), "Submission logged.");
  }

  @Post("submissions/:id/resolve")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.submissions.edit")
  resolve(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>, @Query("outlook") outlook?: string) {
    // Asking what it will do is not doing it: nothing is written.
    if (outlook) return ok(this.submissions.outlook(session, id, body), "Worked out.");
    return ok(this.submissions.resolve(session, id, body), String(body.decision ?? "").startsWith("In progress") ? "Marked in progress." : "Submission closed.");
  }

  @Post("submissions/:id/assign")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.submissions.edit")
  assign(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.submissions.assign(session, id, body), "Submission assigned.");
  }

  /* consent */

  @Get("consent")
  @RequirePermission("parents-guardians.consent.view")
  consentOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.consent.overview(session));
  }

  @Post("consent/request")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.consent.create")
  requestConsent(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.consent.request(session, body), "Consent requested.");
  }

  @Post("consent/types")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.consent.create")
  addType(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.consent.saveType(session, body), "Consent type defined.");
  }

  @Put("consent/types/:code")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.consent.edit")
  editType(@CurrentSession() session: SessionPayload, @Param("code") code: string, @Body() body: Record<string, unknown>) {
    return ok(this.consent.saveType(session, body, code), "Consent type saved.");
  }

  @Delete("consent/types/:code")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.consent.delete")
  removeType(@CurrentSession() session: SessionPayload, @Param("code") code: string) {
    return ok(this.consent.removeType(session, code), "Consent type removed.");
  }

  @Post("consent/families/:id")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.consent.edit")
  recordFamily(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.consent.recordFamily(session, id, body), "Consent recorded.");
  }

  /* forms */

  @Get("forms")
  @RequirePermission("parents-guardians.forms.view")
  formsOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.forms.overview(session));
  }

  @Post("forms")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.forms.create")
  sendForm(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.forms.create(session, body), "Form sent to families.");
  }

  @Post("forms/:id/close")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("parents-guardians.forms.edit")
  closeForm(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return ok(this.forms.close(session, id), "Form closed.");
  }
}
