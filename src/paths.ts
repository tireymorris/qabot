import { resolve } from "node:path";

/** qabot's own checkout. Specs written beneath it resolve `@playwright/test` from its node_modules. */
export const ROOT = resolve(import.meta.dir, "..");
export const DATA_DIR = process.env.QABOT_DATA_DIR ?? resolve(ROOT, ".qabot");
// Always under ROOT so generated specs can import `@playwright/test`.
export const WORK_DIR = resolve(ROOT, ".qabot/work");
export const BIN_DIR = resolve(ROOT, "node_modules/.bin");
export const REPORTER = resolve(ROOT, "src/runner/reporter.cjs");

/** PATH for child processes, with `playwright` and `playwright-cli` from qabot first. */
export const childPath = () => `${BIN_DIR}:${process.env.PATH ?? ""}`;
/** Batch runs swap specs' `@playwright/test` import for this, which also records extra windows. */
export const FIXTURES = resolve(ROOT, "src/runner/fixtures.ts");
