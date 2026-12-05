import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("the app's fonts", () => {
  it("has a file in public for every face it declares", () => {
    const files = [...read("src/styles/fonts.css").matchAll(/url\("(\/fonts\/[^"]+)"\)/g)].map((found) => found[1]);
    expect(files).toHaveLength(12);
    for (const file of files) expect(existsSync(`public${file}`), file).toBe(true);
  });

  it("asks no other company's server for them", () => {
    for (const path of ["src/app/globals.css", "src/styles/fonts.css", "src/proxy.ts", "public/sw.js"]) {
      expect(read(path), path).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    }
  });

  it("lets a signed-out visitor fetch them", () => {
    expect(read("src/proxy.ts")).toContain("|fonts/).*)");
  });
});
