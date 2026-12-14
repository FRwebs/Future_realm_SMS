import { canOpenHref } from "@/lib/modules/link-access";

const held = (...keys: string[]) => new Set(keys);

describe("whether a person is offered a link", () => {
  it("offers a link to a tab they may view, and withholds one to a tab they may not", () => {
    const librarian = held("command-center.today.view", "attendance.register.view");
    expect(canOpenHref(librarian, "/attendance/register")).toBe(true);
    expect(canOpenHref(librarian, "/fee-management/collections")).toBe(false);
    expect(canOpenHref(librarian, "/attendance/mark")).toBe(false);
  });

  it("reads a module's own address as any tab of it, and ignores a query or a fragment", () => {
    const person = held("report-cards.remarks.view");
    expect(canOpenHref(person, "/report-cards")).toBe(true);
    expect(canOpenHref(person, "/report-cards/remarks?arm=1#top")).toBe(true);
    expect(canOpenHref(person, "/fee-management")).toBe(false);
  });

  it("does not hold a family, or an address that is not a module page, to the school's grid", () => {
    expect(canOpenHref(null, "/fee-management/collections")).toBe(true);
    expect(canOpenHref(held(), "/portals/parent/fees")).toBe(true);
    expect(canOpenHref(held(), "/account/security")).toBe(true);
  });
});
