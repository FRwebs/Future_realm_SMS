"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Clock, MessageCircle } from "lucide-react";

import { ModuleDrawer } from "@/components/modules/lazy-drawer";
import { PanelRowsWithDrawer } from "@/components/modules/panel-renderer";
import { useHasPhoneBar, usePhoneKind } from "@/components/layout/phone-shell";
import { useBlocked } from "@/components/layout/read-only";
import { deskTrim, tightFor } from "@/lib/ui/tight-copy";
import { useUiText } from "@/hooks/use-ui-text";
import type { DrawerSpec, PanelAction, PanelRow, PanelTone } from "@/lib/modules/panels";
import { toneOf } from "@/lib/modules/tones";
import { cn } from "@/lib/utils/cn";

/** The mockup's default glyph for a header's primary action: a plus. */
const PLUS_ICON = "M12 5.5v13M5.5 12h13";
const ARROW_ICON = "M5 12h13M13 6.5l5.5 5.5L13 17.5";

/**
 * The page's primary action, on a phone.
 *
 * The mobile mockups take the one thing a page is for — explain an absence,
 * write this week's note — out of the header and float it above the bottom bar,
 * where a thumb reaches without stretching. It is the same action the header
 * carries on a wider screen, not a second one, so there is never a page with
 * two different "main" things to do.
 */
function MobileFab({ act, openDrawer }: { act: PanelAction; openDrawer: (spec: DrawerSpec) => void }) {
  // The button has a lane of its own between the page and the bottom bar, so it never sits over a row's own button; until that lane has
  // been found it floats over the page as before.
  const [lane, setLane] = useState<HTMLElement | null>(null);
  const reason = useBlocked()(act);
  useEffect(() => { setLane(document.getElementById("phone-fab-lane")); }, []);
  /*
    A page's main action is about the page, not about the one record being read on top of it.
    A message opened on a phone fills the screen and brings its own Back and its own reply; the
    page's "Ask the school" went on floating over it, under the message's own bar (MO-013).
    The same signal the phone's top bar already reads, so the two never disagree.
  */
  const [reading, setReading] = useState(false);
  useEffect(() => {
    const on = (event: Event) => setReading(Boolean((event as CustomEvent).detail));
    window.addEventListener("fr:phone-reading", on);
    return () => window.removeEventListener("fr:phone-reading", on);
  }, []);
  const className =
    "pointer-events-auto flex h-[56px] max-w-full items-center gap-[10px] rounded-[18px] pl-[8px] pr-[20px] text-[15px] font-extrabold text-white active:scale-[0.97] transition-transform";
  const style = { background: "#0D2315", boxShadow: "0 18px 32px -14px rgba(13,35,21,0.75), 0 2px 6px rgba(13,35,21,0.18)" };
  const body = (
    <>
      <span className="flex h-[40px] w-[40px] flex-none items-center justify-center rounded-[13px]" style={{ background: "rgba(95,214,180,0.16)" }}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#5FD6B4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={act.icon ?? PLUS_ICON} />
        </svg>
      </span>
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{act.phoneLabel ?? act.label}</span>
    </>
  );
  // Nothing floats for a school that may not write: the banner above the page already says why.
  if (reason || reading) return null;
  const button = act.href ? (
    act.download
      ? <a href={act.href} download className={className} style={style}>{body}</a>
      : <Link href={act.href as Route} className={className} style={style}>{body}</Link>
  ) : act.drawer ? (
    <button type="button" onClick={() => openDrawer(act.drawer!)} className={className} style={style}>{body}</button>
  ) : null;
  if (lane) return createPortal(<div className="flex justify-end px-[16px] pb-[10px] pt-[6px]">{button}</div>, lane);
  return (
    // The mockup offsets this by the bar's height, because there its bar is a
    // second sticky layer inside the same scroller. Ours is a sibling below the
    // scroller, so the scrollport already stops at the bar: sticking to 0 puts
    // the button the same 12px above it.
    <div className="pointer-events-none sticky bottom-0 z-[34] mt-auto flex justify-end px-[16px] pb-[12px] md:hidden">{button}</div>
  );
}

function HeaderAction({
  act,
  primary,
  openDrawer,
}: {
  act: PanelAction;
  primary?: boolean;
  openDrawer: (spec: DrawerSpec) => void;
}) {
  // The primary is a solid white pill with a lift on hover; a launcher is a
  // translucent pill that leads with an arrow, since it takes you elsewhere.
  const className = cn(
    "inline-flex flex-none items-center whitespace-nowrap rounded-full font-semibold transition",
    primary
      ? "gap-[7px] bg-white px-[15px] py-[8px] text-[12px] text-[#0D2315] shadow-[0_9px_20px_-11px_rgba(0,0,0,0.65)] hover:-translate-y-px hover:bg-[#EAF3EE]"
      : "gap-[6px] border border-white/18 bg-white/10 px-[12px] py-[7px] text-[11px] text-white hover:bg-white/20",
  );
  const reason = useBlocked()(act);
  const body = (
    <>
      <svg
        width={primary ? 13 : 12}
        height={primary ? 13 : 12}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={primary ? 2.3 : 2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={primary ? (act.icon ?? PLUS_ICON) : ARROW_ICON} />
      </svg>
      <span>{act.label}</span>
    </>
  );

  // A school that may not write: the action stays where it was, disabled, saying why.
  if (reason) {
    return (
      <button type="button" disabled title={reason} className={cn(className, "cursor-not-allowed opacity-60")}>
        {body}
      </button>
    );
  }

  if (act.href) {
    // A route that answers with a file is a plain link; the client router cannot open one.
    if (act.download) {
      return (
        <a href={act.href} download className={className}>
          {body}
        </a>
      );
    }
    return (
      <Link href={act.href as Route} className={className}>
        {body}
      </Link>
    );
  }

  if (act.drawer) {
    const spec = act.drawer;
    return (
      <button
        type="button"
        onClick={() => openDrawer(spec)}
        className={className}
      >
        {body}
      </button>
    );
  }

  return (
    <span
      className={cn(className, "cursor-default opacity-70")}
      title="Not wired up yet"
    >
      {body}
    </span>
  );
}

/**
 * The pages the parent portal's mobile mockup gives no floating button.
 *
 * It chooses per screen rather than floating everything, and it is right to: on
 * a month calendar a floating button sits over the days a parent has to tap, a
 * timetable's own rows run under it, and a page of settings has nothing worth
 * floating. Overview already carries the same action in its first panel. These
 * keep their action in the header, where it covers nothing.
 */
/**
 * The pages whose phone bar already says what a page head would.
 *
 * A teacher's Today and a student's Today both open on a greeting in the bar;
 * repeating it underneath is the same sentence twice, which is how the mockups
 * avoid it too.
 */
const PHONE_NO_HEAD = ["/command-center/today", "/portals/student", "/portals/student/today"];

const PHONE_NO_FAB = [
  // The teacher's Today already carries its first job as the deck's own button; a second one floating over it would say it twice.
  "/command-center/today",
  // Results is read, not filled in: the mockup floats nothing over it.
  "/score-entry-results/results",
  "/portals/parent",
  "/portals/parent/learning",
  "/portals/parent/calendar",
  "/portals/parent/consents",
  "/portals/parent/prefs",
  "/portals/parent/sync",
  // The student mockup floats one only where there is something to do: handing work in,
  // asking a teacher, reporting a wrong detail, changing a password. Today, the subjects,
  // the timetable, the marks, the register, the calendar and the settings are read.
  "/portals/student",
  "/portals/student/today",
  "/portals/student/subjects",
  "/portals/student/timetable",
  "/portals/student/results",
  "/portals/student/attendance",
  "/portals/student/calendar",
  "/portals/student/notifications",
  "/portals/student/sync",
];

/**
 * The teacher's page head on a phone: no card, just the type — the module and the screen in green capitals, the screen's name, and one line
 * on what it is for. The mockup has no shortcut pills here: a shortcut is another segment, or a row on the page. The curved bar above it
 * already says where you are, and the primary action floats.
 */
function PhoneHead({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  const ui = useUiText();
  // The phone's copy rule: a description that only restates the title above it is dropped rather than wrapped onto three lines.
  const desc = tightFor(true, "head", description);
  return (
    <div className="px-[4px] pt-[6px] md:hidden">
      {eyebrow ? <p className="mb-[6px] text-[11px] font-extrabold uppercase tracking-[0.08em] text-[#12796A]">{ui(eyebrow)}</p> : null}
      <h1 className="text-pretty text-[23px] font-extrabold leading-[1.15] tracking-[-0.02em] text-[#0D2315]">{ui(title)}</h1>
      {desc ? <p className="mt-[6px] text-pretty text-[14px] leading-[1.5] text-[#5F6E65]">{desc}</p> : null}
    </div>
  );
}

/**
 * The ink header at the top of every tab: the module as its eyebrow, the tab
 * as its title, and at most two decisions — the one thing the page is for, and
 * the one place it most often leads. Anything further down the authored list
 * lives on the page itself, beside the rows it acts on.
 */
function ModuleHead({
  eyebrow,
  title,
  tag,
  tagTone,
  description,
  primary,
  launchers,
  openDrawer,
  floatPrimary,
}: {
  eyebrow: string;
  title: string;
  /** Where this one record stands, said beside its name as the mockup says it. */
  tag?: string;
  tagTone?: PanelTone;
  description: string;
  primary?: PanelAction;
  launchers?: PanelAction[];
  openDrawer: (spec: DrawerSpec) => void;
  /** When the primary floats on a phone, the header does not also carry it. */
  floatPrimary?: boolean;
}) {
  // Two decisions on the head card, never three. Where a page offers a primary, it keeps one
  // shortcut beside it; a page with no primary keeps two. Everything further down the authored list
  // lives on the page itself, next to the rows it acts on.
  const shortcuts = (launchers ?? []).slice(0, primary ? 1 : 2);
  const hasPhoneBar = useHasPhoneBar();
  const kind = usePhoneKind();
  const ui = useUiText();

  return (
    <>
    <section
      className={cn(
        "relative overflow-hidden rounded-[15px] bg-[#0D2315] px-[19px] py-[15px] shadow-[0_14px_30px_-24px_rgba(13,35,21,0.8)]",
        kind !== null && "max-md:hidden",
        // The phone mockups give the page head a card that sits *on* something:
        // a pale ledge shows above its shoulders, and the type steps up. The
        // ledge is drawn by the wrapper below, so this card just grows.
        hasPhoneBar && "max-md:rounded-[22px] max-md:px-[18px] max-md:py-[18px] max-md:shadow-[0_18px_30px_-22px_rgba(13,35,21,0.95)]",
      )}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute right-[-80px] top-[-132px] h-[336px] w-[336px] rounded-full border border-[rgba(95,214,180,0.12)]" />
        <div className="absolute right-[-18px] top-[-70px] h-[212px] w-[212px] rounded-full border border-[rgba(95,214,180,0.08)]" />
      </div>
      <div className="relative flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
        <div className="min-w-0 max-w-[620px]">
          <div className={cn("mb-[5px] flex items-center gap-[7px]", hasPhoneBar && "max-md:mb-[10px] max-md:gap-[8px]")}>
            {/* The mockup puts a module glyph in a 40px chip here. ModuleHead is
                not given one, and an empty circle says less than the dot does,
                so the dot simply grows a little on a phone. */}
            <span
              className={cn(
                "h-[4.5px] w-[4.5px] flex-none rounded-full bg-[#5FD6B4]",
                hasPhoneBar && "max-md:h-[6px] max-md:w-[6px]",
              )}
            />
            <span
              className={cn(
                "whitespace-nowrap text-[11px] font-bold uppercase tracking-[0.14em] text-white/50",
                hasPhoneBar && "max-md:overflow-hidden max-md:text-ellipsis max-md:text-[11px] max-md:tracking-[0.08em] max-md:text-white/74",
              )}
            >
              {ui(eyebrow)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-[9px] gap-y-[5px]">
            <h1
              className={cn(
                "text-pretty font-(family-name:--font-heading) text-[19px] font-extrabold leading-[1.15] tracking-[-0.024em] text-white",
                hasPhoneBar && "max-md:text-[20px] max-md:tracking-[-0.015em]",
              )}
            >
              {ui(title)}
            </h1>
            {/* The state, on the dark head: the tone carries in the dot, the word stays white, so a
                pale chip is never dropped onto a near-black card. */}
            {tag ? (
              <span className="inline-flex flex-none items-center gap-[5px] rounded-full border border-white/18 bg-white/10 px-[9px] py-[3px] text-[11px] font-bold uppercase tracking-[0.07em] text-white/82">
                <span aria-hidden className="h-[5px] w-[5px] flex-none rounded-full" style={{ background: toneOf(tagTone).fg }} />
                {ui(tag)}
              </span>
            ) : null}
          </div>
          <p
            className={cn(
              "mt-1 max-w-[560px] text-pretty text-[11px] leading-[1.45] text-white/60",
              hasPhoneBar && "max-md:mt-[6px] max-md:text-[13px] max-md:leading-[1.5] max-md:text-white/76",
            )}
          >
            {deskTrim("head", description)}
          </p>
        </div>
        {primary || shortcuts.length ? (
          <div className="flex min-w-0 flex-[0_1_auto] flex-wrap items-center justify-end gap-2">
            {shortcuts.map((act) => (
              <HeaderAction key={act.label} act={act} openDrawer={openDrawer} />
            ))}
            {/* On a phone with a bottom bar this action is the floating
                button instead, so it is not offered twice. */}
            {primary ? (
              <span className={hasPhoneBar && floatPrimary ? "hidden md:inline-flex" : "inline-flex"}>
                <HeaderAction act={primary} primary openDrawer={openDrawer} />
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
    </>
  );
}

/** What each "ask" says under its name on the student's phone. */
const ASK_SUB: Record<string, string> = { "Ask for more time": "Your teacher decides", "Ask about the work": "A question for a teacher", "Ask a teacher": "The answer comes in Messages" };

/**
 * The student's phone has no page header, so its shortcuts are tiles at the foot of the page, as the student mockup draws them: a round icon,
 * what it does, and one line on what happens next.
 */
function PhoneAsks({ launchers, openDrawer }: { launchers: PanelAction[]; openDrawer: (spec: DrawerSpec) => void }) {
  const blocked = useBlocked();
  return (
    <ul className="grid grid-cols-2 gap-[10px] md:hidden">
      {launchers.slice(0, 4).map((act) => {
        const Icon = /time/i.test(act.label) ? Clock : MessageCircle;
        return (
          <li key={act.label} className="min-w-0 [&:last-child:nth-child(odd)]:col-span-2">
            <button type="button" disabled={Boolean(blocked(act))} title={blocked(act) ?? undefined} onClick={() => (act.drawer ? openDrawer(act.drawer) : undefined)} className="disabled:cursor-not-allowed disabled:opacity-50 flex min-h-[86px] w-full items-start gap-[11px] rounded-[18px] bg-white p-[14px] text-left" style={{ boxShadow: "0 1px 2px rgba(13,35,21,0.05), 0 8px 22px -16px rgba(13,35,21,0.22)" }}>
              <span className="flex h-[40px] w-[40px] flex-none items-center justify-center rounded-full bg-[#EEF4F0] text-[#17604F]"><Icon className="h-[19px] w-[19px]" strokeWidth={2} /></span>
              <span className="min-w-0">
                <span className="block text-pretty text-[14px] font-bold leading-[1.3] text-[#0D2315]">{act.label}</span>
                {ASK_SUB[act.label] ? <span className="mt-[2px] block text-pretty text-[13px] leading-[1.4] text-[#6E7C74]">{ASK_SUB[act.label]}</span> : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * What the head cannot hold, plus what it holds but a phone never draws.
 *
 * The head keeps one shortcut beside a primary and two without one. Everything after that goes to
 * the panels. The ones the head does show are repeated for the phone alone, so every launcher a tab
 * offers is reachable at both widths without either showing it twice.
 */
export function spilled(launchers: PanelAction[] | undefined, primary?: PanelAction): PanelAction[] {
  const all = launchers ?? [];
  const onHead = all.slice(0, primary ? 1 : 2);
  /*
    A laptop's head card has room for two, so the rest spill onto the first panel's strip. A phone
    draws every one of them in the page's own quick-buttons row under the title instead, which is
    where the design puts them — so nothing spills there: the two the head would carry are not
    repeated, and the rest are marked for laptop width only (MO-023).
  */
  return all.slice(onHead.length).map((act) => ({ ...act, laptopOnly: true }));
}

/**
 * The page's own shortcuts, as a row of quick buttons under its title on a phone.
 *
 * The design draws these at the top of a page — "Send reminders" on Collections — and they were
 * reaching a phone only by spilling onto the first panel's strip, which on Collections is below
 * five stat tiles: 437px under the title, a screen and a half away (MO-023). A student's asks are
 * left out, because that portal draws its own row of them at the foot of the page.
 */
function PhoneQuickActions({ acts, openDrawer, kind, main }: { acts: PanelAction[]; openDrawer: (spec: DrawerSpec) => void; kind: string | null; main?: PanelAction }) {
  const blocked = useBlocked();
  const shown = (kind === "student" ? acts.filter((act) => !act.drawer) : acts)
    // Never what the floating button already says: a page that lists its own main action among its
    // shortcuts would otherwise offer it twice, a thumb's width apart.
    .filter((act) => act.label !== main?.label && !blocked(act));
  if (!shown.length) return null;
  return (
    <div className="-mx-4 flex gap-[8px] overflow-x-auto px-4 pb-[2px] md:hidden" style={{ scrollbarWidth: "none" }}>
      {shown.map((act) =>
        act.href ? (
          <Link key={act.label} href={act.href as Route} className={QUICK_ACTION} style={QUICK_ACTION_STYLE}>{act.label}</Link>
        ) : act.drawer ? (
          <button key={act.label} type="button" onClick={() => openDrawer(act.drawer!)} className={QUICK_ACTION} style={QUICK_ACTION_STYLE}>{act.label}</button>
        ) : null,
      )}
    </div>
  );
}

const QUICK_ACTION = "inline-flex min-h-[42px] flex-none items-center whitespace-nowrap rounded-full border px-[16px] text-[13px] font-bold";
const QUICK_ACTION_STYLE = { background: "#fff", borderColor: "#E4EDE8", color: "#0D2315" };

/**
 * One tab of a module: its header, its panels, and the drawer they share.
 *
 * The drawer lives here rather than inside the panels so that the header's
 * primary action opens the same surface a table row does — a decision reads
 * identically wherever it is reached from.
 */
export function ModuleWorkspace({
  eyebrow,
  title,
  tag,
  tagTone,
  description,
  primary,
  launchers,
  rows,
  back,
  floatPrimary,
  phoneEyebrow,
  phoneTitle,
  phoneDesc,
  phonePrimary,
  body,
  children,
}: {
  eyebrow: string;
  phoneTitle?: string;
  phoneDesc?: string;
  /** What the phone's floating button does, when that is not the header's primary. */
  phonePrimary?: PanelAction;
  /** The green line over the title on a teacher's phone, when it says more than the module's name. */
  phoneEyebrow?: string;
  title: string;
  /** Where this one record stands, beside its name. */
  tag?: string;
  tagTone?: PanelTone;
  description: string;
  primary?: PanelAction;
  launchers?: PanelAction[];
  rows: PanelRow[];
  /** A way back to the list this page was opened from. */
  back?: { label: string; href: string };
  /** Overrides the per-screen rule below, for a page that knows better. */
  floatPrimary?: boolean;
  /** Rendered between the header and the panels — the tab strip. */
  children?: React.ReactNode;
  /** A page's own content, drawn under the phone's page head — for a page that is not a list of panels. */
  body?: React.ReactNode;
}) {
  const [drawer, setDrawer] = useState<DrawerSpec | null>(null);
  const hasPhoneBar = useHasPhoneBar();
  const kind = usePhoneKind();
  const pathname = usePathname();
  const floats = floatPrimary ?? !PHONE_NO_FAB.includes(pathname.replace(/\/$/, ""));
  // A button in the phone's top bar can ask the page to do what its own main action does: the calendar's "add to my phone".
  const router = useRouter();
  const mainAction = phonePrimary ?? primary;
  useEffect(() => {
    const run = () => {
      if (mainAction?.drawer) setDrawer(mainAction.drawer);
      else if (mainAction?.href) router.push(mainAction.href as Route);
    };
    window.addEventListener("fr:bar-main", run);
    return () => window.removeEventListener("fr:bar-main", run);
  }, [mainAction, router]);

  /**
   * A shortcut that opens this page's own form, rather than the page and nothing else.
   *
   * "Ask a teacher", "Explain this absence", "Report an absence today" are one action each, but a
   * shortcut can only be a link — so each of them landed on a list with the form still to be found
   * and opened (MO-016). A link may now name the action it means: `?do=ask-a-teacher` matches a
   * launcher or the primary by its own label, and opens it as the page arrives. A name that
   * matches nothing does nothing, so a link that outlives its action still opens the page.
   *
   * Read once, as the page opens.
   */
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("do")?.trim();
    if (!wanted) return;
    const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const hit = [...(launchers ?? []), primary, phonePrimary].find((act) => act && slug(act.label) === wanted);
    if (hit?.drawer) setDrawer(hit.drawer);
    else if (hit?.href) router.push(hit.href as Route);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * What this page can do, offered in the phone's More sheet as well as its own header.
   *
   * The sheet is a sibling of the page, not a child, so it cannot reach a launcher's drawer
   * directly: the page publishes the labels and runs whichever one comes back by index. The
   * action itself stays here, where it was declared.
   */
  const shortcuts = useMemo(() => launchers ?? [], [launchers]);
  useEffect(() => {
    const announce = () => window.dispatchEvent(new CustomEvent("fr:page-acts", { detail: shortcuts.map((act) => act.label) }));
    const run = (event: Event) => {
      const act = shortcuts[(event as CustomEvent<number>).detail];
      if (!act) return;
      if (act.drawer) setDrawer(act.drawer);
      else if (act.href) router.push(act.href as Route);
    };
    announce();
    window.addEventListener("fr:page-acts-ask", announce);
    window.addEventListener("fr:page-act", run);
    return () => {
      window.removeEventListener("fr:page-acts-ask", announce);
      window.removeEventListener("fr:page-act", run);
      window.dispatchEvent(new CustomEvent("fr:page-acts", { detail: [] }));
    };
    // The labels are what the sheet shows; a change of page replaces them.
  }, [shortcuts, router]);

  return (
    <div className={cn("grid min-w-0 gap-[14px]", hasPhoneBar && floats && (phonePrimary ?? primary) && "max-md:flex max-md:min-h-full max-md:flex-col")}>
      <ModuleDrawer spec={drawer} onClose={() => setDrawer(null)} />

      {/* The way back, as the mockup draws it: a pill above the page head, not a line of link text.
          It is the one control on a record page that is pressed without reading, so it is given
          the shape of a button and a target a thumb can hit. */}
      {back ? (
        <Link
          href={back.href as Route}
          className="inline-flex w-fit items-center gap-[7px] rounded-full border border-[#DEE8E2] bg-white py-[7px] pl-[11px] pr-[13px] text-[12px] font-semibold text-[#2A3B31] transition-colors hover:border-[#C6DCD0] hover:bg-[#EAF3EE] max-md:min-h-[40px]"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
          {back.label}
        </Link>
      ) : null}

      {/* On a phone the mockup sets the head card on a pale ledge, so it reads
          as the top of a stack rather than a block dropped on the page. */}
      {/* `min-w-0`: a grid item defaults to min-width:auto, so without it this
          wrapper sizes to its content and pushes the head past the screen. */}
      <div className={hasPhoneBar && kind === null ? "relative min-w-0 max-md:pt-[10px]" : "min-w-0"}>
        {hasPhoneBar && kind === null ? (
          <span
            aria-hidden
            className="pointer-events-none absolute left-[22px] right-[22px] top-0 hidden h-[44px] rounded-[18px] max-md:block"
            style={{ background: "#CFE5DA" }}
          />
        ) : null}
        <ModuleHead
          eyebrow={eyebrow}
          title={title}
          tag={tag}
          tagTone={tagTone}
          description={description}
          primary={primary}
          launchers={launchers}
          openDrawer={setDrawer}
          floatPrimary={floats}
        />
      </div>

      {children}

      {/* The teacher's phone puts the segments first and the screen's name under them, as its mockup does. */}
      {kind !== null && !PHONE_NO_HEAD.includes(pathname.replace(/\/$/, "")) ? <PhoneHead eyebrow={phoneEyebrow ?? eyebrow} title={phoneTitle ?? title} description={phoneDesc ?? description} /> : null}
      {kind !== null && launchers?.length ? <PhoneQuickActions acts={launchers} openDrawer={setDrawer} kind={kind} main={floats ? mainAction : undefined} /> : null}

      {body}

      {/* Two decisions on the head card, never three; the rest land on the first panel's strip. On a
          phone the head card is not drawn at all, so the two it holds are repeated there and hidden
          again at a laptop's width — otherwise a page reached only from the head has no way in. */}
      <PanelRowsWithDrawer rows={rows} openDrawer={setDrawer} spill={spilled(launchers, primary)} />

      {kind === "student" && launchers?.some((act) => act.drawer) ? <PhoneAsks launchers={launchers.filter((act) => act.drawer)} openDrawer={setDrawer} /> : null}

      {hasPhoneBar && floats && (phonePrimary ?? primary) ? <MobileFab act={(phonePrimary ?? primary)!} openDrawer={setDrawer} /> : null}
    </div>
  );
}
