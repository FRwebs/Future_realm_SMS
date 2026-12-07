import { randomBytes } from "crypto";

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import { verifyTotp } from "../../../../src/lib/auth/mfa";
import { verifyPassword } from "../../../../src/lib/auth/password";
import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { fullName } from "../student-records/records.shared";
import { acceptDpa, dpaInForce } from "../../common/dpa";
import { OWNERS, json, schoolOf, tierOf } from "./billing.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { cardPaperOf } from "../../../../src/lib/domain/card-paper";
import { renderDocumentPdf } from "../../../../src/lib/pdf/document";
import { writeWorkbook, writeZip } from "../../common/xlsx";
import { CardService } from "../report-cards/card.service";
import { DATASET_NAMES, EXPORTS, datasetOf } from "./export-datasets";
import { safeCell } from "../../../../src/lib/domain/spreadsheet-safe";

/**
 * The account: the rare, consequential settings. The agreement the school holds with Future
 * Realm, who is written to, who owns the school — and the two things that cannot be done lightly:
 * taking everything out, and closing.
 */

export const DATASETS = DATASET_NAMES;

const preferencesSchema = z.object({
  billingContact: z.string().trim().min(3, "Name the billing contact."),
  billingEmail: z.string().email("Give the billing contact's email."),
  schoolContact: z.string().trim().optional(),
  dpoName: z.string().trim().optional(),
  dpoEmail: z.string().optional(),
  comms: z.string().default("Product and billing only")
});

const transferSchema = z.object({
  basis: z.string().min(1),
  document: z.string().trim().min(3, "Name the document that evidences the transfer."),
  summary: z.string().trim().min(10, "Summarise the transfer for the record."),
  name: z.string().trim().min(3, "Give the incoming owner's full name."),
  email: z.string().email("Give the incoming owner's email."),
  phone: z.string().trim().min(10, "Give the incoming owner's phone number.")
});

const exportSchema = z.object({ datasets: z.array(z.string()).min(1, "Choose what to take."), password: z.string().min(1, "Enter your password to continue."), code: z.string().optional() });
const closureSchema = z.object({ reason: z.string().trim().min(10, "Say why the school is closing its account."), confirm: flag().refine((value) => value, "Confirm that you understand closure.") });
const agreementSchema = z.object({ version: z.string().default("4.0"), understood: flag().refine((value) => value, "Confirm that you have read the agreement.") });

const csvRow = (cells: unknown[]) => cells.map((cell) => { const text = safeCell(cell); return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; }).join(",");
const safeName = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "file";

@Injectable()
export class AccountService {
  constructor(private readonly cards: CardService) {}

  private owner(session: SessionPayload) {
    if (!OWNERS.has(session.role)) throw new ForbiddenException("Only the Proprietor can do this.");
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata: Record<string, unknown>) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata: json(metadata) } });
  }

  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    const school = await schoolOf(schoolId);
    const sub = school.schoolSubscription;
    // Not `exports`: this file is compiled to CommonJS, where a reference to an
    // exported const becomes `exports.NAME`. A local called `exports` shadows the
    // module object, so `DATASETS` silently read as undefined and dropped out of
    // the response — which crashed the page that maps over it.
    const [manager, accepter, principal, transfers, exportRows, closures, counts] = await Promise.all([
      school.accountManagerId ? prisma.user.findUnique({ where: { id: school.accountManagerId }, select: { firstName: true, lastName: true, email: true } }) : Promise.resolve(null),
      school.dpaAcceptedById ? prisma.user.findUnique({ where: { id: school.dpaAcceptedById }, select: { firstName: true, lastName: true, role: true } }) : Promise.resolve(null),
      prisma.user.findFirst({ where: { schoolId, role: "PRINCIPAL", isActive: true }, select: { firstName: true, lastName: true } }),
      prisma.ownershipTransfer.findMany({ where: { schoolId }, orderBy: { createdAt: "desc" }, take: 5 }),
      prisma.fullExport.findMany({ where: { schoolId }, orderBy: { createdAt: "desc" }, take: 5 }),
      prisma.accountClosureRequest.findMany({ where: { schoolId }, orderBy: { createdAt: "desc" }, take: 3 }),
      this.counts(schoolId)
    ]);
    const inForce = await dpaInForce();
    const open = transfers.find((row) => !["EXECUTED", "FROZEN"].includes(row.status)) ?? null;
    const delivered = exportRows.find((row) => row.downloadedAt) ?? null;
    return {
      school: { name: school.name, ownerName: school.ownerName, ownerEmail: school.ownerEmail, country: school.country },
      agreement: { status: school.dpaStatus, version: school.dpaVersion, current: inForce?.version ?? null, text: inForce?.body ?? null, effectiveFrom: inForce?.effectiveFrom ?? null, acceptedAt: school.dpaAcceptedAt?.toISOString() ?? null, by: accepter ? `${fullName(accepter)} · ${String(accepter.role).replace(/_/g, " ").toLowerCase()}` : null, hosting: sub?.hosting ?? null, retentionDays: sub?.retentionDays ?? 90, retentionDefault: sub?.retentionDays === null || sub?.retentionDays === undefined, dpo: sub?.dpoName ? { name: sub.dpoName, email: sub.dpoEmail } : null },
      contacts: { billing: sub?.billingContact ?? school.ownerName, billingEmail: sub?.billingEmail ?? school.ownerEmail, school: sub?.schoolContact ?? (principal ? `${fullName(principal)} · Principal` : null), manager: manager ? fullName(manager) : null, managerEmail: manager?.email ?? null, productOnly: sub?.productOnly ?? true },
      address: { subdomain: school.subdomain, issued: school.createdAt.toISOString() },
      tier: tierOf(school),
      transfer: open ? { id: open.id, status: open.status, createdAt: open.createdAt.toISOString(), holdExpiresAt: open.holdExpiresAt?.toISOString() ?? null } : null,
      transfers: transfers.map((row) => ({ id: row.id, status: row.status, createdAt: row.createdAt.toISOString() })),
      exports: exportRows.map((row) => ({ id: row.id, token: row.token, datasets: row.datasets as string[], rows: row.rows, expiresAt: row.expiresAt.toISOString(), downloadedAt: row.downloadedAt?.toISOString() ?? null, expired: row.expiresAt < new Date(), createdAt: row.createdAt.toISOString() })),
      exportDelivered: Boolean(delivered),
      closure: closures[0] ? { status: closures[0].status, createdAt: closures[0].createdAt.toISOString(), retentionDays: closures[0].retentionDays } : null,
      counts,
      datasets: DATASETS,
      canOwn: OWNERS.has(session.role),
      userMfa: Boolean((await prisma.user.findUnique({ where: { id: session.userId }, select: { mfaEnabled: true } }))?.mfaEnabled)
    };
  }

  private async counts(schoolId: string): Promise<Record<string, number>> {
    const totals = await Promise.all(EXPORTS.map((dataset) => dataset.count(schoolId)));
    return Object.fromEntries(EXPORTS.map((dataset, index) => [dataset.name, totals[index]!]));
  }

  /* ───────────────────────── the agreement and the contacts ───────────────────────── */

  async acceptAgreement(session: SessionPayload, body: unknown) {
    this.owner(session);
    agreementSchema.parse(body);
    // The version a school accepts is the one in force, not whatever the browser says it read.
    return acceptDpa(session);
  }

  async savePreferences(session: SessionPayload, body: unknown) {
    const input = preferencesSchema.parse(body);
    const school = await schoolOf(session.schoolId);
    const data = { billingContact: input.billingContact, billingEmail: input.billingEmail, schoolContact: input.schoolContact || null, dpoName: input.dpoName || null, dpoEmail: input.dpoEmail || null, productOnly: input.comms.startsWith("Product") };
    await prisma.schoolSubscription.upsert({ where: { schoolId: session.schoolId }, update: data, create: { schoolId: session.schoolId, tier: tierOf(school), ...data } });
    await this.audit(session, AuditAction.SETTINGS_UPDATE, "SchoolSubscription", session.schoolId, { summary: "Billing contacts and preferences saved" });
    return { saved: true };
  }

  /* ───────────────────────── ownership ───────────────────────── */

  /** A request, never a field edit: the incoming owner gets a new account, and Future Realm approves. */
  async requestTransfer(session: SessionPayload, body: unknown) {
    this.owner(session);
    const input = transferSchema.parse(body);
    const open = await prisma.ownershipTransfer.findFirst({ where: { schoolId: session.schoolId, status: { notIn: ["EXECUTED", "FROZEN"] } } });
    if (open) throw new BadRequestException("A transfer is already in progress for this school.");
    const created = await prisma.ownershipTransfer.create({
      data: { schoolId: session.schoolId, outgoingOwnerId: session.userId, triggerType: "VOLUNTARY_SALE", evidenceNotes: `${input.basis}. ${input.summary}\nDocument: ${input.document}\nIncoming owner: ${input.name} · ${input.email} · ${input.phone}` }
    });
    await this.audit(session, AuditAction.SETTINGS_UPDATE, "OwnershipTransfer", created.id, { summary: `Ownership transfer requested · ${input.basis}`, incoming: input.email });
    return { id: created.id };
  }

  /* ───────────────────────── the full export ───────────────────────── */

  async createExport(session: SessionPayload, body: unknown) {
    // The export now holds health, safeguarding and pay records: only the owner of the school takes it out.
    this.owner(session);
    const input = exportSchema.parse(body);
    const schoolId = session.schoolId;
    const user = await prisma.user.findUnique({ where: { id: session.userId } });
    if (!user || !verifyPassword(input.password, user.passwordHash)) throw new ForbiddenException("That password is not right. One compromised account must not extract every child's record.");
    if (user.mfaEnabled) {
      if (!input.code) throw new BadRequestException("Enter the six-digit code from your authenticator app.");
      const backup = user.mfaBackupCodeHashes.some((hash) => verifyPassword(input.code as string, hash));
      if (!(user.mfaSecret && verifyTotp(input.code, user.mfaSecret)) && !backup) throw new ForbiddenException("That code is not right.");
    }
    // The form offers each dataset with its row count after the name.
    const datasets = input.datasets.map((label) => label.split(" · ")[0]!).filter((name) => DATASET_NAMES.includes(name));
    if (!datasets.length) throw new BadRequestException("Choose what to take.");
    const counts = await this.counts(schoolId);
    const rows = datasets.reduce((sum, name) => sum + counts[name], 0);
    const grant = await prisma.fullExport.create({ data: { schoolId, requestedById: session.userId, token: randomBytes(18).toString("hex"), datasets: json(datasets), rows, expiresAt: new Date(Date.now() + 24 * 3_600_000) } });
    await this.audit(session, AuditAction.EXPORT, "FullExport", grant.id, { summary: `Full-school export requested · ${datasets.length} datasets · ${rows} rows`, mfa: user.mfaEnabled });
    // The leadership is told straight away — a full export is the one action that must never be quiet.
    const leaders = await prisma.user.findMany({ where: { schoolId, isActive: true, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] } }, select: { id: true } });
    if (leaders.length) await prisma.notificationLog.createMany({ data: leaders.map((leader) => ({ schoolId, userId: leader.id, channel: "IN_APP" as const, title: "A full-school export was generated", body: `${fullName(user)} generated an export of ${datasets.length} datasets (${rows.toLocaleString("en-NG")} rows). It is logged, and expires in 24 hours.`, status: "QUEUED", sentAt: new Date() })) });
    return { token: grant.token, datasets, rows, notified: leaders.length, expiresAt: grant.expiresAt.toISOString() };
  }

  /** A grant is usable by the owner, until it lapses. */
  private async grant(session: SessionPayload, token: string) {
    this.owner(session);
    const grant = await prisma.fullExport.findFirst({ where: { token, schoolId: session.schoolId } });
    if (!grant) throw new NotFoundException("That export does not exist.");
    if (grant.expiresAt < new Date()) throw new BadRequestException("That export has expired. Generate a new one.");
    return grant;
  }

  /** Taking any file marks the export delivered, which is what unblocks closure. */
  private async delivered(session: SessionPayload, grant: { id: string; downloadedAt: Date | null }, what: string) {
    await prisma.fullExport.update({ where: { id: grant.id }, data: { downloadedAt: grant.downloadedAt ?? new Date() } });
    await this.audit(session, AuditAction.EXPORT, "FullExport", grant.id, { summary: `Export downloaded · ${what}` });
  }

  async exportGrant(session: SessionPayload, token: string) {
    const grant = await this.grant(session, token);
    const counts = await this.counts(session.schoolId);
    const names = grant.datasets as string[];
    return { token, datasets: names.map((name) => ({ name, rows: counts[name] ?? 0 })), expiresAt: grant.expiresAt.toISOString(), downloadedAt: grant.downloadedAt?.toISOString() ?? null };
  }

  /** One dataset as a CSV a spreadsheet opens. */
  async dataset(session: SessionPayload, token: string, name: string) {
    const grant = await this.grant(session, token);
    const dataset = datasetOf(name);
    if (!dataset || !(grant.datasets as string[]).includes(name)) throw new BadRequestException("That dataset is not part of this export.");
    const data = await dataset.rows(session.schoolId);
    await this.delivered(session, grant, name);
    return [csvRow(data.head), ...data.rows.map(csvRow)].join("\r\n") + "\r\n";
  }

  /** Every dataset in the export as one Excel workbook, a tab each. */
  async workbook(session: SessionPayload, token: string) {
    const grant = await this.grant(session, token);
    const sheets = [];
    for (const name of grant.datasets as string[]) {
      const dataset = datasetOf(name);
      if (!dataset) continue;
      const data = await dataset.rows(session.schoolId);
      sheets.push({ name, rows: [data.head, ...data.rows] });
    }
    await this.delivered(session, grant, "Excel workbook");
    return writeWorkbook(sheets);
  }

  /** The things that are files rather than rows: each report card as it was issued, and the documents held. */
  async files(session: SessionPayload, token: string) {
    const grant = await this.grant(session, token);
    const names = grant.datasets as string[];
    const schoolId = session.schoolId;
    const files: Array<{ name: string; data: Buffer }> = [];
    const missed: string[] = [];
    const used = new Set<string>();
    const add = (path: string, data: Buffer) => {
      const dot = path.lastIndexOf(".");
      let name = path;
      for (let n = 2; used.has(name); n += 1) name = `${path.slice(0, dot)}_${n}${path.slice(dot)}`;
      used.add(name);
      files.push({ name, data });
    };
    if (names.includes("Report cards")) {
      for (const entry of await this.cards.issuedForExport(schoolId)) {
        if (!entry.view) { missed.push(`Report card · ${entry.label} could not be drawn.`); continue; }
        add(`report-cards/${safeName(entry.label)}.pdf`, Buffer.from(await renderDocumentPdf(cardPaperOf(entry.view))));
      }
    }
    if (names.includes("Documents on file")) {
      const [students, staff, applicants] = await Promise.all([
        prisma.studentDocument.findMany({ where: { student: { schoolId } }, select: { fileName: true, fileUrl: true, label: true, student: { select: { admissionNumber: true } } } }),
        prisma.profileDocument.findMany({ where: { schoolId, deletedAt: null }, select: { fileName: true, fileUrl: true, title: true, user: { select: { firstName: true, lastName: true } } } }),
        prisma.admissionDocument.findMany({ where: { application: { schoolId } }, select: { fileUrl: true, label: true, application: { select: { applicationNo: true } } } })
      ]);
      const held = [
        ...students.map((row) => ({ path: `documents/students/${safeName(row.student.admissionNumber)}_${safeName(row.label)}`, url: row.fileUrl })),
        ...staff.map((row) => ({ path: `documents/staff/${safeName(`${row.user.firstName}_${row.user.lastName}`)}_${safeName(row.title)}`, url: row.fileUrl })),
        ...applicants.map((row) => ({ path: `documents/applicants/${safeName(row.application.applicationNo)}_${safeName(row.label)}`, url: row.fileUrl }))
      ];
      for (const doc of held) {
        const match = doc.url?.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
        if (match) add(`${doc.path}.${safeName((match[1] ?? "application/octet-stream").split("/")[1] ?? "bin")}`, match[2] ? Buffer.from(match[3]!, "base64") : Buffer.from(decodeURIComponent(match[3]!), "utf8"));
        else if (doc.url) missed.push(`${doc.path} is held elsewhere: ${doc.url}`);
      }
    }
    add("READ_ME.txt", Buffer.from([`${files.length} files.`, ...(missed.length ? ["Not inside this download:", ...missed] : ["Everything on file is inside."])].join("\r\n"), "utf8"));
    await this.delivered(session, grant, "Report cards and documents");
    return writeZip(files);
  }

  /* ───────────────────────── closure ───────────────────────── */

  async requestClosure(session: SessionPayload, body: unknown) {
    this.owner(session);
    const input = closureSchema.parse(body);
    const schoolId = session.schoolId;
    const delivered = await prisma.fullExport.findFirst({ where: { schoolId, downloadedAt: { not: null } }, orderBy: { downloadedAt: "desc" } });
    if (!delivered) throw new BadRequestException("Closure is blocked until a full-school export has been generated and downloaded.");
    if (await prisma.accountClosureRequest.findFirst({ where: { schoolId, status: "REQUESTED" } })) throw new BadRequestException("A closure request is already waiting.");
    const created = await prisma.accountClosureRequest.create({ data: { schoolId, requestedById: session.userId, exportId: delivered.id, reason: input.reason } });
    await this.audit(session, AuditAction.SETTINGS_UPDATE, "AccountClosureRequest", created.id, { summary: "Account closure requested", reason: input.reason });
    return { id: created.id, retentionDays: created.retentionDays };
  }
}
