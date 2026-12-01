import { STAND_IN_CODE, isStandInCode, newVerificationCode } from "@/lib/auth/verification-code";

describe("confirmation codes", () => {
  const saved = { host: process.env.SMTP_HOST, port: process.env.SMTP_PORT };
  afterEach(() => {
    if (saved.host === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = saved.host;
    if (saved.port === undefined) delete process.env.SMTP_PORT; else process.env.SMTP_PORT = saved.port;
  });

  it("is 1111 while no mail server is connected, because nothing could deliver a random one", () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    expect(STAND_IN_CODE).toBe("1111");
    expect(newVerificationCode(6)).toBe("1111");
  });

  it("is random and the full length once mail is connected", () => {
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_PORT = "587";
    const codes = new Set(Array.from({ length: 20 }, () => newVerificationCode(6)));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(1);
  });

  it("accepts four ones or six while no mail server is connected, and neither once one is", () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    expect(isStandInCode("1111")).toBe(true);
    expect(isStandInCode(" 111111 ")).toBe(true);
    expect(isStandInCode("1112")).toBe(false);
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_PORT = "587";
    expect(isStandInCode("1111")).toBe(false);
    expect(isStandInCode("111111")).toBe(false);
  });
});
