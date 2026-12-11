import { Body, Controller, Param, Get, Patch, Post, UseGuards, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { CsrfGuard } from "../../auth/csrf.guard";
import { CurrentSession } from "../../auth/current-session.decorator";
import { Roles } from "../../auth/roles.decorator";
import { RolesGuard } from "../../auth/roles.guard";
import { SessionGuard } from "../../auth/session.guard";
import { MigrationRecordsService } from "./migration-records.service";
import { MigrationService } from "./migration.service";

const readRoles = ["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPPORT_AGENT", "SALES_MANAGER", "FINANCE_MANAGER", "DEVELOPER", "SUPER_ADMIN"] as const;
const writeRoles = ["PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPER_ADMIN"] as const;

@ApiTags("super-admin-migration")
@Controller("super-admin/migration")
@UseGuards(SessionGuard, RolesGuard)
@Roles(...readRoles)
export class MigrationController {
  constructor(private readonly migrationService: MigrationService, private readonly records: MigrationRecordsService) {}

  // The records of a job are children's and staff data, so reading them is held to the same roles as writing.
  @Get("jobs/:id/records")
  @Roles(...writeRoles)
  async listRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return { ok: true, data: await this.records.list(session, id) };
  }

  @Post("jobs/:id/records")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  async uploadRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return { ok: true, message: "File uploaded", data: await this.records.upload(session, id, body) };
  }

  @Post("jobs/:id/records/:fileId/check")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  async checkRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string, @Body() body: unknown) {
    return { ok: true, message: "File checked", data: await this.records.check(session, id, fileId, body) };
  }

  @Post("jobs/:id/records/:fileId/submit")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  async submitRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string) {
    return { ok: true, message: "Sent to the school to approve", data: await this.records.submit(session, id, fileId) };
  }

  @Post("jobs/:id/records/:fileId/rollback")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  async rollbackRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string, @Body() body: unknown) {
    return { ok: true, message: "Records taken back", data: await this.records.rollback(session, id, fileId, body) };
  }

  @Post("jobs/:id/records/:fileId/discard")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  async discardRecords(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string) {
    return { ok: true, message: "File discarded", data: await this.records.discard(session, id, fileId) };
  }

  @Get("jobs/:id/records/:fileId/report.csv")
  @Roles(...writeRoles)
  async recordsReport(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string, @Res() response: Response) {
    const file = await this.records.report(session, id, fileId);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="${file.fileName}"`);
    response.setHeader("Cache-Control", "no-store");
    response.send(file.content);
  }

  @Get("jobs/:id/records/:fileId/file")
  @Roles(...writeRoles)
  async recordsFile(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Param("fileId") fileId: string, @Res() response: Response) {
    const file = await this.records.download(session, id, fileId);
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Disposition", `attachment; filename="${file.fileName.replace(/[^\w. -]/g, "_")}"`);
    response.setHeader("Cache-Control", "no-store");
    response.send(file.content);
  }

  @Get("jobs")
  listJobs(@CurrentSession() session: SessionPayload) {
    return this.migrationService.listJobs(session);
  }

  @Post("jobs")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  createJob(@CurrentSession() session: SessionPayload, @Body() body: unknown) {
    return this.migrationService.createJob(session, body);
  }

  @Patch("jobs/:id")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  updateJob(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return this.migrationService.updateJob(session, id, body);
  }

  @Post("jobs/:id/files-received")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  markFilesReceived(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return this.migrationService.markFilesReceived(session, id);
  }

  @Post("jobs/:id/import-result")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  recordImport(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return this.migrationService.recordImport(session, id, body);
  }

  @Get("retention")
  retention(@CurrentSession() session: SessionPayload) {
    return this.migrationService.retention(session);
  }

  @Post("jobs/:id/retention/extend")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  extend(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return this.migrationService.extendRetention(session, id, body);
  }

  @Post("jobs/:id/retention/deleted")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  deleted(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return this.migrationService.confirmDeleted(session, id, body);
  }

  @Post("source-adapters")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  createAdapter(@CurrentSession() session: SessionPayload, @Body() body: unknown) {
    return this.migrationService.saveAdapter(session, null, body);
  }

  @Patch("source-adapters/:id")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  updateAdapter(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: unknown) {
    return this.migrationService.saveAdapter(session, id, body);
  }

  @Post("setup-progress/nudge")
  @UseGuards(SessionGuard, CsrfGuard, RolesGuard)
  @Roles(...writeRoles)
  nudge(@CurrentSession() session: SessionPayload, @Body() body: unknown) {
    return this.migrationService.nudgeSetup(session, body);
  }

  @Get("source-adapters")
  listSourceAdapters(@CurrentSession() session: SessionPayload) {
    return this.migrationService.listSourceAdapters(session);
  }

  @Get("setup-progress")
  setupProgress(@CurrentSession() session: SessionPayload) {
    return this.migrationService.setupProgress(session);
  }
}
