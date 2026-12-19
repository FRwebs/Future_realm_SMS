import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { SchoolImportService, type Area } from "../school-import/import.service";
import { scopedSchoolIds } from "../team-access/team-access.service";

/**
 * A migration's records, brought in on the platform. The file goes through the school's own importer — checked row by row,
 * previewed, written in one go only when the school approves it, and reversible until the school signs it off. Future Realm
 * never approves on a school's behalf. The original file is kept sealed, every opening of it is logged, and it is deleted
 * ninety days after sign-off (BRD M1).
 */

const DAY = 86_400_000;
const areaOf = (kind: string): Area => (kind === "staff" ? "staff" : kind === "attendance" || kind === "fees" || kind === "results" ? "history" : "people");
const uploadSchema = z.object({ kind: z.enum(["students", "guardians", "staff", "attendance", "fees", "results"]), name: z.string().trim().min(1).max(200), file: z.string().min(10, "Choose a file.") });

function fileKey() {
  const secret = process.env.FILE_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret) throw new BadRequestException("Files cannot be stored: no encryption key is set on the server.");
  return createHash("sha256").update(`migration-files:${secret}`).digest();
}

/** AES-256-GCM: nonce, tag, then the sealed file. */
export function seal(plain: Buffer, key = fileKey()) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

export function unseal(sealed: Buffer, key = fileKey()) {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

/** Deletes every stored file whose ninety days after sign-off (or rollback) have passed, with the rows read from it. */
export async function purgeSourceFiles(now = new Date()): Promise<number> {
  const files = await prisma.migrationSourceFile.findMany({
    where: { deletedAt: null, job: { OR: [{ signedOffAt: { not: null } }, { rolledBackAt: { not: null } }] } },
    select: { id: true, jobId: true, batchId: true, fileName: true, job: { select: { schoolId: true, filesCount: true, rolledBackAt: true, retentionClockStartsAt: true, retentionDays: true, retentionExtendedTo: true } } }
  });
  let deleted = 0;
  for (const file of files) {
    const from = file.job.rolledBackAt ?? file.job.retentionClockStartsAt;
    if (!from) continue;
    const base = from.getTime() + file.job.retentionDays * DAY;
    if (Math.max(base, file.job.retentionExtendedTo?.getTime() ?? 0) > now.getTime()) continue;
    await prisma.migrationSourceFile.update({ where: { id: file.id }, data: { sealed: null, deletedAt: now } });
    const batch = await prisma.configurationItem.findFirst({ where: { schoolId: file.job.schoolId, resource: "bulk-import", code: file.batchId }, select: { id: true, data: true } });
    if (batch) await prisma.configurationItem.update({ where: { id: batch.id }, data: { data: { ...(batch.data as Record<string, unknown>), rows: [] } as Prisma.InputJsonValue } });
    await prisma.auditLog.create({ data: { schoolId: file.job.schoolId, action: "DELETE", entityType: "MigrationSourceFile", entityId: file.id, metadata: { summary: `Migration source file deleted · ${file.fileName}` } } });
    deleted += 1;
    // Where the platform held every file the job counted, the job's own clock is closed too.
    const held = await prisma.migrationSourceFile.findMany({ where: { jobId: file.jobId }, select: { deletedAt: true } });
    if (held.every((row) => row.deletedAt) && (file.job.filesCount ?? 0) <= held.length) {
      await prisma.migrationJob.update({ where: { id: file.jobId }, data: { sourceFilesDeletedAt: now, sourceFilesDeletedNote: "Deleted automatically from the platform on the delete-by date." } });
    }
  }
  return deleted;
}

@Injectable()
export class MigrationRecordsService {
  private readonly importer = new SchoolImportService();

  private async job(session: SessionPayload, jobId: string) {
    const job = await prisma.migrationJob.findUnique({ where: { id: jobId }, include: { school: { select: { name: true, dpaStatus: true } } } });
    const reach = job ? await scopedSchoolIds(session) : null;
    if (!job || (reach && !reach.includes(job.schoolId))) throw new NotFoundException("Migration job not found.");
    return job;
  }

  /** The importer works inside one school: the job's, with the specialist named as the person acting. */
  private asSchool(session: SessionPayload, schoolId: string): SessionPayload {
    return { ...session, schoolId };
  }

  private async file(session: SessionPayload, jobId: string, fileId: string) {
    const job = await this.job(session, jobId);
    const file = await prisma.migrationSourceFile.findFirst({ where: { id: fileId, jobId } });
    if (!file) throw new NotFoundException("That file is not on this job.");
    return { job, file, school: this.asSchool(session, job.schoolId), area: areaOf(file.kind) };
  }

  async list(session: SessionPayload, jobId: string) {
    const job = await this.job(session, jobId);
    const school = this.asSchool(session, job.schoolId);
    const files = await prisma.migrationSourceFile.findMany({ where: { jobId }, orderBy: { uploadedAt: "desc" }, select: { id: true, kind: true, fileName: true, batchId: true, sizeBytes: true, uploadedAt: true, deletedAt: true } });
    const rows = await Promise.all(files.map(async (file) => {
      const batch = await this.importer.one(school, areaOf(file.kind), file.batchId).catch(() => null);
      const findings = batch?.findings ?? [];
      return {
        id: file.id,
        kind: file.kind,
        fileName: file.fileName,
        sizeBytes: file.sizeBytes,
        uploadedAt: file.uploadedAt.toISOString(),
        deletedAt: file.deletedAt?.toISOString() ?? null,
        state: batch?.state ?? "DISCARDED",
        rows: batch?.rowCount ?? 0,
        ready: batch?.summary?.ready ?? 0,
        problems: batch?.summary?.problem ?? 0,
        duplicates: batch?.summary?.duplicate ?? 0,
        imported: batch?.reconciliation?.imported ?? null,
        approvedBy: batch?.approvedBy ?? null,
        headers: batch?.headers ?? [],
        mapping: batch?.mapping ?? {},
        fields: (batch?.fields ?? []).map((field) => ({ key: field.key, label: field.label, required: Boolean(field.required) })),
        // What the specialist has to put right, and a look at the first records as they will be read.
        exceptions: findings.filter((entry) => entry.status !== "ready").slice(0, 50),
        sample: batch?.sample ?? []
      };
    }));
    return { job: { id: job.id, schoolName: job.school.name, status: job.status, agreementAccepted: job.school.dpaStatus === "SIGNED" }, files: rows };
  }

  async upload(session: SessionPayload, jobId: string, body: unknown) {
    const job = await this.job(session, jobId);
    if (["SIGNED_OFF", "COMPLETED", "ROLLED_BACK"].includes(job.status)) throw new BadRequestException("This migration is closed to new files.");
    const input = uploadSchema.parse(body);
    const key = fileKey();
    const school = this.asSchool(session, job.schoolId);
    const batch = await this.importer.upload(school, areaOf(input.kind), input);
    const bytes = Buffer.from(input.file.replace(/^data:[^,]*,/, ""), "base64");
    await prisma.migrationSourceFile.create({
      data: { jobId, kind: input.kind, fileName: input.name, batchId: batch.id, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), sealed: seal(bytes, key), uploadedById: session.userId }
    });
    await prisma.migrationJob.update({
      where: { id: jobId },
      data: { filesCount: (job.filesCount ?? 0) + 1, filesReceivedAt: job.filesReceivedAt ?? new Date(), ...(job.status === "INVITED" || job.status === "FILES_AWAITED" ? { status: "IN_PROGRESS" as const } : {}) }
    });
    // Checked straight away when every needed column was recognised; otherwise the specialist says which is which first.
    await this.importer.check(school, areaOf(input.kind), batch.id, {}).catch(() => undefined);
    return { id: batch.id };
  }

  async check(session: SessionPayload, jobId: string, fileId: string, body: unknown) {
    const { file, school, area } = await this.file(session, jobId, fileId);
    await this.importer.check(school, area, file.batchId, body);
    return { id: fileId };
  }

  /** Sends the checked file to the school. Nothing is written until the Proprietor or Principal approves it in the school's app. */
  async submit(session: SessionPayload, jobId: string, fileId: string) {
    const { job, file, school, area } = await this.file(session, jobId, fileId);
    await this.importer.submit(school, area, file.batchId);
    if (job.status === "IN_PROGRESS") await prisma.migrationJob.update({ where: { id: jobId }, data: { status: "PREVIEW_READY", previewSharedAt: job.previewSharedAt ?? new Date() } });
    return { id: fileId };
  }

  async rollback(session: SessionPayload, jobId: string, fileId: string, body: unknown) {
    const { file, school, area } = await this.file(session, jobId, fileId);
    await this.importer.rollback(school, area, file.batchId, body);
    return { id: fileId };
  }

  /** Drops a file that was never written, and deletes the stored copy with it. */
  async discard(session: SessionPayload, jobId: string, fileId: string) {
    const { job, file, school, area } = await this.file(session, jobId, fileId);
    await this.importer.discard(school, area, file.batchId);
    await prisma.migrationSourceFile.update({ where: { id: fileId }, data: { sealed: null, deletedAt: new Date() } });
    await prisma.migrationJob.update({ where: { id: jobId }, data: { filesCount: Math.max(0, (job.filesCount ?? 1) - 1) } });
    return { id: fileId };
  }

  async report(session: SessionPayload, jobId: string, fileId: string) {
    const { file, school, area } = await this.file(session, jobId, fileId);
    return this.importer.report(school, area, file.batchId);
  }

  /** The original file. Every opening is written to the audit log under the name of the person who opened it. */
  async download(session: SessionPayload, jobId: string, fileId: string) {
    const { job, file } = await this.file(session, jobId, fileId);
    if (!file.sealed) throw new BadRequestException("The file has been deleted.");
    const content = unseal(Buffer.from(file.sealed));
    await prisma.auditLog.create({ data: { schoolId: job.schoolId, actorId: session.userId, action: "EXPORT", entityType: "MigrationSourceFile", entityId: fileId, metadata: { summary: `Migration source file opened · ${file.fileName}` } } });
    return { fileName: file.fileName, content };
  }
}
