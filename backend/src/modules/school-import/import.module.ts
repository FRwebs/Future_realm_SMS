import { Module } from "@nestjs/common";

import { PermissionsGuard } from "../../auth/permissions.guard";
import { RolesManagementModule } from "../roles-management/roles-management.module";
import { HistoryImportController, PeopleImportController, StaffImportController } from "./import.controller";
import { SchoolImportService } from "./import.service";

@Module({
  imports: [RolesManagementModule],
  controllers: [PeopleImportController, StaffImportController, HistoryImportController],
  providers: [SchoolImportService, PermissionsGuard]
})
export class SchoolImportModule {}
