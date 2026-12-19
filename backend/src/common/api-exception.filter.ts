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
  const shortBy = /^Too small: expected (?:string|array) to have >=?\s*(\d+)/.exec(message);
  if (shortBy) return Number(shortBy[1]) <= 1 ? `${name} is needed.` : `${name} is too short — at least ${shortBy[1]} characters.`;
  const longBy = /^Too big: expected (?:string|array) to have <=?\s*(\d+)/.exec(message);
  if (longBy) return `${name} is too long — at most ${longBy[1]} characters.`;
  if (/^Too small/.test(message)) return `${name} is too short.`;
  if (/^Too big/.test(message)) return `${name} is too long.`;
  if (/email/i.test(message)) return `${name} is not a complete email address.`;
  return `${name} is not right.`;
}

type Issue = { message: string; path: PropertyKey[] };

/** What a refused input says, in words — never the validator's own report or the names of the program's fields. */
export function sayWhatIsWrong(error: { issues: Issue[] }): string {
  const lines = error.issues.slice(0, 3).map((issue) => inWords(issue.message, issue.path.length ? String(issue.path[issue.path.length - 1]) : ""));
  return lines.join(" ") + (error.issues.length > 3 ? ` (and ${error.issues.length - 3} more)` : "");
}

/**
 * The validator's report arrives as a JSON list of issues whenever an error carrying one is turned into a message
 * somewhere on the way (a library copy that is not the one we test for, an error rethrown as text). Whatever the route,
 * a person is told in words what to correct and never shown the list.
 */
function issuesIn(value: unknown): Issue[] | null {
  const list = (candidate: unknown): Issue[] | null =>
    Array.isArray(candidate) && candidate.length > 0 && candidate.every((item) => item && typeof item === "object" && typeof (item as Issue).message === "string" && Array.isArray((item as Issue).path))
      ? (candidate as Issue[])
      : null;
  if (value && typeof value === "object") return list((value as { issues?: unknown }).issues);
  if (typeof value === "string" && /^\s*\[/.test(value)) {
    try {
      return list(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return null;
}

/** Any message that is, or carries, a validator report is rewritten; anything else passes through. */
export function plainMessage(message: string): string {
  const found = issuesIn(message);
  return found ? sayWhatIsWrong({ issues: found }) : message;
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
        error: plainMessage(Array.isArray(message) ? message.join(", ") : message)
      });
      return;
    }

    response.status(HttpStatus.BAD_REQUEST).json({
      ok: false,
      error: exception instanceof ZodError ? sayWhatIsWrong(exception) : issuesIn(exception) ? sayWhatIsWrong({ issues: issuesIn(exception)! }) : plainMessage(plainError(exception))
    });
  }
}
