import { describe, expect, it } from "vitest";

import {
  connectEdits,
  connectSlots,
  disconnectEdits,
  newStep,
  newStepId,
  placeIn,
  readFlow,
  sqlNames,
  upstream,
  valueOptions,
  valuesOf,
  wouldCircle,
} from "./flow-model";

const flow = readFlow({
  schema: 1,
  name: "Reissue",
  inputs: { month: { type: "string", label: "Month", required: true } },
  steps: [
    { id: "failed", type: "query", name: "Failed", connection: "pg", sql: "select 1" },
    { id: "render", type: "command", needs: ["failed"], program: "uv", output: "json" },
    { id: "check", type: "confirm", needs: ["render"], message: "ok?" },
    {
      id: "mark",
      type: "query",
      needs: ["check"],
      access: "write",
      connection: "pg",
      sql: "update t set p = :path where id = :id",
      batch: "${steps.render.json.files}",
      params: { path: "${item.path}" },
    },
  ],
})!;
const step = (id: string) => flow.steps.find((s) => s.id === id)!;

describe("reading a flow", () => {
  it("names steps, marks writes and survives a broken shape", () => {
    expect(flow.steps.map((s) => [s.title, s.kind, s.writes])).toEqual([
      ["Failed", "query", false],
      ["render", "command", false],
      ["check", "confirm", false],
      ["mark", "query", true],
    ]);
    expect(readFlow(null)).toBeUndefined();
    expect(readFlow({ name: 3, steps: [1, { id: "a", type: "later" }] })?.steps).toHaveLength(1);
  });

  it("offers only values that exist before the step", () => {
    const texts = (id: string) => valueOptions(flow, id).map((o) => o.text);
    expect(texts("failed")).toEqual(["${inputs.month}"]);
    expect(texts("render")).toEqual([
      "${inputs.month}",
      "${steps.failed.rows}",
      "${steps.failed.row_count}",
    ]);
    // 칸의 이름은 이미 적힌 것에서 온다.
    expect(texts("mark")).toContain("${steps.render.json.files}");
    expect(valueOptions(flow, "mark", { fields: ["id"] })[0]?.text).toBe("${item.id}");
  });

  it("finds the names in SQL, not in text, comments or casts", () => {
    expect(
      sqlNames(`select ':no', "a:no", x::text -- :no
        /* :no */ from t where a = :month and b = :id or c = :month`),
    ).toEqual(["month", "id"]);
  });

  it("reads a value only when the text is that value alone", () => {
    expect(placeIn("${inputs.month}")).toBe("inputs.month");
    expect(placeIn("a ${inputs.month}")).toBeUndefined();
    expect(placeIn("${a}${b}")).toBeUndefined();
  });
});

describe("connecting steps", () => {
  it("does not connect back", () => {
    expect([...upstream(flow.steps, "mark")].sort()).toEqual(["check", "failed", "render"]);
    expect(wouldCircle(flow.steps, "mark", "failed")).toBe(true);
    expect(wouldCircle(flow.steps, "failed", "failed")).toBe(true);
    expect(wouldCircle(flow.steps, "failed", "mark")).toBe(false);
  });

  it("puts the value where it was asked and keeps what was there", () => {
    const [rows] = valuesOf(flow, step("failed"));
    expect(connectSlots(step("render"), rows).map((s) => s.kind)).toEqual(["stdin", "arg"]);
    expect(connectSlots(step("mark"), rows)).toEqual([
      { kind: "batch" },
      { kind: "param", name: "path" },
      { kind: "param", name: "id" },
    ]);
    expect(connectEdits("failed", step("mark"), rows, { kind: "param", name: "id" })).toEqual([
      { op: "set", step: "mark", path: ["needs"], value: ["check", "failed"] },
      { op: "set", step: "mark", path: ["params", "id"], value: "${steps.failed.rows}" },
    ]);
    // 이미 이어진 단계면 차례는 그대로다.
    expect(connectEdits("failed", step("render"), rows, { kind: "stdin" })).toHaveLength(1);
    expect(connectEdits("failed", step("check"), undefined, { kind: "order" })).toHaveLength(1);
  });

  it("never offers the SQL text as a place for a value", () => {
    for (const value of [...valuesOf(flow, step("failed")), ...valuesOf(flow, step("render"))])
      for (const slot of connectSlots(step("mark"), value))
        for (const edit of connectEdits("failed", step("mark"), value, slot))
          expect(edit.op === "set" && edit.path[0]).not.toBe("sql");
  });

  it("cuts a line and leaves the value to be fixed", () => {
    expect(disconnectEdits("check", step("mark"))).toEqual([
      { op: "set", step: "mark", path: ["needs"], value: null },
    ]);
  });
});

describe("new steps", () => {
  it("gets a free id that a value can name", () => {
    expect(newStepId(flow.steps, "check")).toBe("check-2");
    expect(newStepId(flow.steps, "실패한 청구서")).toBe("step");
    expect(newStepId(flow.steps, "9 lives")).toBe("lives");
    expect(newStep(flow, { kind: "saved", query: "failed", name: "x" }, "Failed")).toMatchObject({
      id: "failed-2",
      query: "failed",
    });
  });
});
