import { describe, expect, it } from "bun:test";
import { fuzzyMatch, scriptNeighbors } from "../src/components/views.tsx";
import type { Script } from "../src/db.ts";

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

describe("scriptNeighbors", () => {
  const scripts = [{ id: 7 }, { id: 3 }, { id: 9 }] as Script[];

  it("finds the scripts either side in list order", () => {
    expect(scriptNeighbors(scripts, 3)).toEqual({ prev: scripts[0]!, next: scripts[2]!, position: 2, total: 3 });
  });

  it("has no previous for the first or next for the last", () => {
    expect(scriptNeighbors(scripts, 7).prev).toBeNull();
    expect(scriptNeighbors(scripts, 9).next).toBeNull();
  });
});
