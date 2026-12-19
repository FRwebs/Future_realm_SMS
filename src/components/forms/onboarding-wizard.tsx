"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  GraduationCap,
  Mail,
  School as SchoolIcon
} from "lucide-react";

import { SearchCombo } from "@/components/forms/search-combo";
import { InlineNotice, useNotice } from "@/components/ui/inline-notice";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { apiJson, getUrl } from "@/lib/api/client";
import { countriesContract, schoolSearchContract, slugCheckContract } from "@/lib/api/contracts";
import { getDefaultPathForRole, normalizeRole } from "@/lib/auth/roles";
import { PHONE_PLACEHOLDER, geoFor } from "@/lib/onboarding/geo";
import { createSignupStepSchema, fieldsOfStep, type SignupStepContext, type SignupValues } from "@/lib/validation/signup";
import { focusOnMount } from "@/lib/ui/focus";
import { ADDRESS_RULE } from "@/lib/domain/reserved-addresses";

type SignupRole = "admin" | "teacher";
type View = "fork" | "wiz" | "done" | "verify";
type SlugTone = "idle" | "good" | "warn" | "bad";

interface SlugState {
  tone: SlugTone;
  badge: string;
  note: string;
}

const IDLE_SLUG: SlugState = { tone: "idle", badge: "Type to check", note: ADDRESS_RULE };

const ADMIN_STEPS = [
  { label: "About you", sub: "Your name, role and email" },
  { label: "About your school", sub: "Details and your web address" },
  { label: "Create password", sub: "Minimum 8 characters" },
  { label: "Free trial", sub: "30 days, every feature" }
];

const TEACHER_STEPS = [
  { label: "About you", sub: "Your name, email and country" },
  { label: "What you teach", sub: "School, subjects and level" },
  { label: "Create password", sub: "Minimum 8 characters" }
];

// Every level name a school anywhere might use. The free-text field beside the chips
// takes whatever this list misses — we never make a school pretend to be Nigerian.
const LEVEL_OPTIONS = [
  "Crèche / Daycare",
  "Nursery / Pre-school",
  "Kindergarten",
  "Primary / Elementary",
  "Middle School",
  "Junior Secondary",
  "Senior Secondary",
  "High School",
  "Sixth Form / A-Level",
  "Vocational / Technical",
  "Special Needs Unit"
] as const;

// Maps the rich level list down to this system's real `SchoolCategory` enum (NURSERY,
// PRIMARY, SECONDARY, COLLEGE, MIXED) — the only categories that actually exist server-side.
const LEVEL_TO_CATEGORY: Record<string, "NURSERY" | "PRIMARY" | "SECONDARY" | "COLLEGE"> = {
  "Crèche / Daycare": "NURSERY",
  "Nursery / Pre-school": "NURSERY",
  Kindergarten: "NURSERY",
  "Primary / Elementary": "PRIMARY",
  "Middle School": "SECONDARY",
  "Junior Secondary": "SECONDARY",
  "Senior Secondary": "SECONDARY",
  "High School": "SECONDARY",
  "Sixth Form / A-Level": "COLLEGE",
  "Vocational / Technical": "COLLEGE",
  "Special Needs Unit": "SECONDARY"
};

const SUBJECT_OPTIONS = [
  "Mathematics",
  "Further Mathematics",
  "Physics",
  "Chemistry",
  "Biology",
  "English Language",
  "Basic Science",
  "Economics",
  "Civic Education",
  "History",
  "Geography",
  "Computer Science",
  "French",
  "Arabic",
  "Visual Arts",
  "Physical Education"
];

// The admin account is always created with role SCHOOL_OWNER regardless of which of these
// is picked (see registerSchoolSchema.position in the backend) — whoever stands up the
// school keeps full control no matter their formal title. The label is only recorded as
// their profile's job title, so there's no role mapping to keep in sync here.
const ADMIN_POSITIONS = ["Proprietor / School Owner", "Director", "Principal", "Head of School", "Administrator", "Bursar", "Registrar"];

const TEACHER_POSITIONS = ["Subject Teacher", "Form Teacher / Class Teacher", "Head of Department", "Year Head", "Teaching Assistant", "Private Tutor"];

// Mirrors TEACHER_POSITION_TO_ROLE in backend/src/modules/onboarding/onboarding.service.ts —
// used only to land the person on the right dashboard immediately after verifying; the
// backend does the authoritative mapping when the account is actually created.
const TEACHER_POSITION_TO_ROLE: Record<string, string> = {
  "Subject Teacher": "SUBJECT_TEACHER",
  "Form Teacher / Class Teacher": "CLASS_TEACHER",
  "Head of Department": "HEAD_OF_DEPARTMENT",
  "Year Head": "HEAD_OF_DEPARTMENT",
  "Teaching Assistant": "TEACHING_ASSISTANT",
  "Private Tutor": "SUBJECT_TEACHER"
};

const SCHOOL_TYPE_OPTIONS = ["Private", "Mission / Faith-based", "NGO", "Public / Government", "International", "Charter / Academy", "Community"];

const CURRICULUM_OPTIONS = [
  "National curriculum",
  "British / IGCSE",
  "Cambridge",
  "American / AP",
  "IB",
  "CBSE",
  "Montessori",
  "Islamic / Madrasa",
  "Bilingual — two curricula",
  "Own framework"
];

const AUTO_SETUP_ADMIN = [
  "School record created and your web address goes live",
  "Curriculum and grading template loaded for your country, and a class ladder built from the levels you chose",
  "Default staff role templates ready to assign",
  "Admin account created — permanent 6-digit User ID issued",
  "Sample demo class loaded: 30 students, a marked term, full scores, 30 report cards — remove it any time",
  "Trial record created and notification credits issued",
  "Audit logging switched on and a background risk check run"
];

function resolveLandingPath(role: string) {
  const normalizedRole = normalizeRole(role);
  return normalizedRole ? getDefaultPathForRole(normalizedRole) : "/dashboard";
}

function slugify(value: string) {
  /* Not stripped: a character that cannot be used is left in view so the address check can say so, instead of silently becoming a different address. */
  return value.toLowerCase().replace(/\s+/g, "-");
}

function fieldWrap(children: React.ReactNode) {
  return <div className="relative">{children}</div>;
}

function inputClass(extra = "") {
  return `w-full rounded-[10px] border-[1.5px] border-[#dee8e2] px-[11.5px] py-[10px] text-[12px] text-[#0d2315] outline-hidden transition placeholder:text-[#b4c4bb] focus:border-[#12796a] ${extra}`;
}

/** A field's label, with what is wrong with the field said on the same line when something is. */
function fieldLabel(text: string, optional?: boolean, required?: boolean, error?: string) {
  return (
    <div className="mb-[6.5px] flex items-baseline justify-between gap-3 text-[11px] font-semibold text-[#435048]">
      <span>
        {text}
        {required ? <span className="ml-[2px] font-semibold text-[#b23b3b]">*</span> : null}
        {optional ? <span className="ml-1 font-medium text-[#5f6e65]">optional</span> : null}
      </span>
      {error ? <span role="alert" className="text-right text-[11px] font-medium text-[#a13d3d]">{error}</span> : null}
    </div>
  );
}

function deriveCategory(levels: Record<string, boolean>): "NURSERY" | "PRIMARY" | "SECONDARY" | "COLLEGE" | "MIXED" {
  const buckets = new Set(
    Object.entries(levels)
      .filter(([, on]) => on)
      .map(([name]) => LEVEL_TO_CATEGORY[name])
      .filter(Boolean)
  );
  if (buckets.size === 0) return "MIXED";
  if (buckets.size === 1) return [...buckets][0]!;
  return "MIXED";
}

export function OnboardingWizard() {
  const router = useRouter();
  // What each part of the page says back, where it happened: the steps of the form, and the code-entry screen.
  const stepNotice = useNotice();
  const codeNotice = useNotice();

  const [view, setView] = useState<View>("fork");
  const [role, setRole] = useState<SignupRole>("admin");
  const [step, setStep] = useState(1);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // The data processing agreement: ticked by the person signing up, and read from the platform when they ask to see it.
  const [acceptAgreement, setAcceptAgreement] = useState(false);
  const [newsChannels, setNewsChannels] = useState<Array<"EMAIL" | "SMS" | "WHATSAPP">>([]);
  const [agreement, setAgreement] = useState<{ version: string; body: string } | null>(null);
  async function readAgreement() {
    const response = await fetch("/api/v1/onboarding/agreement").catch(() => null);
    const body = response?.ok ? ((await response.json()) as { data?: { version: string; body: string } | null }) : null;
    if (body?.data) setAgreement(body.data);
    else stepNotice.error("The agreement could not be loaded", "Check your connection and try again.");
  }

  // The form's values live in React Hook Form, checked step by step against `lib/validation/signup`. Each value is read and set through
  // `field("name")`, which hands back the familiar [value, setter] pair so the screens below are unchanged.
  const stepContext = useRef<SignupStepContext>({ step: 1, admin: true, level1Label: "State", level2Label: "Local government", slugUnavailable: false });
  const form = useForm<SignupValues>({
    defaultValues: { firstName: "", lastName: "", gender: "", phone: "", email: "", position: "", country: "Nigeria", schoolName: "", slug: "", state: "", lga: "", city: "", address: "", website: "", schoolType: "", curriculum: "", studentCount: "", regNumber1: "", regNumber2: "", levels: {}, levelsOther: "", teacherSchoolName: "", subjects: {}, subjectsOther: "", password: "", confirmPassword: "" },
    resolver: (values, context, options) => zodResolver(createSignupStepSchema(stepContext.current))(values, context, options),
  });
  const values = form.watch();
  // One setter per field, created once, so effects that depend on a setter do not run again on every render.
  const setters = useRef(new Map<keyof SignupValues, unknown>());
  function field<K extends keyof SignupValues>(name: K) {
    type Set = (next: SignupValues[K] | ((current: SignupValues[K]) => SignupValues[K])) => void;
    if (!setters.current.has(name)) {
      const set: Set = (next) =>
        form.setValue(name, (typeof next === "function" ? (next as (current: SignupValues[K]) => SignupValues[K])(form.getValues(name)) : next) as never, { shouldDirty: true, shouldValidate: Boolean(form.getFieldState(name).error) });
      setters.current.set(name, set);
    }
    return [values[name], setters.current.get(name) as Set] as const;
  }
  /** What is wrong with a field, if the step has been tried and it is. */
  const problem = (name: keyof SignupValues) => form.formState.errors[name]?.message as string | undefined;

  const [firstName, setFirstName] = field("firstName");
  const [lastName, setLastName] = field("lastName");
  const [gender, setGender] = field("gender");
  const [phone, setPhone] = field("phone");
  const [email, setEmail] = field("email");
  const [position, setPosition] = field("position");
  const [country, setCountry] = field("country");
  const countries = useQuery({ queryKey: ["onboarding", "countries"], queryFn: ({ signal }) => apiJson(getUrl("/api/v1/onboarding/countries"), signal, countriesContract), staleTime: 60 * 60_000 });
  const openCountries = countries.data?.length ? countries.data : ["Nigeria"];
  // If the chosen country is not one the platform is open in, fall back to the first that is.
  useEffect(() => {
    if (countries.data?.length) setCountry((current) => (countries.data.includes(current) ? current : countries.data[0]!));
  }, [countries.data, setCountry]);

  const [schoolName, setSchoolName] = field("schoolName");
  const [slug, setSlug] = field("slug");
  const [state, setState] = field("state");
  const [lga, setLga] = field("lga");
  const [city, setCity] = field("city");
  const [address, setAddress] = field("address");
  const [website, setWebsite] = field("website");
  const [schoolType, setSchoolType] = field("schoolType");
  const [curriculum, setCurriculum] = field("curriculum");
  const [studentCount, setStudentCount] = field("studentCount");
  const [regNumber1, setRegNumber1] = field("regNumber1");
  const [regNumber2, setRegNumber2] = field("regNumber2");
  const [levels, setLevels] = field("levels");
  const [levelsOther, setLevelsOther] = field("levelsOther");

  const [teacherSchoolName, setTeacherSchoolName] = field("teacherSchoolName");
  const [joinRequestChoice, setJoinRequestChoice] = useState<"none" | "sent" | "declined">("none");
  /** The school the teacher chose to ask, once they have pressed "Send join request". */
  const [joinSchoolId, setJoinSchoolId] = useState<string | null>(null);
  /** What the school was actually given, as the server reports it — the "you're done" screen reads this back. */
  const [account, setAccount] = useState<{ userCode: string; address: string; trialStarted: boolean; setup: Array<{ key: string; label: string; detail: string }>; joinRequest?: { school: string; status: string } | null } | null>(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [subjects, setSubjects] = field("subjects");
  const [subjectsOther, setSubjectsOther] = field("subjectsOther");

  const [password, setPassword] = field("password");
  const [confirmPassword, setConfirmPassword] = field("confirmPassword");

  const [otp, setOtp] = useState("");
  const otpInputRef = useRef<HTMLInputElement>(null);
  const [verifyPending, setVerifyPending] = useState(false);
  const [expiresInSeconds, setExpiresInSeconds] = useState(15 * 60);
  const [doneRole, setDoneRole] = useState<SignupRole>("admin");
  const [doneSchoolSlug, setDoneSchoolSlug] = useState("");

  /* "Progress is saved at every step — you can leave and come back." Everything but the password and the code. */
  const DRAFT_KEY = "fr:signup-draft";
  const [restored, setRestored] = useState(false);
  /*
   * Whether what is on screen was typed in an earlier visit.
   *
   * Progress is kept on purpose, so leaving and coming back finds the form as it was. It was kept
   * silently, though: a half-filled sign-up simply reappeared, which reads as data that should have
   * gone rather than a draft that was saved. The page says so now, and offers to start again.
   */
  const [fromDraft, setFromDraft] = useState(false);

  function startAgain() {
    clearDraft();
    setFromDraft(false);
    window.location.reload();
  }

  function clearDraft() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      // Storage can be blocked; there is nothing to clear then.
    }
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as Record<string, unknown> | null;
      if (saved && typeof saved === "object" && saved.view === "wiz") {
        const text = (key: string) => (typeof saved[key] === "string" ? (saved[key] as string) : "");
        setRole(saved.role === "teacher" ? "teacher" : "admin");
        setStep(typeof saved.step === "number" ? Math.min(Math.max(saved.step, 1), 4) : 1);
        setFirstName(text("firstName")); setLastName(text("lastName")); setGender(text("gender")); setPhone(text("phone")); setEmail(text("email")); setPosition(text("position"));
        setCountry(text("country") || "Nigeria"); setSchoolName(text("schoolName")); setSlug(text("slug")); setState(text("state")); setLga(text("lga")); setCity(text("city")); setAddress(text("address")); setWebsite(text("website"));
        setSchoolType(text("schoolType")); setCurriculum(text("curriculum")); setStudentCount(text("studentCount")); setRegNumber1(text("regNumber1")); setRegNumber2(text("regNumber2")); setLevelsOther(text("levelsOther"));
        setTeacherSchoolName(text("teacherSchoolName")); setSubjectsOther(text("subjectsOther"));
        if (saved.levels && typeof saved.levels === "object") setLevels(saved.levels as Record<string, boolean>);
        if (saved.subjects && typeof saved.subjects === "object") setSubjects(saved.subjects as Record<string, boolean>);
        setView("wiz");
        setFromDraft(true);
      }
    } catch {
      // A draft that cannot be read is simply not restored.
    }
    setRestored(true);
    // The saved draft is read once, when the page opens; the setters it calls are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored || view !== "wiz") return;
    const handle = window.setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ view, role, step, firstName, lastName, gender, phone, email, position, country, schoolName, slug, state, lga, city, address, website, schoolType, curriculum, studentCount, regNumber1, regNumber2, levels, levelsOther, teacherSchoolName, subjects, subjectsOther }));
      } catch {
        // Storage can be blocked; progress is then simply not kept.
      }
    }, 300);
    return () => window.clearTimeout(handle);
  }, [restored, view, role, step, firstName, lastName, gender, phone, email, position, country, schoolName, slug, state, lga, city, address, website, schoolType, curriculum, studentCount, regNumber1, regNumber2, levels, levelsOther, teacherSchoolName, subjects, subjectsOther]);

  const admin = role === "admin";
  const lastStep = admin ? 4 : 3;
  const steps = admin ? ADMIN_STEPS : TEACHER_STEPS;
  const geo = geoFor(country);

  // Is this web address free? Asked once typing pauses, and only on the step where it is chosen. The answer is advisory; creating the
  // school re-validates on the server.
  const slugValue = useDebouncedValue(slug.toLowerCase().trim());
  const slugCheck = useQuery({
    queryKey: ["onboarding", "slug-check", slugValue],
    queryFn: ({ signal }) => apiJson(getUrl("/api/v1/onboarding/slug-check", { slug: slugValue }), signal, slugCheckContract),
    enabled: admin && step === 2 && Boolean(slugValue),
    staleTime: 30_000,
  });
  const slugState: SlugState = !slug.trim() ? IDLE_SLUG : (slugCheck.data ?? IDLE_SLUG);
  stepContext.current = { step, admin, level1Label: geo.level1Label, level2Label: geo.level2Label, slugUnavailable: slugState.tone === "bad" || slugState.tone === "warn" };

  // Real fuzzy match against schools already on the platform — debounced, and only once there's enough to search on. Matches are shown
  // as-is; nothing is shared with the matched school unless the teacher explicitly sends a join request.
  const schoolQuery = useDebouncedValue(teacherSchoolName.trim());
  const schoolSearch = useQuery({
    queryKey: ["onboarding", "school-search", schoolQuery],
    queryFn: ({ signal }) => apiJson(getUrl("/api/v1/onboarding/school-search", { q: schoolQuery }), signal, schoolSearchContract),
    enabled: !admin && step === 2 && schoolQuery.length >= 2,
    staleTime: 30_000,
  });
  const teacherSchoolMatches = teacherSchoolName.trim().length >= 2 ? (schoolSearch.data ?? []) : [];

  useEffect(() => {
    if (view !== "verify") return;
    setExpiresInSeconds(15 * 60);
    const interval = window.setInterval(() => {
      setExpiresInSeconds((current) => (current > 0 ? current - 1 : 0));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [view]);

  const pwScore = useMemo(() => {
    let n = 0;
    if (password.length >= 8) n++;
    if (/[a-zA-Z]/.test(password) && /[0-9]/.test(password)) n++;
    if (password.length >= 12) n++;
    return n;
  }, [password]);
  const pwLabel = ["Too short", "Weak", "Good", "Strong"][pwScore];
  const pwColor = pwScore >= 2 ? "#12796a" : pwScore === 1 ? "#8a5a17" : "#9b2f2f";

  function pick(nextRole: SignupRole) {
    setRole(nextRole);
    setStep(1);
    setView("wiz");
    window.scrollTo(0, 0);
  }

  function goBack() {
    if (step <= 1) {
      setView("fork");
      return;
    }
    setStep((current) => current - 1);
    window.scrollTo(0, 0);
  }

  function toggleLevel(name: string) {
    setLevels((current) => ({ ...current, [name]: !current[name] }));
  }

  function toggleSubject(name: string) {
    setSubjects((current) => ({ ...current, [name]: !current[name] }));
  }

  function onCountryChange(next: string) {
    setCountry(next);
    setState("");
    setLga("");
  }

  async function handleNext() {
    const names = fieldsOfStep({ step, admin });
    if (!(await form.trigger(names))) {
      // Every problem is marked beside its field. A group of choices (levels, subjects) has no single field to mark, so its message is
      // said here instead.
      const group = (["levels", "subjects"] as const).map((name) => { const message = form.getFieldState(name).error?.message; return typeof message === "string" ? message : undefined; }).find(Boolean);
      stepNotice.warning("This step needs a little more", group ?? "Fill in the marked details, then continue.");
      return;
    }
    stepNotice.clear();
    if (step < lastStep) {
      setStep((current) => current + 1);
      window.scrollTo(0, 0);
      return;
    }
    await submit(true);
  }

  function levelsList() {
    const picked = Object.entries(levels)
      .filter(([, on]) => on)
      .map(([name]) => name);
    const extra = levelsOther
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return [...picked, ...extra];
  }

  function subjectsList() {
    const picked = Object.entries(subjects)
      .filter(([, on]) => on)
      .map(([name]) => name);
    const extra = subjectsOther
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return [...picked, ...extra];
  }

  async function submit(startTrial = true) {
    if (admin && !acceptAgreement) {
      stepNotice.warning("Accept the agreement to continue", "Tick the data processing agreement before your school is created.");
      return;
    }
    setPending(true);
    try {
      const endpoint = admin ? "/api/v1/onboarding/schools" : "/api/v1/onboarding/teachers";
      const body = admin
        ? {
            schoolName,
            slug,
            category: deriveCategory(levels),
            ownerName: `${firstName} ${lastName}`,
            ownerEmail: email,
            ownerPhone: phone,
            position,
            password,
            address,
            city,
            lga,
            state,
            country,
            website: website || undefined,
            schoolType: schoolType || undefined,
            curriculumPreference: curriculum || undefined,
            studentCount: studentCount ? Number(studentCount) : undefined,
            cacNumber: regNumber1 || undefined,
            ministryApprovalNumber: regNumber2 || undefined,
            startTrial,
            acceptAgreement,
            newsChannels,
            levels: levelsList(),
            partnerCode: new URLSearchParams(window.location.search).get("partner") ?? undefined
          }
        : {
            firstName,
            lastName,
            gender: gender || undefined,
            phone,
            email,
            position,
            country,
            schoolName: teacherSchoolName || undefined,
            subjects: subjectsList(),
            levels: levelsList(),
            joinSchoolId: joinRequestChoice === "sent" ? joinSchoolId ?? undefined : undefined,
            password
          };

      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const responseBody = (await response.json()) as {
        ok?: boolean;
        error?: string;
        data?: { user: { role: string }; school: { slug: string }; account?: NonNullable<typeof account> };
      };

      if (!response.ok || responseBody.ok === false || !responseBody.data) {
        stepNotice.error("Your account could not be created", responseBody.error ?? "Please check what you entered and try again.");
        setPending(false);
        return;
      }

      setDoneRole(role);
      setAccount(responseBody.data.account ?? null);
      clearDraft();
      setDoneSchoolSlug(responseBody.data.school?.slug ?? "");
      setView("done");
      window.scrollTo(0, 0);
    } catch {
      stepNotice.error("The server could not be reached", "Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  const goToDashboard = useCallback(() => {
    const mappedRole = admin ? "SCHOOL_OWNER" : TEACHER_POSITION_TO_ROLE[position] ?? "SUBJECT_TEACHER";
    const nextPath = resolveLandingPath(mappedRole);
    router.push(nextPath);
    router.refresh();
  }, [admin, position, router]);

  async function handleVerify() {
    if (otp.length < 4) return;
    codeNotice.clear();
    setVerifyPending(true);
    try {
      const response = await fetch("/api/v1/onboarding/verify", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code: otp })
      });
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || body.ok === false) {
        codeNotice.error("That code did not work", body.error ?? "Check it and try again.");
        setVerifyPending(false);
        return;
      }
      codeNotice.success("Email verified", "Taking you to your workspace now.");
      window.setTimeout(goToDashboard, 250);
    } catch {
      codeNotice.error("The server could not be reached", "Check your connection and try again.");
      setVerifyPending(false);
    }
  }

  async function handleChangeEmail() {
    try {
      const csrf = document.cookie.split("; ").find((item) => item.startsWith("fr_csrf="))?.split("=")[1] ?? "";
      const response = await fetch("/api/v1/onboarding/change-email", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify({ email: newEmail })
      });
      const body = (await response.json()) as { ok?: boolean; error?: string; data?: { email: string } };
      if (!response.ok || body.ok === false || !body.data) {
        codeNotice.error("The address could not be changed", body.error ?? "Please try again.");
        return;
      }
      setEmail(body.data.email);
      setChangingEmail(false);
      setNewEmail("");
      setOtp("");
      setExpiresInSeconds(15 * 60);
      codeNotice.success("A new code is on its way", `It was sent to ${body.data.email}. The earlier code no longer works.`);
    } catch {
      codeNotice.error("The server could not be reached", "Please try again shortly.");
    }
  }

  async function handleResend() {
    try {
      const response = await fetch("/api/v1/onboarding/resend", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email })
      });
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || body.ok === false) {
        codeNotice.error("The code could not be sent again", body.error ?? "Please try again shortly.");
        return;
      }
      setExpiresInSeconds(15 * 60);
      codeNotice.success("A new code is on its way", "Check your inbox. The earlier code no longer works.");
    } catch {
      codeNotice.error("The server could not be reached", "Please try again shortly.");
    }
  }

  const otpBoxes = [0, 1, 2, 3, 4, 5].map((i) => otp[i] || "");
  const otpExpiryLabel = `${Math.floor(expiresInSeconds / 60)}:${String(expiresInSeconds % 60).padStart(2, "0")}`;

  const slugToneColors: Record<SlugTone, [string, string]> = {
    good: ["#edf7f1", "#17604f"],
    warn: ["#fdf3e6", "#8a5a17"],
    bad: ["#fceeee", "#9b2f2f"],
    idle: ["#f2f6f4", "#5E6D64"]
  };

  const errorBanner = <InlineNotice notice={stepNotice.notice} onDismiss={stepNotice.clear} className="mb-[18px]" />;

  if (view === "fork") {
    return (
      <div className="flex min-h-screen flex-col text-[#0d2315]" style={{ background: "#f4f8f6" }}>
        <div className="flex items-center justify-between px-6 py-[22px] sm:px-12">
          <span className="font-(--font-heading) text-lg font-extrabold text-[#0d2315]">FutureRealm SMS</span>
          <div className="text-[12px] text-[#435048]">
            Already have an account?{" "}
            <Link href="/login" className="font-semibold text-[#12796a] hover:underline">
              Sign in
            </Link>
          </div>
        </div>
        <div className="flex flex-1 items-center justify-center px-6 py-10 sm:px-10">
          <div className="w-full max-w-[702px]">
            <div className="mb-[30px] text-center">
              <div className="mb-[16px] inline-flex items-center gap-[7px] rounded-full border border-[#d3dfd7] bg-[#eaf0ec] px-[12.5px] py-[5.5px]">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#12796a" }} />
                <span className="text-[11px] font-semibold tracking-[0.02em] text-[#17604f]">
                  INSTANT SETUP · NO APPROVAL NEEDED
                </span>
              </div>
              <h1 className="mb-[9px] font-(--font-heading) text-[30.5px] font-bold tracking-[-0.02em] text-[#0d2315]">
                Who are you signing up as?
              </h1>
              <p className="mx-auto max-w-[420px] text-[13px] leading-[1.6] text-[#5f6e65]">
                This decides what we build for you in the next minute — a full school workspace, or a personal
                teaching workspace.
              </p>
            </div>

            <div className="grid gap-[16px] sm:grid-cols-2">
              <button
                type="button"
                onClick={() => pick("admin")}
                className="group rounded-[18px] border-[1.5px] border-[#dee8e2] bg-white p-[23.5px] text-left shadow-[0_14px_30px_-22px_rgba(13,35,21,0.35)] transition hover:-translate-y-0.5 hover:border-[#0d2315]"
              >
                <div className="mb-[16px] flex h-[39.5px] w-[39.5px] items-center justify-center rounded-[13px]" style={{ background: "#0d2315" }}>
                  <SchoolIcon className="h-[19px] w-[19px] text-white" strokeWidth={1.9} />
                </div>
                <div className="mb-[5.5px] font-(--font-heading) text-[18px] font-bold text-[#0d2315]">School Administrator</div>
                <p className="mb-[16px] text-[12px] leading-[1.6] text-[#5f6e65]">
                  Proprietor, Director, Principal, Head of School or Administrator setting up their school.
                </p>
                <div className="flex flex-col gap-[8px]">
                  {[
                    "Your school's own web address, instantly",
                    "Full admin dashboard, ready to configure",
                    "30-day free trial · no card required",
                    "Permanent login, issued immediately"
                  ].map((line) => (
                    <div key={line} className="flex items-center gap-[8px] text-[12px] text-[#435048]">
                      <Check className="h-[11.5px] w-[11.5px] shrink-0" style={{ color: "#12796a" }} strokeWidth={2.6} />
                      {line}
                    </div>
                  ))}
                </div>
                <div className="mt-[20px] flex items-center gap-[7px] text-[12px] font-semibold text-[#0d2315]">
                  Continue as school administrator
                  <ArrowRight className="h-[13.5px] w-[13.5px] transition group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => pick("teacher")}
                className="group rounded-[18px] border-[1.5px] border-[#dee8e2] bg-white p-[23.5px] text-left shadow-[0_14px_30px_-22px_rgba(13,35,21,0.35)] transition hover:-translate-y-0.5 hover:border-[#0d2315]"
              >
                <div className="mb-[16px] flex h-[39.5px] w-[39.5px] items-center justify-center rounded-[13px]" style={{ background: "#12796a" }}>
                  <GraduationCap className="h-[19px] w-[19px] text-white" strokeWidth={1.9} />
                </div>
                <div className="mb-[5.5px] font-(--font-heading) text-[18px] font-bold text-[#0d2315]">Teacher</div>
                <p className="mb-[16px] text-[12px] leading-[1.6] text-[#5f6e65]">
                  Signing up on your own, whether or not your school is on FutureRealm yet.
                </p>
                <div className="flex flex-col gap-[8px]">
                  {[
                    "Personal gradebook and score calculator",
                    "Attendance, lesson notes and timetable",
                    "Free, indefinitely · no school required",
                    "Link to your school any time later"
                  ].map((line) => (
                    <div key={line} className="flex items-center gap-[8px] text-[12px] text-[#435048]">
                      <Check className="h-[11.5px] w-[11.5px] shrink-0" style={{ color: "#12796a" }} strokeWidth={2.6} />
                      {line}
                    </div>
                  ))}
                </div>
                <div className="mt-[20px] flex items-center gap-[7px] text-[12px] font-semibold text-[#0d2315]">
                  Continue as teacher
                  <ArrowRight className="h-[13.5px] w-[13.5px] transition group-hover:translate-x-0.5" />
                </div>
              </button>
            </div>

            <p className="mt-[23.5px] text-center text-[12px] text-[#5f6e65]">
              Parents and students receive their accounts from their school — they cannot sign up here.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (view === "wiz") {
    return (
      <div className="flex min-h-screen text-[#0d2315]" style={{ background: "#f4f8f6" }}>
        <div className="relative hidden w-[306px] shrink-0 flex-col justify-between overflow-hidden px-[30.5px] py-[36px] md:flex" style={{ background: "#0d2315" }}>
          <svg className="pointer-events-none absolute inset-0 h-full w-full opacity-55" viewBox="0 0 400 900" preserveAspectRatio="xMidYMid slice">
            <circle cx="360" cy="120" r="180" stroke="rgba(255,255,255,0.05)" strokeWidth="1" fill="none" />
            <path d="M-40 800 Q 140 700 300 780 T 600 720" stroke="rgba(255,255,255,0.06)" strokeWidth="1.4" fill="none" />
          </svg>
          <div className="relative z-1">
            <span className="mb-10 block font-(--font-heading) text-base font-extrabold text-white">FutureRealm SMS</span>
            <div className="mb-[7px] text-[11px] font-bold tracking-[0.08em] text-[rgba(255,255,255,0.45)]">
              {admin ? "SCHOOL ADMINISTRATOR SIGNUP" : "TEACHER SIGNUP"}
            </div>
            <div className="mb-8 font-(--font-heading) text-[20.5px] font-bold leading-tight text-white">
              {admin ? "Your school, live in under a minute." : "Your own teaching workspace, free forever."}
            </div>
            <div className="flex flex-col gap-0.5">
              {steps.map((s, i) => {
                const n = i + 1;
                const done = n < step;
                const current = n === step;
                return (
                  <div key={s.label} className="flex items-start gap-[13px]">
                    <div className="flex shrink-0 flex-col items-center">
                      <div
                        className="flex h-[23.5px] w-[23.5px] items-center justify-center rounded-full text-[11px] font-bold"
                        style={{
                          background: done ? "#fff" : current ? "#12796a" : "rgba(255,255,255,0.1)",
                          color: done ? "#0d2315" : current ? "#fff" : "rgba(255,255,255,0.5)",
                          boxShadow: current ? "0 0 0 4px rgba(18,121,106,0.22)" : "none"
                        }}
                      >
                        {done ? <Check className="h-[10px] w-[10px]" strokeWidth={3.4} /> : n}
                      </div>
                      {i < steps.length - 1 ? (
                        <div
                          className="w-[1.5px] flex-1"
                          style={{ minHeight: 22, background: done ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.12)" }}
                        />
                      ) : null}
                    </div>
                    <div className="pb-5">
                      <div className="text-[13px] font-semibold" style={{ color: current || done ? "#fff" : "rgba(255,255,255,0.55)" }}>
                        {s.label}
                      </div>
                      <div className="mt-[3px] text-[12px] leading-normal text-[rgba(255,255,255,0.42)]">{s.sub}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="relative z-1 rounded-[13px] border border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.06)] px-[14.5px] py-[13.5px]">
            <p className="text-[11px] leading-[1.55] text-[rgba(255,255,255,0.8)]">
              {admin
                ? "Nothing here waits for approval. When you finish, your school exists, your address is live, and you are signed in."
                : "No school required, no review, no waiting. If your school joins FutureRealm later, you keep this account."}
            </p>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between px-6 pt-[23.5px] sm:px-[39.5px]">
            <div className="text-[11px] text-[#5f6e65]">
              Step {step} of {lastStep}
            </div>
            <div className="text-[12px] text-[#435048]">
              Already have an account?{" "}
              <Link href="/login" className="font-semibold text-[#12796a] hover:underline">
                Sign in
              </Link>
            </div>
          </div>

          <div className="max-w-[718px] flex-1 px-6 py-[23.5px] sm:px-[39.5px]">
            {fromDraft ? (
              <div role="status" className="mb-[18px] flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#dee8e2] bg-white px-[15px] py-[11px]">
                <p className="text-[12px] leading-[1.6] text-[#435048]">
                  Carried on from where you left off. Nothing has been sent to us yet.
                </p>
                <button type="button" onClick={startAgain} className="rounded-[9px] border border-[#cfddd5] px-[11px] py-[6px] text-[11px] font-semibold text-[#435048] hover:bg-[#f2f7f4]">
                  Start again
                </button>
              </div>
            ) : null}
            {step === 1 ? (
              <div>
                <div className="mb-[5.5px] font-(--font-heading) text-[24.5px] font-bold tracking-[-0.015em] text-[#0d2315]">About you</div>
                <p className="mb-[25px] text-[12px] text-[#5f6e65]">
                  {admin
                    ? "Instant — no human approval stands between you and a working school."
                    : "Instant. No review, no school required, no waiting."}
                </p>
                <div className="rounded-2xl border border-[#dee8e2] bg-white p-[23.5px]">
                  {errorBanner}
                  <div className="grid gap-x-4 gap-y-[14.5px] sm:grid-cols-2">
                    <label>
                      {fieldLabel("First name", false, true, problem("firstName"))}
                      {fieldWrap(
                        <input value={firstName} onChange={(e) => setFirstName(e.target.value)} className={inputClass()} placeholder="Nkechi" />
                      )}
                    </label>
                    <label>
                      {fieldLabel("Last name", false, true, problem("lastName"))}
                      {fieldWrap(
                        <input value={lastName} onChange={(e) => setLastName(e.target.value)} className={inputClass()} placeholder="Obiora" />
                      )}
                    </label>
                    <label>
                      {fieldLabel("Gender", false, true, problem("gender"))}
                      <select value={gender} onChange={(e) => setGender(e.target.value)} className={inputClass("bg-white")}>
                        <option value="">Select</option>
                        <option value="FEMALE">Female</option>
                        <option value="MALE">Male</option>
                        <option value="OTHER">Prefer not to say</option>
                      </select>
                    </label>
                    <label>
                      {fieldLabel("Phone number", false, true, problem("phone"))}
                      {fieldWrap(
                        <input
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          className={inputClass()}
                          placeholder={PHONE_PLACEHOLDER[country] ?? "+000 000 0000"}
                        />
                      )}
                      <div className="mt-1.5 text-[11px] text-[#5f6e65]">Include your country dialling code.</div>
                    </label>
                    <label className="sm:col-span-2">
                      {fieldLabel("Email address", false, true, problem("email"))}
                      {fieldWrap(
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className={inputClass()}
                          placeholder="you@yourschool.edu.ng"
                        />
                      )}
                      <div className="mt-1.5 text-[11px] text-[#5f6e65]">
                        One email address is one account across the whole platform. We&apos;ll send a 6-digit
                        verification code here.
                      </div>
                    </label>
                    <label className={admin ? "sm:col-span-2" : ""}>
                      {fieldLabel(admin ? "Your position" : "What you teach as", false, true, problem("position"))}
                      <select value={position} onChange={(e) => setPosition(e.target.value)} className={inputClass("bg-white")}>
                        <option value="">Select</option>
                        {(admin ? ADMIN_POSITIONS : TEACHER_POSITIONS).map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!admin ? (
                      <label>
                        {fieldLabel("Country", false, true, problem("country"))}
                        <SearchCombo value={country} onChange={setCountry} options={openCountries} placeholder="Search countries…" />
                      </label>
                    ) : null}
                  </div>
                  <div className="mt-[14.5px] text-[11px] text-[#5E6D64]">
                    Fields marked <span className="font-bold text-[#b23b3b]">*</span> are required.
                  </div>
                </div>
              </div>
            ) : null}

            {step === 2 && admin ? (
              <div>
                <div className="mb-[5.5px] font-(--font-heading) text-[24.5px] font-bold tracking-[-0.015em] text-[#0d2315]">About your school</div>
                <p className="mb-[25px] text-[12px] text-[#5f6e65]">
                  Your short name becomes your permanent web address — the one every invitation email will carry.
                </p>
                <div className="mb-4 rounded-2xl border border-[#dee8e2] bg-white p-[23.5px]">
                  {errorBanner}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="sm:col-span-2">
                      {fieldLabel("School name", false, true, problem("schoolName"))}
                      {fieldWrap(
                        <input value={schoolName} onChange={(e) => setSchoolName(e.target.value)} className={inputClass()} placeholder="Power House School" />
                      )}
                    </label>
                    <label className="sm:col-span-2">
                      <div className="mb-[6.5px] flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#435048]">
                          Short name — creates your web address<span className="ml-[2px] font-semibold text-[#b23b3b]">*</span>
                        </span>
                        <span
                          className="rounded-full px-[9px] py-[3px] text-[11px] font-bold uppercase tracking-[0.04em]"
                          style={{ background: slugToneColors[slugState.tone][0], color: slugToneColors[slugState.tone][1] }}
                        >
                          {slugState.badge}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 rounded-[10px] border-[1.5px] border-[#dee8e2] px-[11.5px] py-[10px] focus-within:border-[#12796a]">
                        <input
                          value={slug}
                          onChange={(e) => setSlug(slugify(e.target.value))}
                          className="w-[150px] min-w-0 border-none bg-transparent text-[12px] font-semibold text-[#0d2315] outline-hidden"
                          placeholder="powerhouse"
                        />
                        <span className="text-[12px] text-[#5f6e65]">.futurerealm.school</span>
                      </div>
                      <div className="mt-1.5 text-[11px] leading-normal text-[#5f6e65]">{slugState.note}</div>
                    </label>
                    <label>
                      {fieldLabel("Country", false, true, problem("country"))}
                      <SearchCombo value={country} onChange={onCountryChange} options={openCountries} placeholder="Search countries…" />
                    </label>
                    <label>
                      {fieldLabel(geo.level1Label, false, true, problem("state"))}
                      <SearchCombo
                        value={state}
                        onChange={setState}
                        options={geo.divisions}
                        placeholder={geo.divisions.length ? `Search ${geo.divisions.length} · or type your own` : `Type your ${geo.level1Label.toLowerCase()}`}
                        emptyNote={
                          geo.divisions.length
                            ? "Nothing matches that. Keep typing — we will use exactly what you write."
                            : `We hold no list for this country. Type your ${geo.level1Label.toLowerCase()} and we will use exactly what you write.`
                        }
                      />
                    </label>
                    <label>
                      {fieldLabel("City or town", false, true, problem("city"))}
                      {fieldWrap(<input value={city} onChange={(e) => setCity(e.target.value)} className={inputClass()} placeholder="Ikeja" />)}
                    </label>
                    <label>
                      {fieldLabel(geo.level2Label, false, true, problem("lga"))}
                      {fieldWrap(
                        <input value={lga} onChange={(e) => setLga(e.target.value)} className={inputClass()} placeholder={geo.level2Label} />
                      )}
                    </label>
                    <label className="sm:col-span-2">
                      {fieldLabel("Full address", false, true, problem("address"))}
                      {fieldWrap(
                        <input value={address} onChange={(e) => setAddress(e.target.value)} className={inputClass()} placeholder="14 Aminu Kano Crescent, Wuse II" />
                      )}
                    </label>
                    <label>
                      {fieldLabel("School website", true, false, problem("website"))}
                      {fieldWrap(
                        <input value={website} onChange={(e) => setWebsite(e.target.value)} className={inputClass()} placeholder="www.powerhouse.school" />
                      )}
                    </label>
                    <label>
                      {fieldLabel("School type", false, true, problem("schoolType"))}
                      <select value={schoolType} onChange={(e) => setSchoolType(e.target.value)} className={inputClass("bg-white")}>
                        <option value="">Select</option>
                        {SCHOOL_TYPE_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="sm:col-span-2">
                      <div className="mb-[9px] flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#435048]">
                          Levels operated<span className="ml-[2px] font-semibold text-[#b23b3b]">*</span>
                        </span>
                        <span className="text-[11px] text-[#5E6D64]">
                          {Object.values(levels).filter(Boolean).length ? `${Object.values(levels).filter(Boolean).length} selected` : "Pick at least one"}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-[9px]">
                        {LEVEL_OPTIONS.map((lv) => {
                          const on = !!levels[lv];
                          return (
                            <button
                              type="button"
                              key={lv}
                              onClick={() => toggleLevel(lv)}
                              className="flex items-center gap-[9px] rounded-[10px] border-[1.5px] px-[14px] py-[9px] text-[12px] font-medium transition"
                              style={{
                                borderColor: on ? "#0d2315" : "#dee8e2",
                                color: on ? "#0d2315" : "#77857c",
                                background: on ? "#f7faf8" : "#fff"
                              }}
                            >
                              <span
                                className="flex h-4 w-4 items-center justify-center rounded-[5px]"
                                style={{ background: on ? "#0d2315" : "#fff", border: `1.5px solid ${on ? "#0d2315" : "#cfddd5"}` }}
                              >
                                {on ? <Check className="h-[9px] w-[9px] text-white" strokeWidth={4} /> : null}
                              </span>
                              {lv}
                            </button>
                          );
                        })}
                      </div>
                      <div className="mb-[6.5px] mt-3 text-[11px] font-semibold text-[#435048]">
                        Any level we haven&apos;t listed <span className="font-medium text-[#5E6D64]">optional</span>
                      </div>
                      {fieldWrap(
                        <input
                          value={levelsOther}
                          onChange={(e) => setLevelsOther(e.target.value)}
                          className={inputClass()}
                          placeholder="Reception, Form 1–6, Cycle d’orientation — separate with commas"
                        />
                      )}
                    </label>
                    <label>
                      {fieldLabel("Curriculum", false, true, problem("curriculum"))}
                      <select value={curriculum} onChange={(e) => setCurriculum(e.target.value)} className={inputClass("bg-white")}>
                        <option value="">Select</option>
                        {CURRICULUM_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {fieldLabel("Estimated student count", false, true, problem("studentCount"))}
                      {fieldWrap(
                        <input
                          value={studentCount}
                          onChange={(e) => setStudentCount(e.target.value.replace(/[^0-9]/g, ""))}
                          className={inputClass()}
                          placeholder="480"
                          inputMode="numeric"
                        />
                      )}
                    </label>
                    <label>
                      {fieldLabel(geo.registrationLabel1, true, false, problem("regNumber1"))}
                      {fieldWrap(
                        <input value={regNumber1} onChange={(e) => setRegNumber1(e.target.value)} className={inputClass()} placeholder="As issued" />
                      )}
                    </label>
                    <label>
                      {fieldLabel(geo.registrationLabel2, true, false, problem("regNumber2"))}
                      {fieldWrap(
                        <input value={regNumber2} onChange={(e) => setRegNumber2(e.target.value)} className={inputClass()} placeholder="As issued" />
                      )}
                    </label>
                  </div>
                  <div className="mt-4 text-[11px] text-[#5E6D64]">
                    Fields marked <span className="font-bold text-[#b23b3b]">*</span> are required. Registration
                    numbers can be added later from School Configuration.
                  </div>
                </div>
                <div className="flex items-start gap-[11px] rounded-[13px] border border-[#e6eee9] bg-[#f7faf8] px-4 py-[14px]">
                  <p className="text-[11px] leading-[1.55] text-[#435048]">
                    Your address is permanent from day one — never changed once teachers and parents have been
                    invited. Blocked names such as <b>admin</b>, <b>app</b>, <b>waec</b> or <b>neco</b> cannot be
                    used, and we never add numbers automatically.
                  </p>
                </div>
              </div>
            ) : null}

            {step === 2 && !admin ? (
              <div>
                <div className="mb-[5.5px] font-(--font-heading) text-[24.5px] font-bold tracking-[-0.015em] text-[#0d2315]">What you teach</div>
                <p className="mb-[25px] text-[12px] text-[#5f6e65]">
                  Tell us what you teach and we build your gradebook around it. Your school is optional — the rest we
                  need.
                </p>
                <div className="mb-4 rounded-2xl border border-[#dee8e2] bg-white p-[23.5px]">
                  {errorBanner}
                  <label>
                    {fieldLabel("School you teach at", true, false, problem("teacherSchoolName"))}
                    {fieldWrap(
                      <input
                        value={teacherSchoolName}
                        onChange={(e) => {
                          setTeacherSchoolName(e.target.value);
                          setJoinRequestChoice("none");
                        }}
                        className={inputClass()}
                        placeholder="Start typing your school's name"
                      />
                    )}
                  </label>
                  {teacherSchoolMatches.length > 0 && joinRequestChoice === "none" ? (
                    <div className="mt-[11px] flex items-start gap-[10px] rounded-xl border border-[#bfe3cd] bg-[#edf7f1] px-[13.5px] py-[12.5px]">
                      <svg width="14.5" height="14.5" viewBox="0 0 24 24" fill="none" stroke="#12796a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mt-px shrink-0">
                        <circle cx="12" cy="12" r="9" />
                        <path d="m8 12.4 2.6 2.6L16 9.6" />
                      </svg>
                      <div className="min-w-0">
                        <div className="mb-[2.5px] text-[12px] font-semibold text-[#17604f]">
                          {teacherSchoolMatches[0]!.name} is already on FutureRealm
                          {teacherSchoolMatches[0]!.location ? ` (${teacherSchoolMatches[0]!.location})` : ""}.
                        </div>
                        <div className="mb-[10px] text-[11px] leading-[1.55] text-[#435048]">
                          Would you like to request to join their portal? Your account is created immediately either
                          way — an administrator at the school approves the link.
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setJoinSchoolId(teacherSchoolMatches[0]!.id);
                              setJoinRequestChoice("sent");
                            }}
                            className="rounded-[9px] px-[12.5px] py-[7px] text-[11px] font-semibold text-white"
                            style={{ background: "#0d2315" }}
                          >
                            Send join request
                          </button>
                          <button
                            type="button"
                            onClick={() => setJoinRequestChoice("declined")}
                            className="rounded-[9px] border border-[#cfddd5] bg-white px-[12.5px] py-[7px] text-[11px] font-semibold text-[#435048]"
                          >
                            Not now
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                  {joinRequestChoice === "sent" ? (
                    <div className="mt-[11px] rounded-xl border border-[#bfe3cd] bg-[#edf7f1] px-[13.5px] py-[10px] text-[11px] leading-[1.55] text-[#17604f]">
                      <b>Join request ready.</b> It goes to {teacherSchoolMatches[0]?.name ?? "the school"} when you create your account. You can use your workspace while you wait.
                    </div>
                  ) : null}
                  <div className="mt-1.5 text-[11px] text-[#5f6e65]">
                    {teacherSchoolName.trim().length >= 2 && teacherSchoolMatches.length === 0
                      ? "No match yet — the name is stored as a claim only, and nothing is shared with that school."
                      : "Matched against schools already on FutureRealm as you type."}
                  </div>

                  <div className="my-[22px] h-px bg-[#edf3ef]" />

                  <div className="mb-[9px] flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#435048]">Subjects you teach</span>
                    <span className="text-[11px] text-[#5E6D64]">
                      {Object.values(subjects).filter(Boolean).length ? `${Object.values(subjects).filter(Boolean).length} selected` : "Pick at least one"}
                    </span>
                  </div>
                  <div className="mb-[12.5px] flex flex-wrap gap-[9px]">
                    {SUBJECT_OPTIONS.map((sb) => {
                      const on = !!subjects[sb];
                      return (
                        <button
                          type="button"
                          key={sb}
                          onClick={() => toggleSubject(sb)}
                          className="rounded-full border-[1.5px] px-[14px] py-2 text-[13px] font-medium transition"
                          style={{
                            borderColor: on ? "#0d2315" : "#dee8e2",
                            color: on ? "#fff" : "#77857c",
                            background: on ? "#0d2315" : "#fff"
                          }}
                        >
                          {sb}
                        </button>
                      );
                    })}
                  </div>
                  {fieldWrap(
                    <input
                      value={subjectsOther}
                      onChange={(e) => setSubjectsOther(e.target.value)}
                      className={inputClass()}
                      placeholder="Any subject not listed — Kiswahili, Sanskrit, Design Technology — separate with commas"
                    />
                  )}
                  <div className="mt-1.5 text-[11px] leading-normal text-[#5f6e65]">
                    Type as many as you like, separated by commas. Each one becomes a gradebook you can open on day
                    one.
                  </div>

                  <div className="my-[22px] h-px bg-[#edf3ef]" />

                  <div className="mb-[9px] flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#435048]">Levels you teach</span>
                    <span className="text-[11px] text-[#5E6D64]">
                      {Object.values(levels).filter(Boolean).length ? `${Object.values(levels).filter(Boolean).length} selected` : "Pick at least one"}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-[9px]">
                    {LEVEL_OPTIONS.map((lv) => {
                      const on = !!levels[lv];
                      return (
                        <button
                          type="button"
                          key={lv}
                          onClick={() => toggleLevel(lv)}
                          className="flex items-center gap-[9px] rounded-[10px] border-[1.5px] px-[14px] py-[9px] text-[13px] font-medium transition"
                          style={{
                            borderColor: on ? "#0d2315" : "#dee8e2",
                            color: on ? "#0d2315" : "#77857c",
                            background: on ? "#f7faf8" : "#fff"
                          }}
                        >
                          <span
                            className="flex h-4 w-4 items-center justify-center rounded-[5px]"
                            style={{ background: on ? "#0d2315" : "#fff", border: `1.5px solid ${on ? "#0d2315" : "#cfddd5"}` }}
                          >
                            {on ? <Check className="h-[9px] w-[9px] text-white" strokeWidth={4} /> : null}
                          </span>
                          {lv}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mb-[7px] mt-3 text-[12px] font-semibold text-[#435048]">
                    Any level we haven&apos;t listed <span className="font-medium text-[#5E6D64]">optional</span>
                  </div>
                  {fieldWrap(
                    <input
                      value={levelsOther}
                      onChange={(e) => setLevelsOther(e.target.value)}
                      className={inputClass()}
                      placeholder="Form 4, Grade 11, Cycle 3 — separate with commas"
                    />
                  )}
                </div>
                <div className="flex items-start gap-[11px] rounded-[13px] border border-[#e6eee9] bg-[#f7faf8] px-4 py-[14px]">
                  <p className="text-[12px] leading-[1.55] text-[#435048]">
                    Your workspace is personal — no school data, and nothing shared with anyone. If you are later
                    linked to a school, you keep this account and gain a school ID.
                  </p>
                </div>
              </div>
            ) : null}

            {step === 3 ? (
              <div>
                <div className="mb-[5.5px] font-(--font-heading) text-[24.5px] font-bold tracking-[-0.015em] text-[#0d2315]">Create your password</div>
                <p className="mb-[25px] text-[12px] text-[#5f6e65]">
                  Minimum 8 characters with letters and numbers. No forced special characters.
                </p>
                <div className="max-w-[468px] rounded-2xl border border-[#dee8e2] bg-white p-[23.5px]">
                  {errorBanner}
                  <label>
                    {fieldLabel("Password", false, true, problem("password"))}
                    <div className="mb-3 flex items-center gap-[8px] rounded-[10px] border-[1.5px] border-[#dee8e2] px-[11.5px] py-[10px] focus-within:border-[#12796a]">
                      <input
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="min-w-0 flex-1 border-none bg-transparent text-[12px] text-[#0d2315] outline-hidden"
                        placeholder="Choose a password"
                      />
                      <button type="button" onClick={() => setShowPassword((v) => !v)} className="shrink-0 text-[#b4c4bb] hover:text-[#435048]">
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </label>
                  <div className="mb-2 flex gap-[5px]">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-1 flex-1 rounded-full" style={{ background: pwScore >= i ? pwColor : "#edf3ef" }} />
                    ))}
                  </div>
                  <div className="mb-5 text-[11px] text-[#5f6e65]">
                    Strength: <span style={{ fontWeight: 600, color: pwColor }}>{pwLabel}</span>
                  </div>
                  <label>
                    {fieldLabel("Confirm password", false, true, problem("confirmPassword"))}
                    <input
                      type={showPassword ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className={inputClass("mb-5")}
                      placeholder="Repeat your password"
                    />
                  </label>
                  <div className="flex flex-col gap-2">
                    {["We never send passwords by email", "5 failed sign-in attempts locks the account for 15 minutes"].map((line) => (
                      <div key={line} className="flex items-center gap-[8px] text-[11px] text-[#435048]">
                        <Check className="h-[11.5px] w-[11.5px] shrink-0" style={{ color: "#12796a" }} strokeWidth={2.6} />
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
                {!admin ? (
                  <div className="mt-4 flex max-w-[468px] items-start gap-[11px] rounded-[13px] border border-[#e6eee9] bg-[#f7faf8] px-4 py-[14px]">
                    <p className="text-[11px] leading-[1.55] text-[#435048]">
                      Signup and first login need internet. After your first successful login, offline features work
                      as usual.
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {step === 4 && admin ? (
              <div>
                <div className="mb-[5.5px] font-(--font-heading) text-[24.5px] font-bold tracking-[-0.015em] text-[#0d2315]">Start your 1-month free trial</div>
                <p className="mb-[25px] text-[12px] text-[#5f6e65]">Every feature unlocked. No card required. No charge at the end.</p>
                <div className="mb-4 rounded-[13px] border border-[#e6eee9] bg-[#f7faf8] px-4 py-[14px]">
                  <label className="flex items-start gap-[10px] text-[12px] leading-[1.55] text-[#0d2315]">
                    <input type="checkbox" checked={acceptAgreement} onChange={(e) => setAcceptAgreement(e.target.checked)} className="mt-[3px]" />
                    <span>I accept the data processing agreement for my school. It covers how Future Realm holds pupils&rsquo;, families&rsquo; and staff records.</span>
                  </label>
                  <button type="button" onClick={() => (agreement ? setAgreement(null) : void readAgreement())} className="mt-2 text-[12px] font-semibold text-[#12796a] underline">
                    {agreement ? "Hide the agreement" : "Read the agreement"}
                  </button>
                  {agreement ? <textarea readOnly aria-label="Data processing agreement" rows={12} className="mt-2 w-full resize-none rounded-[9px] border border-[#e6eee9] bg-white p-3 text-[11px] leading-[1.6] text-[#435048]" value={`Version ${agreement.version}\n\n${agreement.body}`} /> : null}
                  <fieldset className="mt-3 border-t border-[#e6eee9] pt-3">
                    <legend className="text-[12px] font-semibold text-[#0d2315]">Product news and offers (optional)</legend>
                    <p className="mb-2 text-[11px] text-[#5f6e65]">Tick the ways you are happy to hear from us. Nothing is ticked for you, and you can change this later.</p>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {([["EMAIL", "Email"], ["SMS", "SMS"], ["WHATSAPP", "WhatsApp"]] as const).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-2 text-[12px] text-[#0d2315]">
                          <input type="checkbox" checked={newsChannels.includes(value)} onChange={(e) => setNewsChannels((current) => (e.target.checked ? [...current, value] : current.filter((entry) => entry !== value)))} />
                          {label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <div className="grid gap-4 sm:grid-cols-[1.15fr_0.85fr]">
                  <div className="relative overflow-hidden rounded-[18px] p-[23.5px]" style={{ background: "#0d2315" }}>
                    <div className="relative">
                      <div className="mb-[16px] inline-flex items-center gap-[7px] rounded-full border border-[rgba(255,255,255,0.16)] bg-[rgba(255,255,255,0.1)] px-[12.5px] py-[5.5px]">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#3ee08a" }} />
                        <span className="text-[11px] font-bold tracking-[0.06em] text-white">30 DAYS · EVERY FEATURE</span>
                      </div>
                      <div className="mb-3.5 font-(--font-heading) text-[20px] font-bold leading-[1.3] text-white">
                        A whole term, end to end — attendance marked, scores approved, report cards issued and fees reconciled, with parents told the moment anything changes.
                      </div>
                      <div className="mb-6 text-[12px] leading-[1.6] text-[rgba(255,255,255,0.6)]">
                        Your school arrives fully populated with a demo class — 30 students, a marked term of attendance,
                        complete scores and 30 finished report cards — so you can see the payoff in your first hour, not
                        your first term.
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" disabled={pending} onClick={() => void submit(true)} className="rounded-[11px] bg-white px-[18px] py-[10px] text-[12px] font-semibold text-[#0d2315] disabled:opacity-60">
                          {pending ? "Creating..." : "Start my free trial"}
                        </button>
                        <button type="button" disabled={pending} onClick={() => void submit(false)} className="rounded-[11px] border border-[rgba(255,255,255,0.3)] px-[18px] py-[10px] text-[12px] font-semibold text-white disabled:opacity-60">
                          Not yet
                        </button>
                      </div>
                      <div className="mt-3 text-[11px] leading-normal text-[rgba(255,255,255,0.5)]">
                        Choosing &ldquo;Not yet&rdquo; still creates your school. The 30 days only begin when you start them from your dashboard.
                      </div>
                    </div>
                  </div>
                  <div className="rounded-[18px] border border-[#dee8e2] bg-white p-[21.5px]">
                    <div className="mb-1 text-[12px] font-semibold text-[#0d2315]">Set up automatically</div>
                    <div className="mb-4 text-[11px] text-[#5f6e65]">In under 60 seconds, with no human involved</div>
                    <div className="flex flex-col gap-[11px]">
                      {AUTO_SETUP_ADMIN.map((line) => (
                        <div key={line} className="flex items-start gap-[9px]">
                          <Check className="mt-[3px] h-[11.5px] w-[11.5px] shrink-0" style={{ color: "#12796a" }} strokeWidth={2.6} />
                          <div className="text-[11px] leading-normal text-[#435048]">{line}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="mt-[24px] flex items-center gap-3">
              <button
                type="button"
                onClick={goBack}
                className="rounded-[11px] border border-[#cfddd5] bg-white px-[18px] py-[11px] text-[12px] font-semibold text-[#435048] hover:bg-[#f7faf8]"
              >
                Back
              </button>
              {!(step === 4 && admin) ? (
              <button
                type="button"
                disabled={pending}
                onClick={handleNext}
                className="flex items-center gap-[8px] rounded-[11px] px-[20px] py-[11px] text-[12px] font-semibold text-white shadow-[0_10px_22px_-12px_rgba(13,35,21,0.6)] transition hover:bg-[#12796a] disabled:cursor-not-allowed disabled:opacity-70"
                style={{ background: "#0d2315" }}
              >
                {pending ? "Creating..." : step === lastStep ? (admin ? "Create my school" : "Create my account") : "Continue"}
                <ArrowRight className="h-[13.5px] w-[13.5px]" />
              </button>
              ) : null}
              <span className="hidden text-[11px] text-[#5E6D64] sm:inline">
                Progress is saved at every step — you can leave and come back.
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (view === "done") {
    const doneRows = doneRole === "admin"
      ? [
          { k: "Your web address", v: account?.address ?? `${doneSchoolSlug}.futurerealm.school` },
          { k: "Your User ID", v: account ? `${account.userCode} · permanent` : "—" },
          { k: "Trial", v: account?.trialStarted ? "30 days · every feature unlocked" : "Not started · begin it from your dashboard" },
          { k: "Loaded for you", v: account?.setup.find((line) => line.key === "sample")?.detail ?? "A clean school, ready for your own data" }
        ]
      : [
          { k: "Where you work", v: account?.address ?? "app.futurerealm.school" },
          { k: "Your User ID", v: account ? `${account.userCode} · permanent` : "—" },
          { k: "Cost", v: "Free, indefinitely" },
          { k: "Join request", v: account?.joinRequest ? `Sent to ${account.joinRequest.school} · waiting for their decision` : "None — add a school any time" }
        ];

    return (
      <div className="flex min-h-screen items-center justify-center px-6 py-10 text-[#0d2315]" style={{ background: "#f4f8f6" }}>
        <div className="w-full max-w-[504px] rounded-[20px] border border-[#dee8e2] bg-white px-[32.5px] py-[34px] text-center shadow-[0_30px_70px_-50px_rgba(13,35,21,0.5)]">
          <div className="mx-auto mb-[20px] flex h-[57.5px] w-[57.5px] items-center justify-center rounded-full border border-[#bfe3cd]" style={{ background: "#edf7f1" }}>
            <Check className="h-[27px] w-[27px]" style={{ color: "#12796a" }} strokeWidth={2.4} />
          </div>
          <div className="mb-[7px] font-(--font-heading) text-[22.5px] font-bold tracking-[-0.015em] text-[#0d2315]">
            {doneRole === "admin" ? `${schoolName || "Your school"} is live.` : "Your workspace is ready."}
          </div>
          <p className="mx-auto mb-[23px] max-w-[378px] text-[12px] leading-[1.65] text-[#5f6e65]">
            {doneRole === "admin"
              ? "Your school exists, your web address is live, and a demo class is already loaded. One step left — verify your email address, then sign in to your new portal."
              : "Your personal teaching workspace is created and free for as long as you use it. One step left — verify your email address, then sign in."}
          </p>

          <div className="mb-[21.5px] rounded-[14px] border border-[#e6eee9] bg-[#f7faf8] px-[18px] py-[16px] text-left">
            {doneRows.map((row) => (
              <div key={row.k} className="flex items-center justify-between gap-3.5 py-2">
                <div className="whitespace-nowrap text-[11px] text-[#5f6e65]">{row.k}</div>
                <div className="min-w-0 text-right text-[12px] font-semibold text-[#0d2315]">{row.v}</div>
              </div>
            ))}
          </div>

          <div className="mb-[21.5px] flex items-start gap-[11px] rounded-[13px] border border-[#dee8e2] bg-white px-[14px] py-[12.5px] text-left">
            <Mail className="mt-px h-[15px] w-[15px] shrink-0" style={{ color: "#12796a" }} strokeWidth={1.9} />
            <div className="text-[11px] leading-[1.55] text-[#435048]">
              Check your inbox for a <b>6-digit verification code</b>. It is valid for 15 minutes, allows 3 attempts,
              and you can request a new one at any time. We never send passwords by email.
            </div>
          </div>

          <div className="flex justify-center gap-[11px]">
            <button
              type="button"
              onClick={() => {
                setView("verify");
                window.scrollTo(0, 0);
              }}
              className="rounded-[11px] px-[20px] py-[11px] text-[12px] font-semibold text-white shadow-[0_10px_22px_-12px_rgba(13,35,21,0.6)]"
              style={{ background: "#0d2315" }}
            >
              Verify my email
            </button>
            <button
              type="button"
              onClick={goToDashboard}
              className="rounded-[11px] border border-[#cfddd5] bg-white px-[20px] py-[11px] text-[12px] font-semibold text-[#435048] hover:bg-[#f7faf8]"
            >
              I&apos;ll do it later
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Four digits is enough to try: with no mail server connected the code is the fixed four-digit stand-in. A real code is six and the server turns away a short one.
  const otpComplete = otp.length >= 4;

  return (
    <div className="flex min-h-screen flex-col text-[#0d2315]" style={{ background: "#f4f8f6" }}>
      <div className="px-6 py-[22px] sm:px-12">
        <span className="font-(--font-heading) text-lg font-extrabold text-[#0d2315]">FutureRealm SMS</span>
      </div>
      <div className="flex flex-1 items-center justify-center px-6 py-10 sm:px-10">
        <div className="w-full max-w-[414px] rounded-[20px] border border-[#dee8e2] bg-white px-[30.5px] pt-[30.5px] pb-[27px] shadow-[0_30px_70px_-50px_rgba(13,35,21,0.5)]">
          <div className="mb-5 flex h-[41.5px] w-[41.5px] items-center justify-center rounded-[13px]" style={{ background: "#eaf0ec" }}>
            <Mail className="h-[19px] w-[19px] text-[#0d2315]" strokeWidth={1.9} />
          </div>
          <div className="mb-[5.5px] font-(--font-heading) text-[20.5px] font-bold tracking-[-0.015em] text-[#0d2315]">Verify your email</div>
          <p className="mb-[23.5px] text-[12px] leading-[1.6] text-[#5f6e65]">
            Enter the 6-digit code we sent to <b className="text-[#0d2315]">{email}</b>. Valid for 15 minutes · 3
            attempts.
          </p>

          <div className="relative mb-[18px]">
            <div className="flex gap-[8px]">
              {otpBoxes.map((ch, i) => {
                const active = otp.length === i;
                return (
                  <div
                    key={i}
                    className="flex h-[50px] flex-1 items-center justify-center rounded-[11px] font-(--font-heading) text-[20px] font-bold"
                    style={{
                      color: ch ? "#0d2315" : "#cfddd5",
                      background: "#fff",
                      border: `1.5px solid ${active ? "#12796a" : ch ? "#b9cfc3" : "#dee8e2"}`,
                      boxShadow: active ? "0 0 0 3px rgba(18,121,106,0.16)" : "none"
                    }}
                  >
                    {ch || "·"}
                  </div>
                );
              })}
            </div>
            <input
              ref={(node) => { otpInputRef.current = node; focusOnMount(node); }}
              type="text"
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
              inputMode="numeric"
              className="absolute inset-0 h-full w-full cursor-pointer border-none bg-transparent opacity-0"
            />
          </div>

          <InlineNotice notice={codeNotice.notice} onDismiss={codeNotice.notice?.variant === "success" ? undefined : codeNotice.clear} className="mb-3" />

          <button
            type="button"
            disabled={!otpComplete || verifyPending}
            onClick={handleVerify}
            className="w-full rounded-[11px] py-[11px] text-center text-[13px] font-semibold transition"
            style={
              otpComplete
                ? { background: "#0d2315", color: "#fff", boxShadow: "0 10px 22px -10px rgba(13,35,21,0.55)" }
                : { background: "#edf3ef", color: "#5E6D64", cursor: "not-allowed" }
            }
          >
            {verifyPending ? "Verifying..." : "Verify and continue"}
          </button>

          <div className="mt-[18px] flex items-center justify-between">
            <button type="button" onClick={handleResend} className="text-[11px] text-[#5f6e65]">
              Didn&apos;t get it? <span className="font-semibold text-[#12796a] hover:underline">Send me a new code</span>
            </button>
            <div className="text-[11px] text-[#b4c4bb]">Expires in {otpExpiryLabel}</div>
          </div>

          <div className="my-[20px] h-px bg-[#edf3ef]" />
          <p className="text-[11px] leading-[1.55] text-[#5f6e65]">
            Codes go to email only. We never send passwords by email.
          </p>
          <div className="mt-[14px] text-[11px] text-[#5E6D64]">
            Wrong address?{" "}
            {changingEmail ? (
              <span className="mt-2 flex gap-2">
                <input
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  type="email"
                  placeholder="The right email address"
                  className={inputClass("flex-1")}
                />
                <button type="button" onClick={handleChangeEmail} className="rounded-[10px] px-[14px] py-[8px] text-[12px] font-semibold text-white" style={{ background: "#0d2315" }}>
                  Resend
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setChangingEmail(true)} className="font-semibold text-[#12796a] hover:underline">
                Change it and resend
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
