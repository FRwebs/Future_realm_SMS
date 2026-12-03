// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";

import { RetryWhenAwake } from "@/components/layout/retry-when-awake";

const refresh = vi.hoisted(() => vi.fn());
const wake = vi.hoisted(() => vi.fn());
// Next hands back the same router every render, so the stand-in does too.
const router = vi.hoisted(() => ({ refresh }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/subscription-billing/plan" }));
vi.mock("@/lib/api/wake", () => ({ wakeApi: wake }));

/** A page that failed while the service slept reads itself again once it wakes — once, so a page failing for another reason cannot loop. */
describe("a page waiting for the service", () => {
  beforeEach(() => {
    refresh.mockClear();
    wake.mockReset();
    window.sessionStorage.clear();
  });

  it("asks afresh, then reads itself again once the service answers", async () => {
    wake.mockResolvedValue("ready");
    render(<RetryWhenAwake />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(wake).toHaveBeenCalledWith({ fresh: true });
  });

  it("says it is waiting while the service has not answered", () => {
    wake.mockReturnValue(new Promise(() => {}));
    render(<RetryWhenAwake />);
    expect(screen.getByRole("status")).toHaveTextContent("This page will load by itself");
  });

  it("does not reload a second time straight after", async () => {
    wake.mockResolvedValue("ready");
    const first = render(<RetryWhenAwake />);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    first.unmount();
    render(<RetryWhenAwake />);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("leaves the page alone when the service cannot be reached", async () => {
    wake.mockResolvedValue("unreachable");
    render(<RetryWhenAwake />);
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(refresh).not.toHaveBeenCalled();
  });
});
