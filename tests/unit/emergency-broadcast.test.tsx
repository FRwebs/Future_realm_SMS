// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmergencyBroadcast } from "@/components/forms/emergency-broadcast";
import * as submit from "@/lib/modules/submit";

const outcome = (sent: boolean) => ({
  families: 3, reached: 2, unreached: ["Ngozi Eze"], smsNaira: 3.8, sent,
  channels: [{ channel: "SMS", label: "SMS", reach: 2, left: 1, credits: 2, balance: 100, short: false }],
  ...(sent ? { results: [{ label: "SMS", reach: 2, failed: null }] } : {}),
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the emergency broadcast", () => {
  it("counts first, and sends only on the second press", async () => {
    const send = vi.spyOn(submit, "sendJsonForData").mockImplementation(async (_url, _method, body) => outcome((body as { confirm: boolean }).confirm));
    render(<EmergencyBroadcast />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "School closes early today." } });
    fireEvent.click(screen.getByRole("button", { name: "Check who it reaches" }));
    await waitFor(() => expect(screen.getByText("2 of 3 families can be reached")).toBeTruthy());
    expect(send.mock.calls[0]![2]).toEqual({ body: "School closes early today.", confirm: false });
    fireEvent.click(screen.getByRole("button", { name: "Send to 2 families now" }));
    await waitFor(() => expect(screen.getByText("Sent to 2 of 3 families")).toBeTruthy());
    expect(send.mock.calls[1]![2]).toEqual({ body: "School closes early today.", confirm: true });
  });
});
