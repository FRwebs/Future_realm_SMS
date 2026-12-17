import { Module } from "@nestjs/common";

import { PermissionsGuard } from "../../auth/permissions.guard";
import { CommunicationsModule } from "../communications/communications.module";
import { AcademicsModule } from "../academics/academics.module";
import { AttendanceManagementModule } from "../attendance-management/attendance-management.module";
import { FeeManagementModule } from "../fee-management/fee-management.module";
import { OnboardingModule } from "../onboarding/onboarding.module";
import { RolesManagementModule } from "../roles-management/roles-management.module";
import { ScoreResultsModule } from "../score-results/score-results.module";
import { StaffAccessModule } from "../staff-access/staff-access.module";
import { StudentRecordsModule } from "../student-records/student-records.module";
import { ReportCardsModule } from "../report-cards/report-cards.module";
import { ApprovalsController } from "./approvals.controller";
import { HubController } from "./hub.controller";
import { ApprovalsService } from "./approvals.service";
import { HubService } from "./hub.service";

@Module({
  imports: [CommunicationsModule, RolesManagementModule, OnboardingModule, ScoreResultsModule, AttendanceManagementModule, FeeManagementModule, StudentRecordsModule, StaffAccessModule, AcademicsModule, ReportCardsModule],
  controllers: [ApprovalsController, HubController],
  providers: [ApprovalsService, HubService, PermissionsGuard],
  exports: [ApprovalsService]
})
export class ApprovalsModule {}
