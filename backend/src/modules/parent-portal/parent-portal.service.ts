import type { AttendanceRule } from "../../../../src/lib/domain/attendance-rate";
import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { buildPortalSubjectResults, resolveGradeLabel } from "../../../../src/lib/domain/grading";
import {
  ParentChildPortalView,
  ParentPortalView,
  ParentProfileView,
  PortalFinanceItem,
  PortalResultHistory,
  PortalSubjectOffering,
  PortalTimetableEntry,
  CurriculumTopicView,
  StudentPortalAttendanceView,
  StudentPortalCalendarEvent,
  StudentPortalExamEntry,
  StudentPortalNotificationView
} from "../../../../src/lib/domain/types";
import { attendanceRate as attendanceRateOf, tallyMarks } from "../../../../src/lib/domain/attendance-rate";
import { loadPolicy } from "../attendance-management/attendance.shared";
import { familyReason } from "../../../../src/lib/domain/attendance-reason";
import { formatNigeriaClassName } from "../../../../src/lib/school-options";
import { assertGuardianMaySee, hiddenGuardianPages, loadGuardianPolicy, type GuardianVisible } from "./guardian-policy";
import { noticeDestination } from "../../common/notice-destinations";

const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type LinkedChild = {
  id: string;
  /** The school this child is at — not necessarily the one their parent signed in to. */
  schoolId: string;
  admissionNumber: string;
  firstName: string;
  lastName: string;
  middleName?: string | null;
  currentClass?: { id: string; name: string; arm: string | null; category?: string | null; department?: { name: string } | null } | null;
};

function formatClassName(name?: string | null, arm?: string | null) {
  if (!name) return "Unassigned";
  return formatNigeriaClassName(arm ? `${name} - ${arm}` : name);
}

function formatStudentName(student: { firstName: string; lastName: string; middleName?: string | null }) {
  return [student.firstName, student.middleName, student.lastName].filter(Boolean).join(" ");
}

function resolveDepartmentTrack(classRoom?: LinkedChild["currentClass"]) {
  if (!classRoom) return undefined;
  if (classRoom.department?.name) return classRoom.department.name;
  const category = classRoom.category?.toLowerCase() ?? "";
  const arm = classRoom.arm?.trim();
  if (category.includes("senior") && arm && !["A", "B", "C"].includes(arm.toUpperCase())) return arm;
  return undefined;
}

function isAudienceForParent(audience: string, classNames: string[]) {
  const normalized = audience.toLowerCase();
  return (
    normalized.includes("parent") ||
    normalized.includes("guardian") ||
    normalized.includes("school") ||
    normalized.includes("all") ||
    classNames.some((className) => normalized.includes(className.toLowerCase()))
  );
}

function buildAttendanceView(records: Array<{ id: string; date: Date; status: string; reason?: string | null; reasonCode?: string | null }>,attendanceRule: AttendanceRule = true): StudentPortalAttendanceView {
  const present = records.filter((item) => item.status === "PRESENT").length;
  const absent = records.filter((item) => item.status === "ABSENT").length;
  const late = records.filter((item) => item.status === "LATE").length;
  const excused = records.filter((item) => item.status === "EXCUSED").length;
  // The one attendance rule: an excused day is not counted, a late day counts under the school's policy, and with nothing counted there is no rate — never a made-up 0%.
  const rate = attendanceRateOf(tallyMarks(records.map((item) => item.status)), attendanceRule);

  return {
    summary: {
      totalDays: records.length,
      present,
      absent,
      late,
      excused,
      attendanceRate: rate,
      lowAttendanceWarning: rate !== null && rate < 90 ? "Attendance is below the 90% watch threshold." : undefined
    },
    records: records.map((item) => ({
      id: item.id,
      date: item.date.toISOString(),
      status: item.status as StudentPortalAttendanceView["records"][number]["status"],
      // The reason the school chose is a family's to read; the note typed beside it is written for colleagues.
      reason: familyReason(item) || undefined
    })),
    chart: [
      { label: "Present", value: present },
      { label: "Late", value: late },
      { label: "Excused", value: excused },
      { label: "Absent", value: absent }
    ]
  };
}

@Injectable()
export class ParentPortalService {
  private assertParentSession(session: SessionPayload) {
    if (session.role !== "PARENT") {
      throw new ForbiddenException("Parent portal data is only available to parent or guardian accounts.");
    }
  }

  private async getGuardianContext(session: SessionPayload) {
    this.assertParentSession(session);
    // A login can be a guardian at several schools; this family is all of them at once.
    const rows = await prisma.guardian.findMany({
      where: { userId: session.userId, mergedIntoId: null },
      include: {
        user: true,
        students: {
          include: {
            student: { include: { currentClass: { include: { department: true } } } }
          },
          orderBy: { student: { admissionNumber: "asc" } }
        }
      },
      orderBy: { createdAt: "asc" }
    });

    if (!rows.length) {
      throw new NotFoundException("No guardian profile is linked to this parent account.");
    }

    const guardian = rows.find((row) => row.schoolId === session.schoolId) ?? rows[0]!;
    return Object.assign(guardian, {
      schoolIds: [...new Set(rows.map((row) => row.schoolId))],
      students: rows.flatMap((row) => row.students)
    });
  }

  /** Every school this login is a guardian at — what each of this service's reads is scoped to. */
  private async schoolsOf(session: SessionPayload) {
    const rows = await prisma.guardian.findMany({ where: { userId: session.userId, mergedIntoId: null }, select: { schoolId: true } });
    return [...new Set(rows.map((row) => row.schoolId))];
  }

  private async getAuthorizedChild(session: SessionPayload, studentId: string): Promise<LinkedChild> {
    const guardian = await this.getGuardianContext(session);
    const link = guardian.students.find((item) => item.studentId === studentId);
    if (!link) {
      throw new ForbiddenException("This child is not linked to your guardian account.");
    }

    return link.student;
  }

  async listLinkedChildren(session: SessionPayload) {
    this.assertParentSession(session);
    const guardian = await this.getGuardianContext(session);
    return Promise.all(guardian.students.map((item) => this.buildChildOverview(item.student)));
  }

  private async getAttendance(schoolId: string, studentId: string) {
    const records = await prisma.studentAttendance.findMany({
      where: { schoolId, studentId, subjectId: null },
      orderBy: { date: "desc" },
      take: 120
    });
    return buildAttendanceView(records, await loadPolicy(schoolId));
  }

  private async getResults(student: LinkedChild): Promise<PortalResultHistory[]> {
    const sheets = await prisma.resultSheet.findMany({
      where: { schoolId: student.schoolId, studentId: student.id, status: "PUBLISHED", publishedAt: { not: null } },
      include: {
        term: { include: { academicSession: true } },
        scoreEntries: {
          include: { subject: true, assessmentComponent: true },
          orderBy: { recordedAt: "asc" }
        }
      },
      orderBy: { publishedAt: "desc" }
    });

    return sheets.map((sheet) => {
      const subjects = buildPortalSubjectResults(sheet.scoreEntries);

      return {
        id: sheet.id,
        session: sheet.term.academicSession.name,
        term: sheet.term.name,
        average: Number(sheet.averageScore),
        grade: sheet.grade ?? resolveGradeLabel(Number(sheet.averageScore)).label,
        position: sheet.position ?? undefined,
        publishedAt: sheet.publishedAt?.toISOString() ?? new Date(0).toISOString(),
        teacherComment: sheet.teacherComment ?? undefined,
        principalComment: sheet.principalComment ?? undefined,
        reportCardUrl: `/api/v1/reports/report-card/${student.id}`,
        subjects
      };
    });
  }

  private async getFees(schoolId: string, studentId: string): Promise<PortalFinanceItem[]> {
    const invoices = await prisma.invoice.findMany({
      where: { schoolId, studentId },
      include: { payments: { include: { receipts: true } }, items: true },
      orderBy: { issuedOn: "desc" }
    });

    return invoices.map((invoice) => ({
      id: invoice.id,
      title: invoice.items[0]?.description ?? invoice.invoiceNumber,
      amount: Number(invoice.total),
      balance: Number(invoice.balance),
      dueOn: invoice.dueOn.toISOString(),
      issuedOn: invoice.issuedOn.toISOString(),
      status: invoice.status,
      canPay: Number(invoice.balance) > 0 && !["VOID", "PAID"].includes(invoice.status),
      paymentUrl: Number(invoice.balance) > 0 && !["VOID", "PAID"].includes(invoice.status) ? `/api/v1/finance/payments` : undefined,
      payments: invoice.payments.map((payment) => ({
        id: payment.id,
        reference: payment.reference,
        amount: Number(payment.amount),
        paidAt: payment.paidAt?.toISOString(),
        status: payment.status,
        method: payment.method,
        receiptNumber: payment.receipts[0]?.receiptNumber
      }))
    }));
  }

  private async currentTerm(schoolId: string) {
    return prisma.term.findFirst({
      where: { schoolId, isCurrent: true },
      include: { academicSession: true }
    });
  }

  private async getSubjectOfferings(schoolId: string, classId?: string | null): Promise<PortalSubjectOffering[]> {
    if (!classId) return [];
    const [term, assignments] = await Promise.all([
      this.currentTerm(schoolId),
      prisma.classSubject.findMany({
        where: {
          schoolId: schoolId,
          classId,
          isActive: true,
          subject: {
            deletedAt: null,
            isActive: true
          }
        },
        include: { subject: { include: { department: true } } },
        orderBy: [{ subject: { sortOrder: "asc" } }, { subject: { name: "asc" } }]
      })
    ]);
    const teacherIds = assignments.map((item) => item.teacherId).filter(Boolean) as string[];
    const teachers = teacherIds.length
      ? new Map(
          (
            await prisma.user.findMany({
              where: { schoolId: schoolId, id: { in: teacherIds } },
              select: { id: true, firstName: true, lastName: true }
            })
          ).map((teacher) => [teacher.id, `${teacher.firstName} ${teacher.lastName}`])
        )
      : new Map<string, string>();
    const schemeRows = term
      ? await prisma.schemeOfWork.findMany({
          // A scheme a teacher is still drafting is not the school's plan yet: families read only what was approved.
          where: { schoolId: schoolId, classId, termId: term.id, status: "APPROVED" },
          include: {
            topics: { select: { weekType: true, isCovered: true } }
          }
        })
      : [];
    const schemeBySubject = new Map(
      schemeRows.map((row) => {
        const teachingWeeks = row.topics.filter((item) => item.weekType === "TEACHING").length;
        const coveredWeeks = row.topics.filter((item) => item.weekType === "TEACHING" && item.isCovered).length;
        const coveragePercent = teachingWeeks === 0 ? 0 : Number(((coveredWeeks / teachingWeeks) * 100).toFixed(0));
        return [
          row.subjectId,
          {
            id: row.id,
            status: row.status,
            teachingWeeks,
            coveredWeeks,
            coveragePercent
          }
        ];
      })
    );

    return assignments.map((assignment) => ({
      id: assignment.subject.id,
      name: assignment.subject.name,
      code: assignment.subject.code,
      departmentName: assignment.subject.department?.name,
      track: assignment.subject.trackSpecific ?? assignment.subject.subjectCombination ?? undefined,
      teacherName: assignment.teacherId ? teachers.get(assignment.teacherId) : undefined,
      periodsPerWeek: assignment.subject.periodsPerWeek,
      isCore: assignment.subject.isCore,
      isOptional: assignment.subject.isOptional,
      schemeOfWorkId: schemeBySubject.get(assignment.subjectId)?.id,
      schemeStatus: schemeBySubject.get(assignment.subjectId)?.status,
      coveragePercent: schemeBySubject.get(assignment.subjectId)?.coveragePercent,
      coveredWeeks: schemeBySubject.get(assignment.subjectId)?.coveredWeeks,
      teachingWeeks: schemeBySubject.get(assignment.subjectId)?.teachingWeeks
    }));
  }

  private async getCurriculumTopics(schoolId: string, classId?: string | null): Promise<CurriculumTopicView[]> {
    if (!classId) return [];
    const topics = await prisma.curriculumTopic.findMany({
      where: { schoolId: schoolId, classId, status: "ACTIVE" },
      include: { academicSession: true, term: true, classRoom: true, subject: true },
      orderBy: [{ term: { order: "asc" } }, { subject: { name: "asc" } }, { weekNumber: "asc" }]
    });
    return topics.map((topic) => ({
      id: topic.id,
      academicSession: topic.academicSession.name,
      term: topic.term.name,
      classId: topic.classRoom.id,
      className: formatClassName(topic.classRoom.name, topic.classRoom.arm),
      subjectId: topic.subject.id,
      subject: topic.subject.name,
      weekNumber: topic.weekNumber,
      topic: topic.topic,
      subTopic: topic.subTopic ?? undefined,
      learningObjectives: topic.learningObjectives ?? undefined,
      teacherNotes: topic.teacherNotes ?? undefined,
      recommendedResources: topic.recommendedResources ?? undefined,
      assignmentNote: topic.assignmentNote ?? undefined,
      status: topic.status,
      progressStatus: topic.progressStatus,
      actualDateTaught: topic.actualDateTaught?.toISOString()
    }));
  }

  private async getSchemeOfWorkForClassSubject(schoolId: string, classId: string, subjectId: string) {
    const assignment = await prisma.classSubject.findFirst({
      where: {
        schoolId: schoolId,
        classId,
        subjectId,
        isActive: true,
        subject: {
          deletedAt: null,
          isActive: true
        }
      },
      select: { id: true }
    });
    if (!assignment) {
      throw new NotFoundException("This subject is not currently assigned to this child's class.");
    }

    const term = await this.currentTerm(schoolId);
    if (!term) throw new NotFoundException("No active term configured for this school.");

    const sow = await prisma.schemeOfWork.findFirst({
      // Only the approved scheme is the school's word to a family.
      where: { schoolId: schoolId, classId, subjectId, termId: term.id, status: "APPROVED" },
      include: {
        subject: true,
        classRoom: { include: { classLevel: true } },
        academicSession: true,
        teacher: { select: { firstName: true, lastName: true, email: true, avatarUrl: true } },
        approvedBy: { select: { firstName: true, lastName: true } },
        topics: {
          include: {
            coveredBy: { select: { firstName: true, lastName: true } },
            resources: true
          },
          orderBy: [{ weekNumber: "asc" }]
        }
      }
    });
    if (!sow) throw new NotFoundException("No scheme of work has been published for this subject yet.");

    const teachingWeeks = sow.topics.filter((topic) => topic.weekType === "TEACHING");
    const coveredWeeks = teachingWeeks.filter((topic) => topic.isCovered);
    const coveragePercent = teachingWeeks.length === 0 ? 0 : Number(((coveredWeeks.length / teachingWeeks.length) * 100).toFixed(0));
    const currentWeek = teachingWeeks.find((topic) => !topic.isCovered)?.weekNumber;

    return {
      id: sow.id,
      schoolId: sow.schoolId,
      subjectId: sow.subjectId,
      classId: sow.classId,
      academicSessionId: sow.academicSessionId,
      termId: sow.termId,
      teacherId: sow.teacherId ?? undefined,
      status: sow.status,
      returnReason: sow.returnReason ?? undefined,
      submittedAt: sow.submittedAt?.toISOString(),
      approvedAt: sow.approvedAt?.toISOString(),
      subjectName: sow.subject.name,
      subjectCode: sow.subject.code,
      periodsPerWeek: sow.subject.periodsPerWeek,
      requiresLab: sow.subject.requiresLab,
      className: formatClassName(sow.classRoom.classLevel?.name ?? sow.classRoom.name, sow.classRoom.arm),
      level: sow.classRoom.classLevel?.name ?? sow.classRoom.name,
      section: sow.classRoom.section ?? undefined,
      category: sow.classRoom.category ?? undefined,
      arm: sow.classRoom.arm,
      termName: term.name,
      termNumber: term.order,
      academicSessionName: sow.academicSession.name,
      teacherName: sow.teacher ? `${sow.teacher.firstName} ${sow.teacher.lastName}` : undefined,
      teacherEmail: sow.teacher?.email ?? undefined,
      teacherAvatar: sow.teacher?.avatarUrl ?? undefined,
      approvedByName: sow.approvedBy ? `${sow.approvedBy.firstName} ${sow.approvedBy.lastName}` : undefined,
      topics: sow.topics.map((topic) => ({
        id: topic.id,
        weekNumber: topic.weekNumber,
        topic: topic.topic,
        subtopics: Array.isArray(topic.subtopics) ? topic.subtopics.map((item) => String(item)) : undefined,
        behaviouralObjectives: topic.behaviouralObjectives ?? undefined,
        content: topic.content ?? undefined,
        teachingMethods: Array.isArray(topic.teachingMethods) ? topic.teachingMethods.map((item) => String(item)) : undefined,
        teachingAids: Array.isArray(topic.teachingAids) ? topic.teachingAids.map((item) => String(item)) : undefined,
        referenceMaterials: Array.isArray(topic.referenceMaterials) ? topic.referenceMaterials.map((item) => String(item)) : undefined,
        evaluation: topic.evaluation ?? undefined,
        assignment: topic.assignment ?? undefined,
        isCovered: topic.isCovered,
        coveredDate: topic.coveredDate?.toISOString(),
        coveredByName: topic.coveredBy ? `${topic.coveredBy.firstName} ${topic.coveredBy.lastName}` : undefined,
        actualTopicTaught: topic.actualTopicTaught ?? undefined,
        coverageNotes: topic.coverageNotes ?? undefined,
        weekType: topic.weekType,
        sortOrder: topic.sortOrder,
        resources: topic.resources.map((resource) => ({
          id: resource.id,
          resourceType: resource.resourceType,
          title: resource.title,
          url: resource.url ?? undefined,
          filePath: resource.filePath ?? undefined,
          createdAt: resource.createdAt.toISOString()
        }))
      })),
      stats: {
        totalWeeks: sow.topics.length,
        teachingWeeks: teachingWeeks.length,
        coveredWeeks: coveredWeeks.length,
        coveragePercent,
        currentWeek,
        isOnTrack: true
      }
    };
  }

  private async getTimetable(student: LinkedChild) {
    if (!student.currentClass) return { weeklyTimetable: [], examTimetable: [], calendar: [], subjects: [], curriculumTopics: [], departmentTrack: undefined };

    const [term, timetable, exams, events, subjects, curriculumTopics] = await Promise.all([
      prisma.term.findFirst({ where: { schoolId: student.schoolId, isCurrent: true } }),
      prisma.timetableEntry.findMany({
        where: { schoolId: student.schoolId, classId: student.currentClass.id, isPublished: true, subjectId: { not: null } },
        include: { subject: true },
        orderBy: [{ dayOfWeek: "asc" }, { startsAt: "asc" }]
      }),
      prisma.examTimetableEntry.findMany({
        where: { schoolId: student.schoolId, classId: student.currentClass.id },
        include: { subject: true },
        orderBy: { examDate: "asc" }
      }),
      prisma.calendarEvent.findMany({
        where: { schoolId: student.schoolId, endsAt: { gte: new Date() } },
        orderBy: { startsAt: "asc" },
        take: 20
      }),
      this.getSubjectOfferings(student.schoolId, student.currentClass.id),
      this.getCurriculumTopics(student.schoolId, student.currentClass.id)
    ]);
    const className = formatClassName(student.currentClass.name, student.currentClass.arm);
    const teacherIds = timetable.map((item) => item.teacherId).filter(Boolean) as string[];
    const teachers =
      teacherIds.length === 0
        ? new Map<string, string>()
        : new Map(
            (
              await prisma.user.findMany({
                where: { schoolId: student.schoolId, id: { in: teacherIds } },
                select: { id: true, firstName: true, lastName: true }
              })
            ).map((item) => [item.id, `${item.firstName} ${item.lastName}`])
          );

    return {
      weeklyTimetable: timetable
        .filter((item) => !item.termId || item.termId === term?.id)
        .map<PortalTimetableEntry>((item) => ({
          id: item.id,
          day: dayNames[item.dayOfWeek] ?? `Day ${item.dayOfWeek}`,
          time: `${item.startsAt} - ${item.endsAt}`,
          subject: item.subject?.name ?? "Free Period",
          venue: item.venue ?? "Classroom",
          teacherName: item.teacherId ? teachers.get(item.teacherId) : undefined,
          className
        })),
      examTimetable: exams
        .filter((item) => !item.termId || item.termId === term?.id)
        .map<StudentPortalExamEntry>((item) => ({
          id: item.id,
          subject: item.subject.name,
          examDate: item.examDate.toISOString(),
          time: `${item.startsAt} - ${item.endsAt}`,
          venue: item.venue ?? undefined
        })),
      calendar: events
        .filter((item) => isAudienceForParent(item.audience, [className]))
        .map<StudentPortalCalendarEvent>((item) => ({
          id: item.id,
          title: item.title,
          description: item.description ?? undefined,
          startsAt: item.startsAt.toISOString(),
          endsAt: item.endsAt.toISOString(),
          audience: item.audience
        })),
      subjects,
      curriculumTopics,
      departmentTrack: resolveDepartmentTrack(student.currentClass)
    };
  }

  private async getServices(schoolId: string, studentId: string) {
    const [transport, hostel, library] = await Promise.all([
      prisma.transportAssignment.findMany({
        where: { schoolId: schoolId, studentId },
        include: { route: true },
        orderBy: { stopName: "asc" }
      }),
      prisma.hostelAllocation.findMany({
        where: { schoolId: schoolId, studentId },
        include: { room: { include: { building: true } } },
        orderBy: { startDate: "desc" }
      }),
      prisma.libraryLoan.findMany({
        where: { schoolId: schoolId, studentId },
        include: { book: true },
        orderBy: { dueAt: "asc" }
      })
    ]);

    return {
      transport: transport.map((item) => ({
        routeName: item.route.name,
        driverName: item.route.driverName,
        driverPhone: item.route.driverPhone,
        vehicleRegNo: item.route.vehicleRegNo,
        stopName: item.stopName,
        amount: Number(item.amount)
      })),
      hostel: hostel.map((item) => ({
        building: item.room.building.name,
        room: item.room.name,
        startDate: item.startDate.toISOString(),
        endDate: item.endDate?.toISOString()
      })),
      library: library.map((loan) => ({
        id: loan.id,
        title: loan.book.title,
        author: loan.book.author,
        borrowedAt: loan.borrowedAt.toISOString(),
        dueAt: loan.dueAt.toISOString(),
        returnedAt: loan.returnedAt?.toISOString(),
        fineAmount: Number(loan.fineAmount)
      }))
    };
  }

  private async buildChildOverview(student: LinkedChild): Promise<ParentChildPortalView> {
    // A child is read under their own school's choice about what parents may see, not the other school's.
    const policy = await loadGuardianPolicy(student.schoolId);
    const shows = (what: GuardianVisible) => policy.sees.has(what);
    // What the school keeps back is never fetched, so it is never in the payload — hiding it in the page alone would still hand it over.
    const [attendanceFull, resultsFull, financeFull, timetableFull, services] = await Promise.all([
      shows("Attendance") ? this.getAttendance(student.schoolId, student.id) : null,
      shows("Results") ? this.getResults(student) : null,
      shows("Fees") ? this.getFees(student.schoolId, student.id) : null,
      this.getTimetable(student),
      this.getServices(student.schoolId, student.id)
    ]);
    const timetable = shows("Timetable") ? timetableFull : { ...timetableFull, weeklyTimetable: [], examTimetable: [] };
    const attendance = attendanceFull ?? undefined;
    const resultHistory = (resultsFull ?? []).map((sheet) => (shows("Report cards") ? sheet : { ...sheet, reportCardUrl: undefined }));
    const finance = financeFull ?? [];
    const latestResult = resultHistory[0];
    const outstandingBalance = finance.reduce((sum, item) => sum + item.balance, 0);
    const notes = [
      attendance?.summary.lowAttendanceWarning,
      outstandingBalance > 0 ? "Outstanding fee balance" : undefined,
      shows("Results") && !latestResult ? "No published result yet" : undefined
    ].filter(Boolean) as string[];

    return {
      studentId: student.id,
      studentName: formatStudentName(student),
      admissionNumber: student.admissionNumber,
      className: formatClassName(student.currentClass?.name, student.currentClass?.arm),
      attendanceRate: attendance?.summary.attendanceRate ?? null,
      averageScore: latestResult?.average ?? 0,
      outstandingBalance,
      nextClass: timetable.weeklyTimetable[0] ? `${timetable.weeklyTimetable[0].subject} ${timetable.weeklyTimetable[0].time}` : "No next class",
      latestResult,
      attendance,
      examTimetable: timetable.examTimetable,
      calendar: timetable.calendar,
      weeklyTimetable: timetable.weeklyTimetable,
      subjects: timetable.subjects,
      curriculumTopics: timetable.curriculumTopics,
      departmentTrack: timetable.departmentTrack,
      resultHistory,
      finance,
      transport: services.transport,
      hostel: services.hostel,
      library: services.library,
      notes: notes.length ? notes : ["Stable student profile"],
      hidden: hiddenGuardianPages(policy)
    };
  }

  async getParentDashboard(session: SessionPayload): Promise<ParentPortalView> {
    this.assertParentSession(session);
    const guardian = await this.getGuardianContext(session);
    const children = await Promise.all(guardian.students.map((item) => this.buildChildOverview(item.student)));
    const outstanding = children.reduce((sum, child) => sum + child.outstandingBalance, 0);
    const announcements = await this.getParentAnnouncements(session);
    const notifications = await this.getParentNotifications(session);
    // Shown when any of this family's schools shows fees to parents.
    const feesShown = (await Promise.all(guardian.schoolIds.map((id) => loadGuardianPolicy(id)))).some((policy) => policy.sees.has("Fees"));

    return {
      parentId: guardian.id,
      parentName: `${guardian.firstName} ${guardian.lastName}`,
      contactEmail: guardian.email ?? guardian.user?.email,
      contactPhone: guardian.phone,
      headline: children.length > 1 ? "All your children in one family view" : "Monitor your child's school progress",
      familyStats: [
        { label: "Children", value: String(children.length) },
        ...(feesShown ? [{ label: "Outstanding", value: `NGN ${outstanding.toLocaleString("en-NG")}` }] : []),
        { label: "Alerts", value: String(children.filter((child) => child.notes.some((note) => note !== "Stable student profile")).length) }
      ],
      children,
      announcements,
      notifications
    };
  }

  async getChildOverviewForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    return this.buildChildOverview(child);
  }

  async getChildAttendanceForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    await assertGuardianMaySee(child.schoolId, "Attendance");
    return this.getAttendance(child.schoolId, studentId);
  }

  async getChildResultsForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    await assertGuardianMaySee(child.schoolId, "Results");
    const sheets = await this.getResults(child);
    const cards = (await loadGuardianPolicy(child.schoolId)).sees.has("Report cards");
    return cards ? sheets : sheets.map((sheet) => ({ ...sheet, reportCardUrl: undefined }));
  }

  async getChildFeesForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    await assertGuardianMaySee(child.schoolId, "Fees");
    return this.getFees(child.schoolId, studentId);
  }

  async getChildSubjectsForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    return this.getSubjectOfferings(child.schoolId, child.currentClass?.id);
  }

  async getChildTimetableForParent(session: SessionPayload, studentId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    await assertGuardianMaySee(child.schoolId, "Timetable");
    return this.getTimetable(child);
  }

  async getChildSubjectSchemeOfWorkForParent(session: SessionPayload, studentId: string, subjectId: string) {
    this.assertParentSession(session);
    const child = await this.getAuthorizedChild(session, studentId);
    if (!child.currentClass?.id) {
      throw new NotFoundException("This child is not currently assigned to a class.");
    }
    return this.getSchemeOfWorkForClassSubject(child.schoolId, child.currentClass.id, subjectId);
  }

  async getParentAnnouncements(session: SessionPayload) {
    this.assertParentSession(session);
    const guardian = await this.getGuardianContext(session);
    const showing = (await Promise.all(guardian.schoolIds.map(async (id) => ((await loadGuardianPolicy(id)).sees.has("Announcements") ? id : null)))).filter((id): id is string => Boolean(id));
    if (!showing.length) return [];
    const classNames = guardian.students.map((item) => formatClassName(item.student.currentClass?.name, item.student.currentClass?.arm));
    const announcements = await prisma.announcement.findMany({
      where: {
        schoolId: { in: showing },
        publishedAt: { lte: new Date() },
        OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }]
      },
      orderBy: { publishedAt: "desc" },
      take: 50
    });

    return announcements.filter((item) => isAudienceForParent(item.audience, classNames)).map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.body,
      time: item.publishedAt.toISOString()
    }));
  }

  async getParentNotifications(session: SessionPayload): Promise<StudentPortalNotificationView[]> {
    this.assertParentSession(session);
    const notifications = await prisma.notificationLog.findMany({
      where: {
        // Every school this login is a guardian at writes to the same person.
        schoolId: { in: await this.schoolsOf(session) },
        // Addressed to this parent and nobody else. An unaddressed notification
        // is a school-wide one — in this product those are the admissions
        // pipeline's, about other families' children, and a parent has no
        // business reading them. What a parent is meant to see school-wide
        // comes through announcements, which are audience-checked.
        userId: session.userId,
        // One item per event: the bell lists what is in the portal, not each carrier's copy of it (the same notice also goes out by SMS or email).
        channel: "IN_APP"
      },
      orderBy: { sentAt: { sort: "desc", nulls: "last" } },
      take: 50
    });

    return notifications.map((item) => ({
      id: item.id,
      title: item.title,
      body: item.body,
      channel: item.channel,
      status: item.status,
      href: noticeDestination("parent", item.title, item.metadata),
      sentAt: item.sentAt?.toISOString()
    }));
  }

  async getParentProfile(session: SessionPayload): Promise<ParentProfileView> {
    this.assertParentSession(session);
    const guardian = await this.getGuardianContext(session);
    return {
      parentId: guardian.id,
      parentName: `${guardian.firstName} ${guardian.lastName}`,
      relationship: guardian.relationship,
      phone: guardian.phone,
      email: guardian.email ?? guardian.user?.email,
      address: guardian.address ?? undefined,
      canReceiveSms: guardian.canReceiveSms,
      canReceiveEmail: guardian.canReceiveEmail,
      linkedChildren: guardian.students.map((item) => ({
        studentId: item.student.id,
        studentName: formatStudentName(item.student),
        className: formatClassName(item.student.currentClass?.name, item.student.currentClass?.arm),
        admissionNumber: item.student.admissionNumber
      }))
    };
  }
}
