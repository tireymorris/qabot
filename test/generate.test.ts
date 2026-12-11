import { describe, expect, it } from "bun:test";
import { fileUnderPlan, parsePlan, sliceFlows, type PlannedFlow } from "../src/generate.ts";

const flow = (category: string, name: string): PlannedFlow => ({ category, name, description: "", steps: [] });

describe("parsePlan", () => {
  it("normalises names and categories and drops duplicates", () => {
    const plan = parsePlan(
      JSON.stringify({
        setup: "log in as qa",
        flows: [
          { category: "Builder / Branding", name: "Change Logo", description: "d", steps: ["a"] },
          { category: "builder/branding", name: "change-logo" },
          { category: "", name: "home" },
        ],
      }),
    );
    expect(plan.setup).toBe("log in as qa");
    expect(plan.flows.map((f) => `${f.category}/${f.name}`)).toEqual(["builder/branding/change-logo", "uncategorized/home"]);
  });

  it("keeps only covered entries that name a real existing test", () => {
    const plan = parsePlan(
      JSON.stringify({ flows: [{ category: "a", name: "new" }], covered: ["Shop/Cart/Cart Loads", "shop/ghost", "a/new"] }),
      new Set(["shop/cart/cart-loads", "a/new"]),
    );
    expect(plan.covered).toEqual(["shop/cart/cart-loads"]);
  });

  it("accepts a plan where everything is already covered", () => {
    const plan = parsePlan('{"flows": [], "covered": ["a/b"]}', new Set(["a/b"]));
    expect(plan.flows).toEqual([]);
  });

  it("rejects a plan with no flows", () => {
    expect(() => parsePlan('{"flows": []}')).toThrow("no flows");
    expect(() => parsePlan('{"setup": "x"}')).toThrow("flows array");
  });
});

describe("sliceFlows", () => {
  it("keeps categories together and caps slice size", () => {
    const flows = [flow("a", "1"), flow("b", "1"), flow("a", "2"), flow("a", "3")];
    const slices = sliceFlows(flows, 2).map((s) => s.map((f) => `${f.category}/${f.name}`));
    expect(slices).toEqual([["a/1", "a/2"], ["a/3"], ["b/1"]]);
  });
});

describe("fileUnderPlan", () => {
  const spec = (category: string, name: string) => ({ category, name, description: "", code: "" });
  const flows = [flow("todos/add", "add-todos"), flow("todos/delete", "delete-todos")];

  it("moves a spec written to the wrong folder under its planned flow", () => {
    expect(fileUnderPlan([spec("todos", "add-todos")], flows).map((s) => s.category)).toEqual(["todos/add"]);
  });

  it("leaves correctly filed and unplanned specs alone", () => {
    const specs = [spec("todos/delete", "delete-todos"), spec("misc", "extra-check")];
    expect(fileUnderPlan(specs, flows)).toEqual(specs);
  });

  it("leaves a spec alone when its name matches more than one planned flow", () => {
    const twice = [flow("a", "smoke"), flow("b", "smoke")];
    expect(fileUnderPlan([spec("c", "smoke")], twice)[0]!.category).toBe("c");
  });
});
