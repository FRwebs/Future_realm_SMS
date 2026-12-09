import { Module } from "@nestjs/common";

import { RequestIntakeController } from "./request-intake.controller";
import { RequestIntakeService } from "./request-intake.service";
import { ComplianceController } from "./compliance.controller";
import { ComplianceService } from "./compliance.service";

@Module({ controllers: [ComplianceController, RequestIntakeController], providers: [ComplianceService, RequestIntakeService] })
export class ComplianceModule {}
