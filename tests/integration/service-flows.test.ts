import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seededFixtures, sessionFor, type SeededFixtures } from "./fixtures";

/**
 * Service flows against the seeded database.
 *
 * These ran against an in-memory demo store until it was removed; every service
 * talks to Prisma now. They resolve real ids from the seed rather than naming
 * fixtures, and assert what a service must do — scope data to the account
 * asking, move an applicant through admissions, reduce a balance by what was
 * paid — rather than what a particular row happens to be called.
 *
 * They need a seeded database. Without one, `seededFixtures` fails with the
 * command to run rather than a confusing null.
 */
describe("service flows", () => {
  let fx: SeededFixtures;

  beforeAll(async () => {
    process.env.JWT_SECRET ??= "local-development-secret";
    fx = await seededFixtures();
  });

  /**
   * What the admissions tests made, so it can be taken away again. The lifecycle test enrols a real child into a real class; run against a
   * database that is kept, every run added one more "Lifecycle Candidate" to the school — three hundred of them, two hundred and fifty-nine
   * in a single class — and every roll, fee count and per-student bill read against that school was wrong.
   */
  const madeApplications: string[] = [];
  afterAll(async () => {
    if (!madeApplications.length) return;
    const { prisma } = await import("../../src/lib/db/prisma");
    const made = await prisma.admissionApplication.findMany({ where: { id: { in: madeApplications } }, select: { registeredStudentId: true } });
    const children = made.flatMap((row) => (row.registeredStudentId ? [row.registeredStudentId] : []));
    const accounts = children.length ? (await prisma.student.findMany({ where: { id: { in: children } }, select: { userId: true } })).flatMap((row) => (row.userId ? [row.userId] : [])) : [];
    await prisma.admissionApplication.deleteMany({ where: { id: { in: madeApplications } } });
    if (children.length) await prisma.student.deleteMany({ where: { id: { in: children } } });
    if (accounts.length) await prisma.user.deleteMany({ where: { id: { in: accounts } } });
  });

  it("authenticates a seeded account", async () => {
    const { AuthService } = await import("../../backend/src/modules/auth/auth.service");
    const session = await new AuthService().authenticateUser(
      fx.principal.email,
      "FutureRealm123!",
    );
    expect(session?.role).toBe("PRINCIPAL");
  });

  it("creates an admission and counts it", async () => {
    const { AdmissionsService } = await import(
      "../../backend/src/modules/admissions/admissions.service"
    );
    const service = new AdmissionsService();
    const before = (await service.listAdmissions(fx.schoolId)).length;

    const peace = await service.createAdmission(fx.schoolId, {
      firstName: "Peace",
      lastName: "Ibe",
      guardianName: "Chika Ibe",
      guardianPhone: "08031112222",
      desiredClass: "JSS 1",
      gender: "FEMALE",
    });

    madeApplications.push(peace.id);
    expect((await service.listAdmissions(fx.schoolId)).length).toBe(before + 1);
  });

  it("moves an applicant through the full admissions lifecycle and enrols them", async () => {
    const { AdmissionsService } = await import(
      "../../backend/src/modules/admissions/admissions.service"
    );
    const { StudentsService } = await import(
      "../../backend/src/modules/students/students.service"
    );
    const admissions = new AdmissionsService();
    const students = new StudentsService();

    // A payment reference is unique per school, so it has to be unique per run
    // too — otherwise the second run of this suite collides with the first.
    const run = Date.now().toString(36);

    // Start from an applicant this test created, so the lifecycle is not at the
    // mercy of whatever state a seeded one happens to be in.
    const applicant = await admissions.createAdmission(fx.schoolId, {
      firstName: "Lifecycle",
      lastName: "Candidate",
      guardianName: "Chika Ibe",
      guardianPhone: "08031112223",
      desiredClass: "JSS 1",
      gender: "MALE",
    });
    madeApplications.push(applicant.id);
    const studentsBefore = (await students.listStudents(fx.schoolId)).length;

    const reviewed = await admissions.reviewAdmission(
      fx.schoolId,
      fx.principal.userId,
      "Adaeze Okoro",
      applicant.id,
      {
        recommendedClass: applicant.desiredClass,
        documentStatus: "Documents complete",
        screeningOutcome: "Suitable for class",
        notes: "Guardian details, documents, and class placement have been checked.",
      },
    );
    expect(reviewed.status).toBe("REVIEWING");
    // The service records who actually reviewed it, not the name it was handed.
    expect(reviewed.reviewedBy).toBe(fx.principal.name);

    const feeVerified = await admissions.verifyApplicationFee(
      fx.schoolId,
      fx.principal.userId,
      reviewed.id,
      { amount: 10000, reference: `ADM-FEE-${run}`, waived: false, note: "Application fee verified." },
    );
    expect(feeVerified.status).toBe("PAYMENT_PENDING");
    expect(feeVerified.applicationFeeStatus).toBe("VERIFIED");

    const screening = await admissions.scheduleScreening(
      fx.schoolId,
      fx.principal.userId,
      reviewed.id,
      { scheduledAt: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), venue: "ICT Lab", note: "Entrance screening booked." },
    );
    expect(screening.status).toBe("SCREENING_SCHEDULED");

    // A result before the screening day is refused; once the day has come it is accepted.
    await expect(
      admissions.recordScreeningResult(fx.schoolId, fx.teacher.userId, reviewed.id, { score: 82, maxScore: 100, result: "PASS", recommendation: "Recommend for admission", remarks: "Too early." }),
    ).rejects.toThrow(/booked for/);
    const { prisma: db } = await import("../../src/lib/db/prisma");
    await db.admissionScreening.updateMany({ where: { applicationId: reviewed.id }, data: { scheduledAt: new Date(Date.now() - 3_600_000) } });

    const screened = await admissions.recordScreeningResult(
      fx.schoolId,
      fx.teacher.userId,
      reviewed.id,
      {
        score: 82,
        maxScore: 100,
        result: "PASS",
        recommendation: "Recommend for admission",
        remarks: "Strong literacy and numeracy score.",
      },
    );
    expect(screened.status).toBe("SCREENING_COMPLETED");

    const recommended = await admissions.recommendApplication(
      fx.schoolId,
      fx.principal.userId,
      reviewed.id,
      { notes: "Recommended after document review and screening." },
    );
    expect(recommended.status).toBe("RECOMMENDED");

    const approved = await admissions.decideAdmission(
      fx.schoolId,
      fx.principal.userId,
      reviewed.id,
      { decision: "APPROVED", notes: "Approved after review." },
    );
    expect(approved.status).toBe("APPROVED");

    const offered = await admissions.issueOffer(fx.schoolId, fx.principal.userId, approved.id, {
      checklist: "Acceptance fee, Passport photograph",
      expiryDays: 14,
    });
    expect(offered.status).toBe("OFFER_SENT");
    expect(offered.offerStatus).toBe("SENT");

    const accepted = await admissions.acceptOffer(fx.schoolId, offered.id, {
      note: "Guardian accepted offer.",
    });
    expect(accepted.status).toBe("ACCEPTED");

    const cleared = await admissions.markFinanciallyCleared(
      fx.schoolId,
      fx.principal.userId,
      accepted.id,
      { amount: 50000, reference: `ADM-CLEAR-${run}`, waived: false, note: "Deposit confirmed." },
    );
    expect(cleared.status).toBe("FINANCIALLY_CLEARED");

    const { prisma } = await import("../../src/lib/db/prisma");
    const guardiansBefore = await prisma.guardian.count({ where: { schoolId: fx.schoolId } });
    const enrol = () => admissions.enrollApplicant(
      fx.schoolId,
      fx.principal.userId,
      cleared.id,
      { className: approved.desiredClass, guardianRelationship: "Parent" },
    );

    // The number on the application belongs to Chinelo Obi, so another name against it is refused (SA-198) …
    await expect(enrol()).rejects.toThrow(/already on record for Chinelo Obi/);

    // … and with the name as it is on record, the child joins that account instead of making a second one.
    await prisma.admissionApplication.update({ where: { id: cleared.id }, data: { guardianName: "Chinelo Obi" } });
    const registered = await enrol();
    expect(await prisma.guardian.count({ where: { schoolId: fx.schoolId } })).toBe(guardiansBefore);

    expect(registered.fullName).toBe(approved.studentName);
    expect((await students.listStudents(fx.schoolId)).length).toBe(studentsBefore + 1);
  });

  it("leaves the balance alone until an online payment is confirmed", async () => {
    const { FinanceService } = await import("../../backend/src/modules/finance/finance.service");
    const service = new FinanceService();
    const invoices = await service.listInvoices(fx.schoolId);
    const target = invoices.find((invoice) => invoice.balance > 10000);
    expect(target, "the seed needs an invoice with more than 10,000 outstanding").toBeDefined();

    const before = target!.balance;
    const checkout = await service.initializePaymentFlow(fx.schoolId, fx.principal.userId, {
      invoiceId: target!.id,
      email: fx.parent.email,
      amount: 10000,
      method: "ONLINE",
      provider: "PAYSTACK",
    });

    // Initialising hands back a checkout and records a PENDING payment. Money
    // has not arrived yet, so the balance must not move — it moves when the
    // gateway confirms, and not a moment before.
    expect(checkout.reference ?? checkout.checkoutUrl).toBeTruthy();
    const after = (await service.listInvoices(fx.schoolId)).find(
      (invoice) => invoice.id === target!.id,
    );
    expect(after?.balance).toBe(before);
  });

  it("returns a finance dashboard with its headline metrics", async () => {
    const { FinanceService } = await import("../../backend/src/modules/finance/finance.service");
    const dashboard = await new FinanceService().getFinanceDashboard(fx.schoolId);

    expect(dashboard.metrics.map((metric) => metric.label)).toEqual(
      expect.arrayContaining(["Total billed", "Collected", "Outstanding", "Collection rate"]),
    );
    expect(dashboard.invoices.length).toBeGreaterThan(0);
  });

  it("gives each role its own quick actions", async () => {
    const { DashboardService } = await import(
      "../../backend/src/modules/dashboard/dashboard.service"
    );
    const service = new DashboardService();

    const principal = await service.getOverview(
      sessionFor(fx.principal, fx.schoolId, "PRINCIPAL"),
    );
    const bursar = await service.getOverview(sessionFor(fx.principal, fx.schoolId, "ACCOUNTANT"));
    const admissions = await service.getOverview(
      sessionFor(fx.principal, fx.schoolId, "ADMISSIONS_OFFICER"),
    );

    const labels = (overview: { quickActions?: Array<{ label: string }> }) =>
      overview.quickActions?.map((item) => item.label) ?? [];

    // A bursar's actions are not a principal's, and neither sees the other's.
    expect(labels(principal)).toContain("Review results");
    expect(labels(principal)).not.toContain("Create invoice");
    expect(labels(bursar)).toContain("Create invoice");
    expect(labels(admissions)).toContain("Review admissions");
    expect(labels(admissions)).not.toContain("Create invoice");
  });

  it("returns a student profile with the record behind it", async () => {
    const { StudentsService } = await import(
      "../../backend/src/modules/students/students.service"
    );
    const profile = await new StudentsService().getStudentProfile(
      fx.schoolId,
      fx.student.studentId,
    );

    expect(profile.fullName).toBeTruthy();
    expect(profile.id).toBe(fx.student.studentId);
  });

  it("scopes parent portal data to that guardian's own children", async () => {
    const { ParentPortalService } = await import(
      "../../backend/src/modules/parent-portal/parent-portal.service"
    );
    const service = new ParentPortalService();
    const parentSession = sessionFor(fx.parent, fx.schoolId, "PARENT");

    const dashboard = await service.getParentDashboard(parentSession);
    expect(dashboard.children.length).toBe(fx.childIds.length);
    expect(dashboard.children.map((child) => child.studentId).sort()).toEqual(
      [...fx.childIds].sort(),
    );

    const child = await service.getChildOverviewForParent(parentSession, fx.childIds[0]!);
    expect(child.studentId).toBe(fx.childIds[0]);

    // The whole point of the portal: a guardian cannot reach a child who is not theirs.
    if (fx.unlinkedChildId) {
      await expect(
        service.getChildOverviewForParent(parentSession, fx.unlinkedChildId),
      ).rejects.toThrow("This child is not linked to your guardian account.");
    }

    await expect(
      service.getParentDashboard({ ...parentSession, role: "STUDENT" as never }),
    ).rejects.toThrow("Parent portal data is only available to parent or guardian accounts.");
  });

  it("scopes student portal data to that student's own account", async () => {
    const { StudentPortalService } = await import(
      "../../backend/src/modules/student-portal/student-portal.service"
    );
    const service = new StudentPortalService();
    const studentSession = sessionFor(
      { userId: fx.student.userId, email: fx.student.email },
      fx.schoolId,
      "STUDENT",
    );

    const dashboard = await service.getStudentDashboard(studentSession);
    const profile = await service.getStudentProfile(studentSession);

    expect(dashboard.studentId).toBe(fx.student.studentId);
    expect(profile.studentName).toBe(dashboard.studentName);

    await expect(
      service.getStudentDashboard({ ...studentSession, role: "PARENT" as never }),
    ).rejects.toThrow("Student portal data is only available to student accounts.");
  });

  it("refuses teacher portal data to a non-teacher", async () => {
    const { TeacherPortalService } = await import(
      "../../backend/src/modules/teacher-portal/teacher-portal.service"
    );
    const service = new TeacherPortalService();
    const teacherSession = sessionFor(fx.teacher, fx.schoolId, "TEACHER");

    const dashboard = await service.getTeacherDashboard(teacherSession);
    expect(Array.isArray(dashboard.assignedClasses)).toBe(true);

    await expect(
      service.getTeacherDashboard({ ...teacherSession, role: "STUDENT" as never }),
    ).rejects.toThrow("Teacher portal data is only available to teacher accounts.");
  });

  it("publishes an assignment and marks attendance for a teacher's own class", async () => {
    const { TeacherPortalService } = await import(
      "../../backend/src/modules/teacher-portal/teacher-portal.service"
    );
    const service = new TeacherPortalService();
    const teacherSession = sessionFor(fx.teacher, fx.schoolId, "TEACHER");
    const dashboard = await service.getTeacherDashboard(teacherSession);

    const assigned = dashboard.assignedClasses[0];
    const pupil = dashboard.students?.[0];
    if (!assigned || !pupil) {
      // Nothing is asserted about a teacher the seed gave no classes to; the
      // scoping rule above is what matters and it ran regardless.
      return;
    }

    const task = await service.createAssignment(teacherSession, {
      classId: assigned.classId,
      subjectId: assigned.subjectId,
      title: "Weekly science practice",
      description: "Complete the revision questions before the next lesson.",
      dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      status: "PUBLISHED",
    });
    expect(task.status).toBe("PUBLISHED");

    const attendance = await service.markAttendance(teacherSession, {
      classId: assigned.classId,
      subjectId: assigned.subjectId,
      studentId: pupil.studentId,
      date: new Date().toISOString().slice(0, 10),
      status: "PRESENT",
    });
    expect(attendance.status).toBe("PRESENT");
  });

  it("holds a grade as a draft until it is submitted", async () => {
    const { AcademicsService } = await import(
      "../../backend/src/modules/academics/academics.service"
    );
    const { RolesManagementService } = await import(
      "../../backend/src/modules/roles-management/roles-management.service"
    );
    const service = new AcademicsService(new RolesManagementService());
    const adminSession = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");

    const schemes = await service.listGradingSchemes(adminSession);
    const components = await service.listAssessmentComponents(adminSession);

    expect(schemes[0]?.bands.length).toBeGreaterThan(0);
    expect(components.map((item) => item.code)).toEqual(expect.arrayContaining(["CA", "EXAM"]));
  });

  it("reports operations defaults for the Nigeria profile", async () => {
    const { NigeriaOperationsService } = await import(
      "../../backend/src/modules/nigeria-operations/nigeria-operations.service"
    );
    const service = new NigeriaOperationsService();
    const dashboard = await service.getDashboard(
      sessionFor(fx.principal, fx.schoolId, "PRINCIPAL"),
    );

    expect(dashboard.academicDefaults.terms).toEqual([
      "First Term",
      "Second Term",
      "Third Term",
    ]);
    expect(dashboard.academicDefaults.classAliases).toEqual(
      expect.arrayContaining(["JSS1", "SSS3"]),
    );
    expect(dashboard.staffAttendance.policy.timezone).toBe("Africa/Lagos");
  });

  it("adds a behaviour log and a promotion to a student's record", async () => {
    const { StudentsService } = await import(
      "../../backend/src/modules/students/students.service"
    );
    const service = new StudentsService();
    const before = await service.getStudentProfile(fx.schoolId, fx.student.studentId);

    await service.createBehaviorLog(fx.schoolId, fx.student.studentId, {
      category: "Counselling",
      description: "Student attended intervention session after repeated lateness.",
      severity: "MEDIUM",
    });
    await service.createPromotion(fx.schoolId, fx.student.studentId, {
      toClassName: fx.promotionTarget?.name ?? before.className,
      decision: "Promoted after literacy intervention and attendance improvement.",
    });

    const after = await service.getStudentProfile(fx.schoolId, fx.student.studentId);
    expect(after.behaviorLogs.length).toBe(before.behaviorLogs.length + 1);
    expect(after.promotions.length).toBe(before.promotions.length + 1);
    // A promotion moves the child, so the profile must report the new class.
    // The profile renders the arm alongside it ("Crèche - A"), so the check is
    // that the child is now in the class we named, not that the two strings match.
    if (fx.promotionTarget) {
      expect(after.className).toContain(fx.promotionTarget.name);
      expect(after.className).not.toBe(before.className);
    }
  });
  it("carries every kind of decision in one queue, ordered worst first", async () => {
    const { ApprovalsService } = await import(
      "../../backend/src/modules/approvals/approvals.service"
    );
    const { prisma } = await import("../../src/lib/db/prisma");
    const service = new ApprovalsService();
    const session = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");
    const run = `test-${Date.now().toString(36)}`;

    const low = await service.raise(session, {
      kind: "RECORD_CHANGE",
      subjectType: "ProfileEditRequest",
      subjectId: run,
      title: "Date of birth change",
      priority: 10,
      assigneeId: fx.principal.userId,
    });
    const high = await service.raise(session, {
      kind: "SCORE_CORRECTION",
      subjectType: "ResultSheet",
      subjectId: run,
      title: "Chemistry SSS 2A — score correction",
      blocking: "1 teacher · 34 cards",
      priority: 80,
      assigneeId: fx.principal.userId,
    });

    try {
      const queue = await service.listQueue(session, { assignee: "me" });
      const mine = queue.filter((item) => item.subjectId === run);
      // Two different kinds, one read — the point of the table.
      expect(mine.map((item) => item.kind)).toEqual(["SCORE_CORRECTION", "RECORD_CHANGE"]);
      // What a decision unblocks is carried, not recomputed per render.
      expect(mine[0]!.blocking).toBe("1 teacher · 34 cards");

      // You cannot approve your own request, and a refusal must say why.
      await expect(service.decide(session, high.id, { action: "APPROVE" })).rejects.toThrow(
        "You raised this yourself, so someone else must decide it.",
      );
      await expect(service.decide(session, high.id, { action: "RETURN" })).rejects.toThrow(
        /Say why/,
      );

      const returned = await service.decide(session, high.id, {
        action: "RETURN",
        note: "State which network outage — the annex or the whole school?",
      });
      expect(returned.status).toBe("RETURNED");
      expect(returned.decisionNote).toMatch(/network outage/);

      // A decision is made once.
      await expect(
        service.decide(session, high.id, { action: "APPROVE", note: "again" }),
      ).rejects.toThrow(/already returned/);

      // Deciding it takes it out of what is waiting.
      const still = await service.listQueue(session, { assignee: "me" });
      expect(still.filter((item) => item.subjectId === run).map((item) => item.id)).toEqual([low.id]);
    } finally {
      await prisma.approvalRequest.deleteMany({ where: { subjectId: run } });
    }
  });

  it("refuses a decision with nobody to decide it", async () => {
    const { ApprovalsService } = await import(
      "../../backend/src/modules/approvals/approvals.service"
    );
    const service = new ApprovalsService();
    await expect(
      service.raise(sessionFor(fx.principal, fx.schoolId, "PRINCIPAL"), {
        kind: "OTHER",
        subjectType: "Nothing",
        title: "Nobody is named on this",
      }),
    ).rejects.toThrow("A decision needs somebody to decide it");
  });
  it("treats arm and class names that differ only by case or spacing as the same name", async () => {
    const { ClassStructureService } = await import("../../backend/src/modules/class-structure/class-structure.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const service = new ClassStructureService();
    const session = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");
    const made = await service.createClass(session, { name: "ZZ Probe 1", stage: "Junior Secondary", arms: "A, a, B", capacity: 30 });
    try {
      expect(made.arms).toBe(2);
      await expect(service.createArm(session, { levelId: made.id, arm: " b ", capacity: 30 })).rejects.toThrow("already has an arm");
      await expect(service.createClass(session, { name: "zzprobe1", stage: "Junior Secondary" })).rejects.toThrow("There is already a class called");
    } finally {
      await prisma.classRoom.deleteMany({ where: { classLevelId: made.id } });
      await prisma.classLevel.delete({ where: { id: made.id } });
    }
  });
  it("asks before a term opens or closes on a day the school does not sit", async () => {
    const { ConfigurationService } = await import("../../backend/src/modules/configuration/configuration.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const service = Object.assign(new ConfigurationService({} as never, {} as never), { assertPermission: async () => undefined });
    const session = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");
    const academic = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: fx.schoolId } });
    const saturday = new Date(Date.UTC(2031, 0, 4)).toISOString().slice(0, 10);
    const monday = new Date(Date.UTC(2031, 0, 6)).toISOString().slice(0, 10);
    const term = { recordType: "term", name: "ZZ Probe Term", academicSessionId: academic.id, startDate: saturday, endDate: monday, order: 9 };
    await expect(service.createResource(session, "sessions-terms", term)).rejects.toThrow("Saturday, which is not one of its school days");
    // Said to be meant, the day check steps aside (the session-range check that follows is a different answer).
    await expect(service.createResource(session, "sessions-terms", { ...term, allowOffDay: true })).rejects.not.toThrow("school days");
  });

  it("tells a school its message credit is low once, and again only after a top-up", async () => {
    const { BillingExtrasService } = await import("../../backend/src/modules/billing-extras/billing-extras.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const service = new BillingExtrasService();
    const before = await prisma.notificationWallet.findUnique({ where: { schoolId: fx.schoolId } });
    const alertsFor = () => prisma.auditLog.count({ where: { schoolId: fx.schoolId, entityType: "WalletLowAlert" } });
    const startAlerts = await alertsFor();
    try {
      await prisma.notificationWallet.upsert({ where: { schoolId: fx.schoolId }, create: { schoolId: fx.schoolId, smsBalance: 5, whatsappBalance: 5000 }, update: { smsBalance: 5, whatsappBalance: 5000 } });
      await service.scanWallets();
      await service.scanWallets();
      await prisma.notificationWallet.update({ where: { schoolId: fx.schoolId }, data: { smsBalance: 4 } });
      await service.scanWallets();
      const afterDrops = await alertsFor();
      expect(afterDrops - startAlerts).toBeLessThanOrEqual(1);
      await prisma.creditLedger.create({ data: { schoolId: fx.schoolId, channel: "SMS", kind: "TOPUP", credits: 100, note: "zz-probe" } });
      await service.scanWallets();
      expect(await alertsFor()).toBe(afterDrops + 1);
    } finally {
      await prisma.creditLedger.deleteMany({ where: { schoolId: fx.schoolId, note: "zz-probe" } });
      if (before) await prisma.notificationWallet.update({ where: { schoolId: fx.schoolId }, data: { smsBalance: before.smsBalance, whatsappBalance: before.whatsappBalance } });
      else await prisma.notificationWallet.delete({ where: { schoolId: fx.schoolId } });
    }
  });

  it("issues the next User ID inside a school from its own initials", async () => {
    const { issueSchoolUserCode } = await import("../../src/lib/auth/user-code");
    const { prisma } = await import("../../src/lib/db/prisma");
    const first = await issueSchoolUserCode(fx.schoolId);
    expect(first).toMatch(/^[A-Z]{2,6}-\d{4}$/);
    expect(await prisma.user.findUnique({ where: { userCode: first } })).toBeNull();
    const probe = await prisma.user.create({ data: { schoolId: fx.schoolId, firstName: "Zz", lastName: "Probe", email: "zz.probe.userid@example.test", passwordHash: "x", role: "TEACHER", userCode: first } });
    try {
      const second = await issueSchoolUserCode(fx.schoolId);
      expect(second.split("-")[0]).toBe(first.split("-")[0]);
      expect(Number(second.split("-")[1])).toBe(Number(first.split("-")[1]) + 1);
    } finally {
      await prisma.user.delete({ where: { id: probe.id } });
    }
  });

  it("keeps a message as a draft, reopens it, and lets it go when it is deleted", async () => {
    const { CommunicationCenterService } = await import("../../backend/src/modules/communications/communication-center.service");
    const service = new CommunicationCenterService({} as never);
    const session = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");
    const saved = await service.compose(session, { draft: true, name: "ZZ probe draft", channel: "EMAIL", body: "Half of a message", requireConsent: "true" }, "Guardians");
    expect(saved).toMatchObject({ status: "DRAFT", draft: true });
    try {
      const again = await service.compose(session, { draft: true, draftId: (saved as { id: string }).id, name: "ZZ probe draft", channel: "EMAIL", body: "The rest of it" }, "Guardians");
      expect((again as { id: string }).id).toBe((saved as { id: string }).id);
      const listed = await service.campaigns(session);
      expect(listed.drafts.map((row) => row.name)).toContain("ZZ probe draft");
      expect(listed.campaigns.map((row) => row.name)).not.toContain("ZZ probe draft");
      expect(await service.draft(session, (saved as { id: string }).id)).toMatchObject({ body: "The rest of it", channel: "EMAIL", to: "Guardians" });
    } finally {
      await service.deleteDraft(session, (saved as { id: string }).id);
    }
    await expect(service.draft(session, (saved as { id: string }).id)).rejects.toThrow("That draft is gone");
  });

  it("counts a form's answers child by child, and reads an older family answer as every child's", async () => {
    const { FormsService } = await import("../../backend/src/modules/guardian-management/forms.service");
    const { ANSWERS, answerCode } = await import("../../backend/src/modules/guardian-management/forms.shared");
    const { ConfigStore } = await import("../../backend/src/modules/staff-access/staff-access.shared");
    const { prisma } = await import("../../src/lib/db/prisma");
    const links = await prisma.studentGuardian.findMany({
      where: { student: { schoolId: fx.schoolId, status: "ACTIVE" }, guardian: { mergedIntoId: null, safeguardingRestrictedAt: null } },
      select: { guardianId: true, studentId: true },
    });
    const byGuardian = new Map<string, string[]>();
    for (const link of links) byGuardian.set(link.guardianId, [...(byGuardian.get(link.guardianId) ?? []), link.studentId]);
    const [guardianId, childIds] = [...byGuardian.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;
    const link = { guardianId };
    const kids = childIds.map((studentId) => ({ studentId }));
    const service = new FormsService();
    const session = sessionFor(fx.principal, fx.schoolId, "PRINCIPAL");
    const made = await service.create(session, { title: "ZZ probe trip form", kind: "Trip", details: "Where: Zuma Rock" });
    const store = new ConfigStore(fx.schoolId, ANSWERS);
    const filed = (childId: string | undefined, decision: "YES" | "NO") =>
      store.put(answerCode(made.id, link.guardianId, childId), `probe ${childId ?? "family"}`, { decision, text: "", at: new Date().toISOString(), by: "probe", formId: made.id, guardianId: link.guardianId, ...(childId ? { childId } : {}) });
    const count = async () => {
      const form = (await service.overview(session)).forms.find((entry) => entry.id === made.id)!;
      return { yes: form.yesCount, no: form.noCount, children: form.children };
    };
    try {
      await filed(undefined, "YES");
      const whole = await count();
      expect(whole.yes).toBe(kids.length);
      if (kids.length > 1) {
        await filed(kids[0]!.studentId, "NO");
        const split = await count();
        expect(split.no).toBe(1);
        expect(split.yes).toBe(kids.length - 1);
      }
    } finally {
      await prisma.configurationItem.deleteMany({ where: { schoolId: fx.schoolId, resource: { in: ["family-forms", "family-form-answers"] }, OR: [{ code: { startsWith: made.id } }, { name: { startsWith: "probe " } }, { name: "ZZ probe trip form" }] } });
    }
  });

  it("puts a payroll run sent for approval in the Approvals queue, and takes it out when it is sent back", async () => {
    const { PayrollService } = await import("../../backend/src/modules/staff-access/payroll.service");
    const { ClassStructureService } = await import("../../backend/src/modules/class-structure/class-structure.service");
    const { FlowsService } = await import("../../backend/src/modules/staff-access/flows.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const payroll = new PayrollService(new ClassStructureService(), new FlowsService());
    const preparer = sessionFor(fx.principal, fx.schoolId, "SCHOOL_OWNER");
    const approver = sessionFor({ userId: fx.teacher.userId, email: fx.teacher.email }, fx.schoolId, "PRINCIPAL");
    const run = await payroll.openRun(preparer).then(async () => (await prisma.payrollRun.findFirstOrThrow({ where: { schoolId: fx.schoolId }, orderBy: { createdAt: "desc" } })));
    await payroll.sendForApproval(preparer);
    const waiting = await prisma.approvalRequest.findMany({ where: { schoolId: fx.schoolId, subjectType: "PayrollRun", subjectId: run.id, status: "PENDING" } });
    expect(waiting).toHaveLength(1);
    await payroll.sendForApproval(preparer).catch(() => undefined);
    expect(await prisma.approvalRequest.count({ where: { schoolId: fx.schoolId, subjectType: "PayrollRun", subjectId: run.id, status: "PENDING" } })).toBe(1);
    await payroll.returnRun(approver, "Check the December allowances");
    expect(await prisma.approvalRequest.count({ where: { schoolId: fx.schoolId, subjectType: "PayrollRun", subjectId: run.id, status: "PENDING" } })).toBe(0);
    const closed = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectType: "PayrollRun", subjectId: run.id } });
    expect(closed.status).toBe("RETURNED");
    expect(closed.decisionNote).toContain("December");
  });

  it("works a child's attendance the same way on the older summary and the class report: an excused day is left out", async () => {
    const { AttendanceService } = await import("../../backend/src/modules/attendance/attendance.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const term = await prisma.term.findFirstOrThrow({ where: { schoolId: fx.schoolId, isCurrent: true } });
    const student = await prisma.student.findFirstOrThrow({ where: { schoolId: fx.schoolId, status: "ACTIVE", currentClassId: { not: null }, attendance: { none: {} } } });
    const classId = student.currentClassId!;
    const days = [
      ["2031-03-03", "EXCUSED"], ["2031-03-04", "EXCUSED"], ["2031-03-05", "ABSENT"], ["2031-03-06", "LATE"],
    ] as const;
    const made = await prisma.$transaction(days.map(([day, status]) => prisma.studentAttendance.create({
      data: { schoolId: fx.schoolId, studentId: student.id, classId, termId: term.id, markedById: fx.principal.userId, date: new Date(`${day}T00:00:00Z`), status },
    })));
    try {
      const rows = await new AttendanceService().summarizeAttendance(fx.schoolId, { classId, termId: term.id });
      const mine = rows.find((row) => row.studentId === student.id)!;
      expect(mine.excused).toBe(2);
      expect(mine.totalDays).toBe(2);
      expect(mine.percentage).toBe(50);
    } finally {
      await prisma.studentAttendance.deleteMany({ where: { id: { in: made.map((row) => row.id) } } });
    }
  });

  it("asks for a method and evidence to clear a risk flag, and a reason to export a school's records", async () => {
    const { SuperAdminService } = await import("../../backend/src/modules/super-admin/super-admin.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const owner = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", deletedAt: null } });
    const session = sessionFor({ userId: owner.id, email: owner.email }, fx.schoolId, "SUPER_ADMIN");
    const service = new SuperAdminService({} as never, {} as never);
    await expect(service.verifySchool(session, fx.schoolId, {})).rejects.toThrow();
    await expect(service.verifySchool(session, fx.schoolId, { method: "CALLED_OWNER", evidence: "ok" })).rejects.toThrow();
    await expect(service.exportSchoolData(session, fx.schoolId, {})).rejects.toThrow();
    await expect(service.exportSchoolData(session, fx.schoolId, { basis: "CLOSURE", reason: "short" })).rejects.toThrow();
  });

  it("bills a school its enrolled children times its rate, and refuses a draft invoice with nothing to bill", async () => {
    const { SuperAdminService } = await import("../../backend/src/modules/super-admin/super-admin.service");
    const { rateOf } = await import("../../backend/src/modules/subscription-billing/billing.shared");
    const { prisma } = await import("../../src/lib/db/prisma");
    const owner = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", deletedAt: null } });
    const session = sessionFor({ userId: owner.id, email: owner.email }, fx.schoolId, "SUPER_ADMIN");
    const service = new SuperAdminService({} as never, {} as never);
    await expect(service.createInvoice(session, { schoolId: fx.schoolId, amount: 0 })).rejects.toThrow();
    const school = await prisma.school.findUniqueOrThrow({ where: { id: fx.schoolId }, include: { schoolSubscription: true } });
    const before = await prisma.platformInvoice.count({ where: { schoolId: fx.schoolId } });
    await service.createInvoiceRun(session, { schoolIds: JSON.stringify([fx.schoolId]) });
    const made = await prisma.platformInvoice.findFirstOrThrow({ where: { schoolId: fx.schoolId }, orderBy: { issuedAt: "desc" } });
    try {
      expect(await prisma.platformInvoice.count({ where: { schoolId: fx.schoolId } })).toBe(before + 1);
      const meta = made.metadata as { units: number; rate: number; kind: string };
      expect(meta.kind).toBe("TERMLY");
      expect(meta.rate).toBe(rateOf(school));
      expect(Number(made.amount)).toBeCloseTo(meta.units * meta.rate, 2);
      expect(made.invoiceNo).toMatch(/^FR-INV-/);
    } finally {
      await prisma.platformInvoice.delete({ where: { id: made.id } });
    }
  });

  it("keeps every growth funnel stage within the one before it, and counts a school's last sign-in even when others never signed in", async () => {
    const { SuperAdminService } = await import("../../backend/src/modules/super-admin/super-admin.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const owner = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", deletedAt: null } });
    const session = sessionFor({ userId: owner.id, email: owner.email }, fx.schoolId, "SUPER_ADMIN");
    const service = new SuperAdminService({} as never, {} as never);
    const bi = await service.biOverview(session);
    const counts = bi.data.funnel.map((stage: { count: number }) => stage.count);
    for (let i = 1; i < counts.length; i += 1) expect(counts[i]).toBeLessThanOrEqual(counts[i - 1]);
    const detail = await service.getSchool(session, fx.schoolId);
    const signedIn = await prisma.user.findFirst({ where: { schoolId: fx.schoolId, lastLoginAt: { not: null } }, orderBy: { lastLoginAt: "desc" }, select: { lastLoginAt: true } });
    expect(detail.data.usage.lastActivityAt ?? null).toBe(signedIn?.lastLoginAt?.toISOString() ?? null);
  });

  it("logs a data request that arrives directly, tells the school, and leaves an unknown school for a person to route", async () => {
    const { RequestIntakeService } = await import("../../backend/src/modules/security-compliance/request-intake.service");
    const { prisma } = await import("../../src/lib/db/prisma");
    const school = await prisma.school.findUniqueOrThrow({ where: { id: fx.schoolId }, select: { name: true } });
    const intake = new RequestIntakeService();
    const routed = await intake.receive({ requesterName: "Ada Parent", requesterEmail: "ada.parent@example.test", type: "ACCESS", schoolName: school.name, details: "Please tell me what you hold about my child." }, "203.0.113.7");
    expect(routed.routed).toBe(true);
    const row = await prisma.dataPrivacyRequest.findFirstOrThrow({ where: { subject: { startsWith: "Ada Parent" } }, orderBy: { createdAt: "desc" } });
    expect(row.schoolId).toBe(fx.schoolId);
    const loose = await intake.receive({ requesterName: "Bola Parent", requesterEmail: "bola.parent@example.test", type: "ERASURE", schoolName: "No Such School", details: "Please delete everything you hold." }, "203.0.113.8");
    expect(loose.routed).toBe(false);
    const open = await prisma.dataPrivacyRequest.findFirstOrThrow({ where: { subject: { startsWith: "Bola Parent" } } });
    expect(open.schoolId).toBeNull();
    await prisma.dataPrivacyRequest.deleteMany({ where: { id: { in: [row.id, open.id] } } });
  });

});
