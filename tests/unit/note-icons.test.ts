import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(dir, entry.name)] : []));

/**
 * A note's `icon` is the path of its drawing. A word ("check", "info") is handed to the browser as a path, which logs "Expected moveto path
 * command" on every view of the page — the console error SA-054 reported and a first pass only moved from one page to another.
 */
describe("the icons of note panels", () => {
  it("are all drawn paths, never a name", () => {
    const wrong: string[] = [];
    for (const file of [...sources("src/lib/modules"), ...sources("src/components/modules")]) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/type: "note"/g)) {
        const icon = source.slice(match.index, match.index + 500).match(/\bicon:\s*"([^"]*)"/)?.[1];
        if (icon !== undefined && !/^[Mm]\s*-?\d/.test(icon)) wrong.push(`${file}: icon "${icon}"`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
