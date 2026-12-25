import { describe, expect, it } from "vitest";
import { modelSeries } from "./parts";

const s = (...ids: (string | null)[]) => ids.map((id) => ({ key: id ?? "other", id, label: id ?? "Other models" }));
const colors = (...ids: (string | null)[]) => Object.fromEntries(modelSeries(s(...ids)).map((x) => [x.key, x.color]));

describe("model colours", () => {
  it("stay with the model when the order changes", () => {
    const month = colors("opus", "fable", "sonnet", null);
    const day = colors("fable", "sonnet", "opus", null);
    expect(day).toEqual(month);
  });

  it("are never shared by two models in one chart", () => {
    colors("a", "b", "c");
    const chart = colors("a", "opus", "d", "e", "fable", null);
    expect(new Set(Object.values(chart)).size).toBe(6);
  });
});
