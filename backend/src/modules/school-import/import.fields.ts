/**
 * What a school may bring with it: each kind of record, the columns it takes, and the other names old systems give them.
 */

export type Kind = "students" | "guardians" | "staff" | "attendance" | "fees" | "results";
export type Field = { key: string; label: string; required?: boolean; hint: string; also: string[] };

export const KIND_LABEL: Record<Kind, string> = { students: "Students", guardians: "Parents and guardians", staff: "Staff", attendance: "Past attendance", fees: "Fee balances brought forward", results: "Past results" };

export const FIELDS: Record<Kind, Field[]> = {
  students: [
    { key: "firstName", label: "First name", required: true, hint: "The child's given name.", also: ["firstname", "givenname", "forename"] },
    { key: "middleName", label: "Middle name", hint: "Leave blank if none.", also: ["middlename", "othername", "othernames"] },
    { key: "lastName", label: "Surname", required: true, hint: "The child's family name.", also: ["surname", "lastname", "familyname"] },
    { key: "gender", label: "Gender", required: true, hint: "Male or Female (M or F).", also: ["gender", "sex"] },
    { key: "dob", label: "Date of birth", required: true, hint: "Day/month/year, e.g. 04/05/2015, or 2015-05-04.", also: ["dateofbirth", "dob", "birthdate", "birthday"] },
    { key: "arm", label: "Class arm", required: true, hint: "As the school names it, e.g. Primary 1 A.", also: ["classarm", "arm", "class", "currentclass", "classname"] },
    { key: "adm", label: "Admission number", hint: "Blank means the school issues one.", also: ["admissionnumber", "admissionno", "admno", "regno", "registrationnumber", "studentid"] },
    { key: "admitted", label: "Date admitted", hint: "Blank means the day of the import.", also: ["dateadmitted", "admissiondate", "datejoined", "enrolmentdate"] },
    { key: "previousSchool", label: "Previous school", hint: "", also: ["previousschool", "formerschool"] },
    { key: "nationality", label: "Nationality", hint: "Blank means Nigerian.", also: ["nationality"] },
    { key: "stateOfOrigin", label: "State of origin", hint: "", also: ["stateoforigin", "state"] },
    { key: "address", label: "Home address", hint: "", also: ["homeaddress", "address", "residentialaddress"] },
    { key: "guardianFirstName", label: "Guardian first name", required: true, hint: "The parent or guardian the school contacts first.", also: ["guardianfirstname", "parentfirstname"] },
    { key: "guardianLastName", label: "Guardian surname", required: true, hint: "", also: ["guardiansurname", "guardianlastname", "parentsurname", "parentlastname"] },
    { key: "guardianPhone", label: "Guardian phone", required: true, hint: "A mobile number, e.g. 08031234567. One number is one guardian.", also: ["guardianphone", "parentphone", "guardianmobile", "parentmobile", "phone", "phonenumber"] },
    { key: "guardianEmail", label: "Guardian email", hint: "", also: ["guardianemail", "parentemail", "email"] },
    { key: "relation", label: "Relationship", hint: "Mother, Father, Guardian…", also: ["relationship", "relation"] },
  ],
  guardians: [
    { key: "firstName", label: "First name", required: true, hint: "", also: ["firstname", "givenname"] },
    { key: "lastName", label: "Surname", required: true, hint: "", also: ["surname", "lastname", "familyname"] },
    { key: "phone", label: "Phone", required: true, hint: "A mobile number. One number is one guardian.", also: ["phone", "phonenumber", "mobile", "guardianphone"] },
    { key: "children", label: "Children's admission numbers", required: true, hint: "Separate several with a semicolon.", also: ["childrensadmissionnumbers", "children", "admissionnumbers", "admissionnumber", "wards"] },
    { key: "relation", label: "Relationship", hint: "Mother, Father, Guardian…", also: ["relationship", "relation"] },
    { key: "email", label: "Email", hint: "", also: ["email", "emailaddress"] },
    { key: "occupation", label: "Occupation", hint: "", also: ["occupation", "job"] },
    { key: "address", label: "Address", hint: "", also: ["address", "homeaddress"] },
  ],
  staff: [
    { key: "firstName", label: "First name", required: true, hint: "", also: ["firstname", "givenname"] },
    { key: "lastName", label: "Surname", required: true, hint: "", also: ["surname", "lastname", "familyname"] },
    { key: "email", label: "Work email", required: true, hint: "Each person needs their own; it is how they sign in.", also: ["workemail", "email", "emailaddress"] },
    { key: "phone", label: "Phone", required: true, hint: "A mobile number.", also: ["phone", "phonenumber", "mobile"] },
    { key: "role", label: "Role", required: true, hint: "One of the roles listed on the second sheet.", also: ["role", "designation", "position", "jobtitle"] },
    { key: "staffNo", label: "Staff number", hint: "Blank means the school issues one.", also: ["staffnumber", "staffno", "employeenumber", "employeeno", "staffid"] },
    { key: "department", label: "Department", hint: "As the school names it.", also: ["department", "dept"] },
    { key: "gender", label: "Gender", hint: "Male or Female.", also: ["gender", "sex"] },
    { key: "employment", label: "Employment type", hint: "Full time, Part time, Contract…", also: ["employmenttype", "employment", "contracttype"] },
    { key: "qualification", label: "Qualification", hint: "", also: ["qualification", "highestqualification"] },
    { key: "startDate", label: "Date employed", hint: "Blank means the day of the import.", also: ["dateemployed", "startdate", "employmentdate", "datejoined"] },
  ],
  attendance: [
    { key: "adm", label: "Admission number", required: true, hint: "The child must already be on the school's register.", also: ["admissionnumber", "admissionno", "admno", "regno", "registrationnumber", "studentid"] },
    { key: "date", label: "Date", required: true, hint: "Day/month/year, e.g. 04/05/2026. It must fall inside a term the school has set up.", also: ["date", "day", "attendancedate"] },
    { key: "status", label: "Status", required: true, hint: "Present, Absent, Late or Excused (P, A, L, E).", also: ["status", "attendance", "mark"] },
    { key: "reason", label: "Reason", hint: "Why the child was absent or late. Blank if not known.", also: ["reason", "remark", "remarks", "note"] },
  ],
  fees: [
    { key: "adm", label: "Admission number", required: true, hint: "The child must already be on the school's register.", also: ["admissionnumber", "admissionno", "admno", "regno", "registrationnumber", "studentid"] },
    { key: "amount", label: "Amount owed", required: true, hint: "In naira, what the family still owes. Commas and the ₦ sign are fine.", also: ["amountowed", "amount", "balance", "outstanding", "outstandingbalance", "owing"] },
    { key: "description", label: "What it is for", hint: "Blank means Balance brought forward.", also: ["whatitisfor", "description", "narration", "details", "item"] },
    { key: "due", label: "Due date", hint: "Blank means the day of the import. A date already past makes the invoice overdue.", also: ["duedate", "due", "dueon"] },
  ],
  results: [
    { key: "adm", label: "Admission number", required: true, hint: "The child must already be on the school's register.", also: ["admissionnumber", "admissionno", "admno", "regno", "registrationnumber", "studentid"] },
    { key: "session", label: "Session", hint: "e.g. 2024/2025. Needed only where the term name alone matches more than one session.", also: ["session", "academicsession", "year", "academicyear"] },
    { key: "term", label: "Term", required: true, hint: "First Term, Second Term or Third Term. The term must already be set up at the school.", also: ["term"] },
    { key: "class", label: "Class", hint: "The class the child was in then, as the school names it. Blank means the class they are in now.", also: ["class", "classname", "classarm", "arm"] },
    { key: "subject", label: "Subject", required: true, hint: "As the school names it, or its code.", also: ["subject", "subjectname", "course"] },
    { key: "total", label: "Total score", required: true, hint: "Out of 100, for the whole term.", also: ["totalscore", "total", "score", "mark", "marks"] },
    { key: "grade", label: "Grade", hint: "Blank means the grade is worked out from the school's grading scale.", also: ["grade", "letter"] },
    { key: "remark", label: "Remark", hint: "Blank is fine.", also: ["remark", "remarks", "comment", "teachercomment"] },
  ],
};

/** An amount as a school writes it: commas, the naira sign, a trailing .00. Returns null where it is not a positive sum. */
export function readAmount(raw: string): number | null {
  const text = raw.trim().replace(/[₦,\s]/g, "").replace(/^NGN/i, "").replace(/^N(?=\d)/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  return value > 0 && value < 1_000_000_000 ? value : null;
}

/** A total out of 100 as a school writes it: a trailing %, up to two decimals. Returns null where it is not a score. */
export function readMark(raw: string): number | null {
  const text = raw.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  return value >= 0 && value <= 100 ? value : null;
}

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A first guess at which column holds what: the person confirms or changes it. Each column is used once. */
export function guessMapping(kind: Kind, headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const free = new Set(headers.filter(Boolean));
  for (const field of FIELDS[kind]) {
    const wanted = [squash(field.label), ...field.also];
    for (const name of wanted) {
      const found = [...free].find((header) => squash(header) === name);
      if (found) { mapping[field.key] = found; free.delete(found); break; }
    }
  }
  return mapping;
}

/** A date as a school writes it: day before month, as in Nigeria. Returns null where the day does not exist. */
export function readDate(raw: string): Date | null {
  const text = raw.trim();
  let year: number, month: number, dayOfMonth: number;
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(text);
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  const words = /^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-](\d{4})$/.exec(text);
  if (iso) [year, month, dayOfMonth] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) [year, month, dayOfMonth] = [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])];
  else if (words) [year, month, dayOfMonth] = [Number(words[3]), ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(words[2]!.slice(0, 3).toLowerCase()) + 1, Number(words[1])];
  // Excel keeps a date as the number of days since the end of 1899.
  else if (/^\d{5}(\.\d+)?$/.test(text)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(text)) * 86_400_000);
  else return null;
  const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === dayOfMonth ? date : null;
}

/** Excel reads a phone number as a number and drops its leading zero. */
export function readPhone(raw: string): string {
  const text = raw.trim();
  return /^[789][01]\d{8}$/.test(text) ? `0${text}` : text;
}

export const phoneKey = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "").slice(-10);
export const nameKey = (...parts: Array<string | null | undefined>) => parts.map((part) => (part ?? "").trim().toLowerCase().replace(/\s+/g, " ")).join("|");
