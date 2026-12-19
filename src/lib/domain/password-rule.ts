/**
 * What makes a password acceptable.
 *
 * The rule used to be "at least 8 characters" and nothing else, which accepts `password`, `12345678` and a
 * person's own surname — the accounts this protects hold children's records and a school's fees (BA-087).
 *
 * There is no breached-password service in the platform, and asking one would send a fragment of every
 * password a person types to somebody else's server, so the checks here are all local: a length the platform
 * sets, the passwords that are guessed first, anything that is one character or one run of the keyboard, and
 * anything that is simply the person's own name, email or school. That is a real rule rather than a number,
 * and it needs no network, no key and no third party.
 *
 * Deliberately not here: a demand for a capital, a digit and a symbol. It pushes people to `Password1!` and
 * to writing it down, and length plus these checks does more. Raise `minLength` to ask for more.
 */

export type PasswordContext = {
  /** The person's own email address, if it is known at the point the password is set. */
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  /** The school or organisation name, which is the other thing people reach for. */
  organisation?: string | null;
};

/** The platform's floor. It is a policy value so it can be raised without a deployment; 8 is what it has always been. */
export const DEFAULT_PASSWORD_MIN_LENGTH = 8;

/**
 * The passwords guessed first. A short list on purpose: it is the head of every leaked-password tally, and a
 * long list would still be a guess at the tail while making every sign-up slower to check.
 */
const GUESSED_FIRST = new Set([
  "password", "passw0rd", "p@ssword", "p@ssw0rd", "password1", "password123", "passwords",
  "12345678", "123456789", "1234567890", "123123123", "11111111", "00000000",
  "qwertyui", "qwerty123", "qwertyuiop", "asdfghjkl", "zxcvbnm123", "1qaz2wsx", "qazwsxedc",
  "iloveyou", "sunshine", "princess", "football", "baseball", "superman", "trustno1",
  "welcome1", "welcome123", "letmein1", "letmein123", "admin123", "administrator", "changeme",
  "school123", "teacher1", "student1", "nigeria1", "nigeria123", "futurerealm", "futurerealm1",
]);

const RUNS = "abcdefghijklmnopqrstuvwxyz0123456789";
const KEYBOARD = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "1234567890"];

/** A straight run of the alphabet, the digits or one row of the keyboard, forwards or backwards. */
function isRun(value: string): boolean {
  const lower = value.toLowerCase();
  const reversed = [...lower].reverse().join("");
  return [RUNS, ...KEYBOARD].some((line) => line.includes(lower) || line.includes(reversed));
}

/** Letters and digits only, lower-cased — so `Ade.Bello.2020` and `adebello2020` are recognised as the same idea. */
const bare = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Why this password cannot be used, or null if it can. One reason at a time: a list of everything wrong with a
 * password is a list of what to avoid guessing, and it is harder to act on than a single sentence.
 */
export function whyPasswordIsRefused(
  password: string,
  context: PasswordContext = {},
  minLength: number = DEFAULT_PASSWORD_MIN_LENGTH,
): string | null {
  if (!password) return "Choose a password.";
  if (password.length < minLength) return `Use at least ${minLength} characters.`;
  if (password.trim().length < minLength) return `Use at least ${minLength} characters that are not spaces.`;

  const lower = password.toLowerCase();
  if (GUESSED_FIRST.has(lower)) return "That is one of the first passwords anybody guesses. Choose another.";
  if (new Set(lower).size === 1) return "That is the same character over and over. Choose another.";
  if (isRun(password)) return "That is a straight run of the keyboard. Choose another.";

  const plain = bare(password);
  const own: Array<[string, string]> = [
    [context.email?.split("@")[0] ?? "", "your email address"],
    [context.firstName ?? "", "your name"],
    [context.lastName ?? "", "your name"],
    [context.organisation ?? "", "your school's name"],
  ];
  for (const [value, what] of own) {
    // Each word on its own as well as the whole: "Greenfield College" bare is `greenfieldcollege`, which
    // `greenfield99` does not contain, though it is plainly the school's name.
    const parts = [bare(value), ...value.split(/[^A-Za-z0-9]+/).map(bare)];
    // Three characters is too little to mean anything — a surname like "Eze" would refuse half the alphabet.
    if (parts.some((part) => part.length >= 4 && plain.includes(part))) return `That is built from ${what}, which is the first thing anybody tries. Choose another.`;
  }
  return null;
}

export const passwordIsAcceptable = (password: string, context?: PasswordContext, minLength?: number): boolean =>
  whyPasswordIsRefused(password, context, minLength) === null;
