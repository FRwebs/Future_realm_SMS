import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus
} from "@nestjs/common";
import type { Response } from "express";
import { ZodError } from "zod";

/** "kinPhone" as a person reads it: "Kin phone". */
const labelOf = (field: string) => field.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (first) => first.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (_, letter: string) => ` ${letter.toLowerCase()}`).replace(/ id$/i, "");

/** The validator's own stock sentences, which are written for programmers; ours are written for the person and pass through. */
const STOCK = /^(Invalid |Too small|Too big|Required$|Expected |Unrecognized )/;

function inWords(message: string, field: string): string {
  const name = field ? labelOf(field) : "That entry";
  if (!STOCK.test(message)) return message;
  if (/received (undefined|null)|^Required$/.test(message)) return `${name} is needed.`;
  const least = /^Too small: expected number to be >=?\s*(-?[\d.]+)/.exec(message);
  if (least) return `${name} cannot be below ${least[1]}.`;
  const most = /^Too big: expected number to be <=?\s*(-?[\d.]+)/.exec(message);
  if (most) return `${name} cannot be above ${most[1]}.`;
  if (/^Too small/.test(message)) return `${name} is too short.`;
  if (/^Too big/.test(message)) return `${name} is too long.`;
  if (/email/i.test(message)) return `${name} is not a complete email address.`;
  return `${name} is not right.`;
}

/** What a refused input says, in words — never the validator's own report or the names of the program's fields. */
export function sayWhatIsWrong(error: ZodError): string {
  const lines = error.issues.slice(0, 3).map((issue) => inWords(issue.message, issue.path.length ? String(issue.path[issue.path.length - 1]) : ""));
  return lines.join(" ") + (error.issues.length > 3 ? ` (and ${error.issues.length - 3} more)` : "");
}

/** A database library's report names tables, calls and internal ids. It is logged for whoever runs the school's server, not shown. */
const plainError = (exception: unknown): string => {
  if (!(exception instanceof Error)) return "Unexpected error";
  if (/prisma|invocation|Foreign key|Unique constraint|relation "|column "/i.test(`${exception.name} ${exception.message}`)) {
    console.error(exception);
    return "That could not be saved: something about it was not accepted. Check the entries and try again.";
  }
  return exception.message;
};

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      const message =
        typeof exceptionResponse === "string"
          ? exceptionResponse
          : (exceptionResponse as { message?: string | string[] }).message ?? exception.message;

      response.status(status).json({
        ok: false,
        error: Array.isArray(message) ? message.join(", ") : message
      });
      return;
    }

    response.status(HttpStatus.BAD_REQUEST).json({
      ok: false,
      error: exception instanceof ZodError ? sayWhatIsWrong(exception) : plainError(exception)
    });
  }
}
