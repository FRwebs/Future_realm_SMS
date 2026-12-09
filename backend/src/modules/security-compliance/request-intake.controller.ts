import { Body, Controller, Post, Req } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request } from "express";

import { ok } from "../student-records/records.shared";
import { RequestIntakeService } from "./request-intake.service";

/** Open to anyone: a person asking Future Realm directly about their own data. */
@ApiTags("public-data-requests")
@Controller("v1/public/data-requests")
export class RequestIntakeController {
  constructor(private readonly intake: RequestIntakeService) {}

  @Post()
  receive(@Body() body: unknown, @Req() request: Request) {
    return ok(this.intake.receive(body, request.ip));
  }
}
