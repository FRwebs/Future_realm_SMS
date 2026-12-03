import { Module } from "@nestjs/common";

import { ReportCardsModule } from "../report-cards/report-cards.module";
import { ReportsController } from "./reports.controller";

@Module({
  imports: [ReportCardsModule],
  controllers: [ReportsController]
})
export class ReportsModule {}
