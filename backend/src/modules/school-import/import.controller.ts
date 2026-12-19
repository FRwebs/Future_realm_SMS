import { Body, Controller, Get, Param, Post, Query, Res, UseGuards, type Type } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { CsrfGuard } from "../../auth/csrf.guard";
import { CurrentSession } from "../../auth/current-session.decorator";
import { PermissionsGuard } from "../../auth/permissions.guard";
import { RequirePermission } from "../../auth/require-permission.decorator";
import { SessionGuard } from "../../auth/session.guard";
import { ok } from "../student-records/records.shared";
import type { Kind } from "./import.fields";
import { SchoolImportService, type Area } from "./import.service";

/**
 * The same pipeline twice, because who may use it differs: bringing in children and parents takes the right to add to the
 * registry; bringing in staff takes the right to add staff.
 */
function importController(area: Area, permission: string): Type {
  @ApiTags("school-import")
  @Controller(`v1/school-import/${area}`)
  @UseGuards(SessionGuard, PermissionsGuard)
  class ImportController {
    constructor(private readonly imports: SchoolImportService) {}

    @Get()
    @RequirePermission(permission)
    list(@CurrentSession() session: SessionPayload) {
      return ok(this.imports.list(session, area));
    }

    @Get("template")
    @RequirePermission(permission)
    async template(@CurrentSession() session: SessionPayload, @Query("kind") kind: string, @Res() response: Response) {
      const file = await this.imports.template(session, (area === "staff" ? "staff" : area === "history" ? (kind === "fees" ? "fees" : kind === "results" ? "results" : "attendance") : kind === "guardians" ? "guardians" : "students") as Kind);
      response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      response.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
      response.setHeader("Cache-Control", "no-store");
      response.send(file.bytes);
    }

    @Get("batches/:id")
    @RequirePermission(permission)
    one(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
      return ok(this.imports.one(session, area, id));
    }

    @Get("batches/:id/report.csv")
    @RequirePermission(permission)
    async report(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Res() response: Response) {
      const file = await this.imports.report(session, area, id);
      response.setHeader("Content-Type", "text/csv; charset=utf-8");
      response.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
      response.setHeader("Cache-Control", "no-store");
      response.send(file.content);
    }

    @Post("batches")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    upload(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
      return ok(this.imports.upload(session, area, body), "File read.");
    }

    @Post("batches/:id/check")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    check(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
      return ok(this.imports.check(session, area, id, body), "Every row checked.");
    }

    @Post("batches/:id/submit")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    submit(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
      return ok(this.imports.submit(session, area, id), "Sent for approval.");
    }

    @Post("batches/:id/approve")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    approve(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
      return ok(this.imports.approve(session, area, id), "Imported.");
    }

    @Post("batches/:id/sign-off")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    signOff(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
      return ok(this.imports.signOff(session, area, id), "Signed off.");
    }

    @Post("batches/:id/rollback")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    rollback(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
      return ok(this.imports.rollback(session, area, id, body), "Taken back.");
    }

    @Post("batches/:id/discard")
    @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
    @RequirePermission(permission)
    discard(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
      return ok(this.imports.discard(session, area, id), "Discarded.");
    }
  }
  Object.defineProperty(ImportController, "name", { value: area === "staff" ? "StaffImportController" : area === "history" ? "HistoryImportController" : "PeopleImportController" });
  return ImportController;
}

export const PeopleImportController = importController("people", "student-records.registry.create");
export const StaffImportController = importController("staff", "staff-access.directory.create");
/** Past attendance and fee balances brought from the old system: the same checks and approval, under the registry's permission. */
export const HistoryImportController = importController("history", "student-records.registry.create");
