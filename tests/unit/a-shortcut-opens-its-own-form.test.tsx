// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";

import { ModuleWorkspace } from "@/components/modules/module-workspace";

/**
 * A shortcut can only be a link, so "Ask a teacher", "Explain an absence" and "Report an absence
 * today" each landed on a list with the form still to be found and opened — and "Ask for more
 * time" lost what it was about on the way (MO-016).
 *
 * A link may now name the action it means. The name is matched against the page's own launchers
 * and its primary, by their labels, so a link that outlives its action opens the page and nothing
 * worse.
 */
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/portals/student/messages",
  useRouter: () => ({ push, prefetch: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const at = (search: string) => {
  window.history.replaceState({}, "", `/portals/student/messages${search}`);
};

const page = () =>
  render(
    <ModuleWorkspace
      eyebrow="Inbox"
      title="Messages"
      description="Messages from your teachers."
      primary={{ label: "Ask a teacher", drawer: { title: "Your question for a teacher", mode: "form", sub: "It goes to them as an in-app message.", fields: [] } }}
      launchers={[{ label: "Mark all as read", drawer: { title: "Mark everything as read", mode: "commit", sub: "Nothing is deleted." } }]}
      rows={[]}
    />,
  );

// The drawer is its own piece of the page, fetched a moment after the page itself — so every
// assertion about it waits. jsdom also has no scrolling, and the drawer scrolls itself to the top.
beforeAll(() => {
  Element.prototype.scrollTo = Element.prototype.scrollTo ?? function () {};
});

beforeEach(() => {
  push.mockClear();
});

describe("a shortcut that names its action", () => {
  it("opens the page's own form as the page arrives", async () => {
    at("?do=ask-a-teacher");
    page();
    expect(await screen.findByText("Your question for a teacher")).toBeInTheDocument();
  });

  it("opens a launcher by its name too", async () => {
    at("?do=mark-all-as-read");
    page();
    expect(await screen.findByText("Nothing is deleted.")).toBeInTheDocument();
  });

  it("opens nothing when the link names no action", async () => {
    at("");
    page();
    await expect(screen.findByText("Your question for a teacher", {}, { timeout: 250 })).rejects.toThrow();
  });

  it("opens the page, and nothing worse, when the name matches nothing", async () => {
    at("?do=something-that-went-away");
    page();
    await expect(screen.findByText("Your question for a teacher", {}, { timeout: 250 })).rejects.toThrow();
    expect(push).not.toHaveBeenCalled();
  });
});
