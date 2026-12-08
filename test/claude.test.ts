import { describe, expect, it } from "bun:test";
import { describeResult } from "../src/claude.ts";

describe("describeResult", () => {
  it("reports duration, turns and token counts without any cost", () => {
    const text = describeResult({
      duration_ms: 943_400,
      num_turns: 42,
      total_cost_usd: 8.18,
      usage: { input_tokens: 1_200, cache_creation_input_tokens: 48_800, cache_read_input_tokens: 1_150_000, output_tokens: 35_400 },
    } as Parameters<typeof describeResult>[0]);
    expect(text).toBe("finished in 15m 43s · 42 turns · 1.2M tokens in (1.1M cached) · 35k out");
    expect(text).not.toContain("$");
  });

  it("copes with missing usage", () => {
    expect(describeResult({ duration_ms: 4_000, num_turns: 1 })).toBe("finished in 4s · 1 turn");
  });
});
