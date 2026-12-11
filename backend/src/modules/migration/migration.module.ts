import { Module } from "@nestjs/common";

import { MigrationController } from "./migration.controller";
import { MigrationRecordsService } from "./migration-records.service";
import { MigrationService } from "./migration.service";

@Module({
  controllers: [MigrationController],
  providers: [MigrationService, MigrationRecordsService]
})
export class MigrationModule {}
