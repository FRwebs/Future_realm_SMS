import { Body, Controller, Get, Param, Post, Put, Query, Res, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { CsrfGuard } from "../../auth/csrf.guard";
import { CurrentSession } from "../../auth/current-session.decorator";
import { PermissionsGuard } from "../../auth/permissions.guard";
import { RequirePermission } from "../../auth/require-permission.decorator";
import { SessionGuard } from "../../auth/session.guard";
import { AccountService } from "./account.service";
import { ok } from "./billing.shared";
import { CreditsService } from "./credits.service";
import { MidtermService } from "./midterm.service";
import { PaymentsService } from "./payments.service";
import { PlanService } from "./plan.service";

/**
 * Subscription & Billing: what Future Realm costs, what is left to send with, and the account's
 * rare, consequential settings. Literal paths come before parameters so `:id` never swallows a word.
 */
@ApiTags("subscription-billing")
@Controller("v1/subscription-billing")
@UseGuards(SessionGuard, PermissionsGuard)
export class SubscriptionBillingController {
  constructor(
    private readonly plan: PlanService,
    private readonly credits: CreditsService,
    private readonly account: AccountService,
    private readonly payments: PaymentsService,
    private readonly midterm: MidtermService
  ) {}

  /* plan */

  @Get("plan")
  @RequirePermission("subscription-billing.plan.view")
  planOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.plan.overview(session));
  }

  @Post("plan/renew/preview")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.create")
  previewRenew(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.plan.previewRenew(session, body));
  }

  @Post("plan/renew")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.create")
  renew(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.plan.renew(session, body), "Renewal invoiced.");
  }

  @Post("plan/switch")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.edit")
  switchPlan(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.plan.switchPlan(session, body), "Plan switch scheduled.");
  }

  /* mid-term tier changes — an upgrade lands now, a downgrade lands next term */

  @Get("plan/midterm/preview")
  @RequirePermission("subscription-billing.plan.view")
  previewMidterm(@CurrentSession() session: SessionPayload, @Query("tier") tier: string) {
    return ok(this.midterm.preview(session, tier ?? ""));
  }

  @Post("plan/midterm/change")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.edit")
  changeMidterm(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.midterm.execute(session, body), "Plan change recorded.");
  }

  @Post("plan/midterm/cancel-downgrade")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.edit")
  cancelDowngrade(@CurrentSession() session: SessionPayload) {
    return ok(this.midterm.cancelPendingDowngrade(session), "Scheduled change withdrawn.");
  }

  @Get("plan/ledger")
  @RequirePermission("subscription-billing.plan.view")
  billingLedger(@CurrentSession() session: SessionPayload) {
    return ok(this.midterm.ledger(session));
  }

  @Post("plan/switch/cancel")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.edit")
  cancelSwitch(@CurrentSession() session: SessionPayload) {
    return ok(this.plan.cancelSwitch(session), "Plan switch withdrawn.");
  }

  @Get("invoices/:id")
  @RequirePermission("subscription-billing.plan.view")
  invoice(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return ok(this.plan.invoice(session, id));
  }

  @Post("invoices/:id/pay")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.create")
  pay(@CurrentSession() session: SessionPayload, @Param("id") id: string, @Body() body: Record<string, unknown>) {
    return ok(this.payments.start(session, id, body));
  }

  @Post("payments/verify")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.plan.view")
  verify(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.payments.settle(session, String(body.reference ?? "")));
  }

  /* the card on file */

  @Get("card")
  @RequirePermission("subscription-billing.credits.view")
  cards(@CurrentSession() session: SessionPayload) {
    return ok(this.payments.cards(session.schoolId));
  }

  @Post("card/:id/remove")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.credits.edit")
  removeCard(@CurrentSession() session: SessionPayload, @Param("id") id: string) {
    return ok(this.payments.removeCard(session, id), "Card removed.");
  }

  /* credits */

  @Get("credits")
  @RequirePermission("subscription-billing.credits.view")
  creditsOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.credits.overview(session));
  }

  @Get("credits/price")
  @RequirePermission("subscription-billing.credits.view")
  price(@Query("channel") channel: string, @Query("credits") credits: string) {
    return ok(Promise.resolve(this.credits.price(channel ?? "SMS", Number(credits) || 0)));
  }

  @Post("credits/top-up")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.credits.create")
  topUp(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.credits.topUp(session, body), "Top-up invoiced.");
  }

  @Put("credits/settings")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.credits.edit")
  settings(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.credits.saveSettings(session, body), "Credit settings saved.");
  }

  /* account */

  @Get("account")
  @RequirePermission("subscription-billing.account.view")
  accountOverview(@CurrentSession() session: SessionPayload) {
    return ok(this.account.overview(session));
  }

  @Post("account/agreement")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.account.edit")
  agreement(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.account.acceptAgreement(session, body), "Agreement accepted.");
  }

  @Put("account/preferences")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.account.edit")
  preferences(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.account.savePreferences(session, body), "Saved.");
  }

  @Post("account/ownership-transfer")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.account.edit")
  transfer(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.account.requestTransfer(session, body), "Transfer requested.");
  }

  @Post("account/export")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.account.edit")
  createExport(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.account.createExport(session, body), "Export generated.");
  }

  @Get("account/export/:token")
  @RequirePermission("subscription-billing.account.view")
  exportGrant(@CurrentSession() session: SessionPayload, @Param("token") token: string) {
    return ok(this.account.exportGrant(session, token));
  }

  /** Every record of every family and member of staff: never kept by a browser or a proxy on the way. */
  private sendExport(res: Response, name: string, type: string, body: Buffer | string) {
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  }

  @Get("account/export/:token/workbook.xlsx")
  @RequirePermission("subscription-billing.account.view")
  async workbook(@CurrentSession() session: SessionPayload, @Param("token") token: string, @Res() res: Response) {
    this.sendExport(res, "school-export.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", await this.account.workbook(session, token));
  }

  @Get("account/export/:token/files.zip")
  @RequirePermission("subscription-billing.account.view")
  async files(@CurrentSession() session: SessionPayload, @Param("token") token: string, @Res() res: Response) {
    this.sendExport(res, "report-cards-and-documents.zip", "application/zip", await this.account.files(session, token));
  }

  @Get("account/export/:token/:dataset")
  @RequirePermission("subscription-billing.account.view")
  async dataset(@CurrentSession() session: SessionPayload, @Param("token") token: string, @Param("dataset") dataset: string, @Res() res: Response) {
    const csv = await this.account.dataset(session, token, decodeURIComponent(dataset));
    this.sendExport(res, `${decodeURIComponent(dataset).toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`, "text/csv; charset=utf-8", String.fromCharCode(0xfeff) + csv);
  }

  @Post("account/closure")
  @UseGuards(SessionGuard, CsrfGuard, PermissionsGuard)
  @RequirePermission("subscription-billing.account.edit")
  closure(@CurrentSession() session: SessionPayload, @Body() body: Record<string, unknown>) {
    return ok(this.account.requestClosure(session, body), "Closure requested.");
  }
}
