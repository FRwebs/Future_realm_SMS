import { createHash, randomBytes } from "crypto";

import { describe, expect, it } from "vitest";

import { seal, unseal } from "../../backend/src/modules/migration/migration-records.service";

describe("migration source files", () => {
  const key = createHash("sha256").update("a test key").digest();
  const file = Buffer.from("First name,Surname\nAda,Obi\n");

  it("come back exactly as they went in, and are not readable while stored", () => {
    const sealed = seal(file, key);
    expect(sealed.includes(Buffer.from("Ada"))).toBe(false);
    expect(unseal(sealed, key).equals(file)).toBe(true);
  });

  it("are refused when altered or opened with another key", () => {
    const sealed = seal(file, key);
    const altered = Buffer.from(sealed);
    altered[altered.length - 1] ^= 1;
    expect(() => unseal(altered, key)).toThrow();
    expect(() => unseal(sealed, randomBytes(32))).toThrow();
  });
});
