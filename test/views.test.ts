import { describe, expect, it } from "bun:test";
import { fuzzyMatch } from "../src/components/views.tsx";

describe("fuzzyMatch", () => {
  it("matches characters in order, ignoring case and gaps", () => {
    expect(fuzzyMatch("lgn", "auth Login flow")).toBe(true);
    expect(fuzzyMatch("AUTH log", "auth login flow")).toBe(true);
    expect(fuzzyMatch("", "anything")).toBe(true);
  });

  it("rejects out-of-order or missing characters", () => {
    expect(fuzzyMatch("ngl", "login")).toBe(false);
    expect(fuzzyMatch("loginx", "login")).toBe(false);
  });

  it("still works after being serialized into the browser script", () => {
    const revived = new Function(`return ${fuzzyMatch.toString()}`)() as typeof fuzzyMatch;
    expect(revived("stg", "settings")).toBe(true);
    expect(revived("gts", "settings")).toBe(false);
  });
});
