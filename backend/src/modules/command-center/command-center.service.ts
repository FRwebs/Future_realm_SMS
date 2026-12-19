import { loadPolicy } from "../attendance-management/attendance.shared";
import { loadAll } from "../score-results/arm";
import { moneyWords, paymentWords, returnWords, studentWords } from "../../../../src/lib/domain/activity-words";
import { unbilledAdmissionMoney } from "../../common/admission-money";
import { Injectable } from "@nestjs/common";
import { refuseTeaching } from "../../common/teaching-scope";
import { endOfDay, startOfDay } from "date-fns";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { attendanceRate, tallyCounts } from "../../../../src/lib/domain/attendance-rate";
import { prisma } from "../../../../src/lib/db/prisma";
import { walletIsLow } from "../../../../src/lib/domain/wallet-floor";
import { closedDays } from "../../common/school-calendar";
import { currentTerm, isSchoolDay, today } from "../attendance-management/attendance.shared";

/**
 * The figures behind M01 Command Center · Today.
 *
 * One endpoint rather than six, because the tab shows them together or not at
 * all — six calls would mean six round trips to paint one row of cards, and the
 * term lookup that four of them need would run four times.
 *
 * Everything here is scoped to the session's school and, where a term applies,
 * to the current term. Nothing in this service takes a schoolId from the
 * caller: a principal reads their own school or nothing.
 */

export type CommandCenterActivity = {
  id: string;
  actor: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  at: string;
  /** How many different records this line stands for, once like entries are folded together. */
  count: number;
  /** How many entries those were: one term saved twice is one record, two times. */
  times: number;
  /** What was done, in words that name it — money coming in and going back. Such a line is never folded. */
  said?: string;
};

export type CommandCenterToday = {
  students: { active: number; joinedThisTerm: number; withdrawnTotal: number };
  attendance: {
    /** Null when nothing has been marked today — "no data" is not "0%". */
    ratePct: number | null;
    present: number;
    marked: number;
    classesTotal: number;
    classesUnmarked: number;
    /** What closed the school today, where the calendar says it is closed: no register is due. */
    closed?: string | null;
  };
  collection: { collected: number; expected: number };
  results: { submitted: number; expected: number; returned: number };
  credits: { sms: number; whatsapp: number; threshold: number; low: boolean; configured: boolean };
  sync: { pending: number; lastSyncedAt: string | null };
  activity: CommandCenterActivity[];
  term: { id: string; name: string; startsOn: string | null; endsOn: string | null } | null;
};

@Injectable()
export class CommandCenterService {
  ok<T>(data: Promise<T> | T, message = "Request completed") {
    return Promise.resolve(data).then((resolved) => ({
      ok: true,
      success: true,
      message,
      data: resolved,
    }));
  }

  async today(session: SessionPayload): Promise<CommandCenterToday> {
    // The school's money, roll and audit feed are not a teacher's day. Theirs is read from My Day.
    await refuseTeaching(session, "My Day");
    const schoolId = session.schoolId;
    const now = new Date();
    const dayStart = startOfDay(now);
    const dayEnd = endOfDay(now);

    const term = await prisma.term.findFirst({
      where: { isCurrent: true, academicSession: { schoolId } },
      select: { id: true, name: true, startDate: true, endDate: true },
    });
    // Without a current term, "this term" has no meaning — the counts that
    // depend on one report 0 rather than silently widening to all of history.
    const termStart = term?.startDate ?? null;

    const [
      activeStudents,
      joinedThisTerm,
      withdrawnTotal,
      attendanceToday,
      markedClasses,
      classesTotal,
      invoiceAgg,
      wallet,
      pendingSync,
      lastSynced,
      auditRows,
    ] = await Promise.all([
      prisma.student.count({ where: { schoolId, status: "ACTIVE" } }),
      termStart
        ? prisma.student.count({ where: { schoolId, admissionDate: { gte: termStart } } })
        : Promise.resolve(0),
      // Not "withdrawn this term": Student carries admissionDate but no record
      // of when a status changed, so the term window cannot be computed from it
      // and this is the running total. The card says so rather than implying a
      // window it does not have. Giving Student a statusChangedAt — or reading
      // the audit log for the transition — is what would narrow it.
      prisma.student.count({ where: { schoolId, status: "WITHDRAWN" } }),
      prisma.studentAttendance.groupBy({
        by: ["status"],
        // The day's register only: a period-by-period mark is not a second child, and the Attendance page does not count it either.
        where: { schoolId, date: { gte: dayStart, lte: dayEnd }, subjectId: null },
        _count: { _all: true },
      }),
      prisma.studentAttendance.findMany({
        where: { schoolId, date: { gte: dayStart, lte: dayEnd }, subjectId: null },
        select: { classId: true },
        distinct: ["classId"],
      }),
      prisma.classRoom.count({ where: { schoolId } }),
      prisma.invoice.aggregate({
        where: { schoolId, status: { not: "VOID" } },
        _sum: { total: true, balance: true },
      }),
      prisma.notificationWallet.findUnique({ where: { schoolId } }),
      prisma.syncDraft.count({ where: { schoolId, userId: session.userId, syncedAt: null } }),
      prisma.syncDraft.findFirst({
        where: { schoolId, userId: session.userId, syncedAt: { not: null } },
        orderBy: { syncedAt: "desc" },
        select: { syncedAt: true },
      }),
      prisma.auditLog.findMany({
        where: { schoolId },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: {
          id: true,
          action: true,
          entityType: true,
          createdAt: true,
          actorId: true,
          entityId: true,
          metadata: true,
          actor: { select: { firstName: true, lastName: true, preferredName: true, role: true } },
        },
      }),
    ]);

    // The calendar is kept in days, and today is the day it is in Lagos — not the server's midnight read in UTC.
    const lagosToday = new Date(Date.now() + 3_600_000);
    // A weekend or a mid-term break owes no register any more than a closure does, so neither reads as "not marked".
    const calendar = await currentTerm(schoolId);
    const closedToday = Object.values(await closedDays(schoolId, lagosToday, lagosToday))[0] ?? (calendar && !isSchoolDay(calendar, today()) ? "Not a school day" : null);
    const marked = attendanceToday.reduce((sum, row) => sum + row._count._all, 0);
    const present = attendanceToday
      .filter((row) => row.status === "PRESENT" || row.status === "LATE")
      .reduce((sum, row) => sum + row._count._all, 0);

    const unbilled = await unbilledAdmissionMoney(schoolId, termStart);

    const total = Number(invoiceAgg._sum.total ?? 0);
    const balance = Number(invoiceAgg._sum.balance ?? 0);

    // A sheet is one subject in one arm, counted as Review counts it. The rows underneath are one per child, which made the same school read
    // "30 of 35" here and "9 of 16" there.
    const sheetTerm = calendar ? { id: calendar.id, name: calendar.name, session: calendar.academicSession?.name ?? "" } : null;
    const sheets = sheetTerm ? (await loadAll(schoolId, sheetTerm)).flatMap((arm) => arm.subjects) : [];
    const expected = sheets.length;
    const submitted = sheets.filter((sheet) => sheet.state === "Submitted" || sheet.state === "Approved").length;
    const returnedSheets = sheets.filter((sheet) => sheet.state === "Returned").length;

    return {
      students: { active: activeStudents, joinedThisTerm, withdrawnTotal },
      attendance: {
        // The school's own late and excused rules.
        ratePct: attendanceRate(tallyCounts(attendanceToday.map((row) => ({ status: row.status, count: row._count._all }))), await loadPolicy(session.schoolId)),
        present,
        marked,
        classesTotal,
        classesUnmarked: closedToday ? 0 : Math.max(0, classesTotal - markedClasses.length),
        closed: closedToday,
      },
      collection: { collected: total - balance + unbilled, expected: total + unbilled },
      results: {
        submitted,
        expected,
        returned: returnedSheets,
      },
      credits: {
        sms: wallet?.smsBalance ?? 0,
        whatsapp: wallet?.whatsappBalance ?? 0,
        threshold: wallet?.lowBalanceThreshold ?? 0,
        low: walletIsLow(wallet),
        // A school with no wallet row has not set messaging up at all, which
        // the card has to say differently from a wallet that has run dry.
        configured: Boolean(wallet),
      },
      sync: { pending: pendingSync, lastSyncedAt: lastSynced?.syncedAt?.toISOString() ?? null },
      activity: this.foldActivity(await this.sayMoney(schoolId, auditRows)),
      term: term
        ? {
            id: term.id,
            name: term.name,
            startsOn: term.startDate?.toISOString() ?? null,
            endsOn: term.endDate?.toISOString() ?? null,
          }
        : null,
    };
  }

  /**
   * Entries that name someone say who. Money is said in full: whose and how much. A payment recorded at the bursary writes the money
   * itself, the note of it and its receipt, and only one of them is shown.
   */
  private async sayMoney<T extends { id: string; action: string; entityType: string; entityId: string; metadata: unknown }>(schoolId: string, rows: T[]): Promise<Array<T & { said?: string }>> {
    const meta = (row: T) => (row.metadata ?? {}) as { summary?: unknown; studentId?: unknown };
    const summaryOf = (row: T) => String(meta(row).summary ?? "");
    /** The pupil a new record is about, where the entry is about one. */
    const pupilOf = (row: T) => row.action !== "CREATE" ? null
      : row.entityType === "Student" ? row.entityId
      : row.entityType === "Invoice" && typeof meta(row).studentId === "string" ? String(meta(row).studentId)
      : null;
    const money = rows.filter((row) => row.entityType === "Payment");
    const receipts = rows.filter((row) => row.entityType === "Receipt" && row.action === "CREATE");
    const [payments, pupils, issued] = await Promise.all([
      money.length ? prisma.payment.findMany({
        where: { schoolId, id: { in: money.map((row) => row.entityId) } },
        select: { id: true, amount: true, student: { select: { firstName: true, lastName: true } } },
      }) : [],
      rows.some(pupilOf) ? prisma.student.findMany({
        where: { schoolId, id: { in: rows.map(pupilOf).filter((id): id is string => Boolean(id)) } },
        select: { id: true, firstName: true, lastName: true },
      }) : [],
      receipts.length ? prisma.receipt.findMany({ where: { schoolId, id: { in: receipts.map((row) => row.entityId) } }, select: { id: true, paymentId: true } }) : [],
    ]);
    const paid = new Map(payments.map((payment) => [payment.id, payment]));
    const named = new Map(pupils.map((pupil) => [pupil.id, `${pupil.firstName} ${pupil.lastName}`]));
    const received = new Set(money.filter((row) => row.action === "PAYMENT" && paid.has(row.entityId)).map((row) => row.entityId));
    // A receipt made with a payment in the same list is part of that payment, not a second act.
    const inList = new Set(money.map((row) => row.entityId));
    const folded = new Set(issued.filter((receipt) => receipt.paymentId !== null && inList.has(receipt.paymentId)).map((receipt) => receipt.id));

    return rows.flatMap((row) => {
      const summary = summaryOf(row);
      if (row.entityType === "Receipt" && folded.has(row.entityId)) return [];
      if (row.entityType !== "Payment") {
        const id: string | null = pupilOf(row);
        const name = id ? named.get(id) : undefined;
        const said = returnWords(summary) ?? (!name ? null : row.entityType === "Invoice" ? `raised an invoice for ${name}` : studentWords(summary, name));
        return [said ? { ...row, said } : row];
      }
      if (received.has(row.entityId) && summary.startsWith("Payment recorded")) return [];
      const payment = paid.get(row.entityId);
      const child = payment?.student ? `${payment.student.firstName} ${payment.student.lastName}` : null;
      const said = row.action === "PAYMENT" && payment ? paymentWords(Number(payment.amount), child) : moneyWords(summary, child);
      return [said ? { ...row, said } : row];
    });
  }

  /**
   * "Mrs Folake Adeniyi approved 12 score sheets" is one line on the page and
   * twelve rows in the log. Consecutive rows by the same person doing the same
   * thing to the same kind of record fold into one, carrying the count — which
   * is what the mockup's Activity list shows.
   */
  private foldActivity(
    rows: Array<{
      id: string;
      action: string;
      entityType: string;
      entityId: string;
      createdAt: Date;
      actorId: string | null;
      actor: {
        firstName: string;
        lastName: string;
        preferredName: string | null;
        role: string;
      } | null;
      said?: string;
    }>,
  ): CommandCenterActivity[] {
    const folded: CommandCenterActivity[] = [];
    let seen = new Set<string>();

    for (const row of rows) {
      const name = row.actor
        ? row.actor.preferredName?.trim() ||
          [row.actor.firstName, row.actor.lastName].filter(Boolean).join(" ")
        : null;
      const previous = folded[folded.length - 1];

      if (
        previous &&
        !previous.said &&
        !row.said &&
        previous.actor === name &&
        previous.action === row.action &&
        previous.entityType === row.entityType
      ) {
        seen.add(row.entityId);
        previous.count = seen.size;
        previous.times += 1;
        continue;
      }

      folded.push({
        id: row.id,
        actor: name,
        actorRole: row.actor?.role ?? null,
        action: row.action,
        entityType: row.entityType,
        at: row.createdAt.toISOString(),
        count: 1,
        times: 1,
        ...(row.said ? { said: row.said } : {}),
      });

      seen = new Set([row.entityId]);
      if (folded.length >= 6) break;
    }

    return folded;
  }
}
