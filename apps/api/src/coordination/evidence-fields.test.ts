import type { CoordinationNode } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { fieldsOf } from "./evidence-fields.js";

const node: CoordinationNode = {
  key: "A",
  title: "Count stock",
  role: "analyst",
  needs: [],
  output: "stock",
  fields: [
    { key: "quantity", type: "number", unit: "items" },
    { key: "sku", type: "string" },
    { key: "verified", type: "boolean" },
  ],
};
const values = { quantity: 9, sku: "chair-01", verified: true };
const fenced = (language: string) =>
  `\x60\x60\x60${language}\n${JSON.stringify(values, null, 2)}\n\x60\x60\x60`;

describe("fieldsOf", () => {
  it("reads a whole JSON object reply", () => {
    expect(fieldsOf(node, ` \n${JSON.stringify(values)}\n `)).toEqual(values);
  });

  it("reads a reply that is one fenced block, with or without a language", () => {
    expect(fieldsOf(node, fenced("json"))).toEqual(values);
    expect(fieldsOf(node, fenced(""))).toEqual(values);
  });

  it("reads the single object embedded in Chinese explanatory prose", () => {
    const prose = `库存核对完成，结果如下：\n\n${fenced("json")}\n\n以上数量来自库存系统。`;
    expect(fieldsOf(node, prose)).toEqual(values);
    expect(fieldsOf(node, `统计结果：\n${fenced("")}\n请复核。`)).toEqual(values);
  });

  it("keeps declared values only and drops unknown or wrongly typed keys", () => {
    const text = JSON.stringify({
      ...values,
      quantity: "9",
      extra: "ignored",
      nested: { sku: "chair-02" },
    });
    expect(fieldsOf(node, text)).toEqual({ sku: "chair-01", verified: true });
  });

  it.each([
    ["a JSON array", `[\n${JSON.stringify(values)}\n]`],
    ["a bare string", '"done"'],
    ["a bare number", "9"],
    ["invalid JSON", "{quantity: 9}"],
    ["prose without a code block", "库存结果为 9，请查收。"],
    ["an embedded array", `结果如下：\n\x60\x60\x60json\n[]\n\x60\x60\x60`],
    ["two embedded objects", `第一版：\n${fenced("json")}\n\n第二版：\n${fenced("json")}`],
  ])("returns undefined for %s", (_label, text) => {
    expect(fieldsOf(node, text)).toBeUndefined();
  });

  it("returns undefined when the node declares no fields", () => {
    expect(fieldsOf({ ...node, fields: undefined }, JSON.stringify(values))).toBeUndefined();
    expect(fieldsOf({ ...node, fields: [] }, JSON.stringify(values))).toBeUndefined();
  });
});
