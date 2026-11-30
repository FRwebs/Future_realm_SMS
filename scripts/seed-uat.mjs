// Fills the UAT database with the demo school and its accounts (see SEEDED_ACCOUNTS.md).
//
//   UAT_DATABASE_URL=<External Database URL of futurerealm-uat-db> npm run seed:uat
//
// The seed empties the tables it fills, so this refuses any database that is not plainly the UAT one: the database name must contain
// "uat". Production's database is not named that, and cannot be reached by mistake from DATABASE_URL — only UAT_DATABASE_URL is read.
import { spawnSync } from "node:child_process";

const url = process.env.UAT_DATABASE_URL;
if (!url) {
  console.error("Set UAT_DATABASE_URL to the UAT database's External Database URL.");
  process.exit(1);
}

let name = "";
try {
  name = new URL(url).pathname.replace(/^\//, "");
} catch {
  console.error("UAT_DATABASE_URL is not a database address.");
  process.exit(1);
}
if (!/uat/i.test(name)) {
  console.error(`Refusing: the database is called "${name}", not a UAT one. The seed empties tables, so it only runs against a database whose name contains "uat".`);
  process.exit(1);
}

const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url };
for (const args of [["prisma", "migrate", "deploy"], ["tsx", "prisma/seed.ts"]]) {
  const run = spawnSync("npx", args, { stdio: "inherit", env });
  if (run.status !== 0) process.exit(run.status ?? 1);
}
console.log(`UAT database "${name}" is migrated and seeded. Sign in with any account in SEEDED_ACCOUNTS.md.`);
