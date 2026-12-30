/**
 * Whether following a link would take the person off the page they are on, and so away from anything typed
 * into it and not yet saved.
 *
 * On a phone every way out already asked: the bottom tabs, the bar's arrow and the phone's own Back all go
 * through the history guard (MO-036). On a laptop there is no such arrow — a teacher leaves a half-marked
 * register by clicking the rail, the header, a breadcrumb or a "Back to …" pill, none of which touch history
 * until the navigation has already happened, so the marks went with no question asked (ST-055).
 *
 * A link that stays where it is — a hash on this page, or the page the person is already on — loses nothing
 * and is never worth a question. Neither is one that opens elsewhere: a new tab, a download, or another site.
 */
export function leavesThePage(
  link: { href: string; target?: string | null; download?: boolean },
  here: { origin: string; pathname: string; search: string },
): boolean {
  if (link.download) return false;
  if (link.target && link.target !== "" && link.target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(link.href, `${here.origin}${here.pathname}${here.search}`);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.origin !== here.origin) return false;
  return `${url.pathname}${url.search}` !== `${here.pathname}${here.search}`;
}

/** Whether a click is the plain left-click that follows a link, rather than one that opens it beside. */
export function plainClick(event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;
}
