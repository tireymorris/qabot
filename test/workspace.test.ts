import { describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanCategory, collectSpecs, describeSpec } from "../src/runner/workspace.ts";

describe("workspace", () => {
  it("slugs category paths but keeps folders", () => {
    expect(cleanCategory("Auth / Sign In")).toBe("auth/sign-in");
    expect(cleanCategory("")).toBe("uncategorized");
  });

  it("describes a spec from its flow header, falling back to the test title", () => {
    expect(describeSpec("// flow: User logs in\ntest('x', () => {})")).toBe("User logs in");
    expect(describeSpec("test('adds a todo', async () => {})")).toBe("adds a todo");
  });

  it("collects specs with folder categories, skipping results and hidden dirs", () => {
    const dir = mkdtempSync(join(tmpdir(), "qabot-"));
    mkdirSync(join(dir, "auth/oauth"), { recursive: true });
    mkdirSync(join(dir, "test-results"));
    mkdirSync(join(dir, ".playwright-cli"));
    writeFileSync(join(dir, "auth/oauth/Google Login.spec.ts"), "// flow: google\n");
    writeFileSync(join(dir, "root.spec.ts"), "test('r', () => {})");
    writeFileSync(join(dir, "test-results/x.spec.ts"), "");
    writeFileSync(join(dir, ".playwright-cli/y.spec.ts"), "");
    const found = collectSpecs(dir).sort((a, b) => a.name.localeCompare(b.name));
    expect(found.map((f) => [f.category, f.name, f.description])).toEqual([
      ["auth/oauth", "google-login", "google"],
      ["uncategorized", "root", "r"],
    ]);
  });
});
