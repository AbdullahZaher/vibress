import { describe, expect, it } from "vitest";
import { VisualBuilderUpdateV1Schema } from "../visual-builder";

const ir = { irVersion: 1, studioDocumentVersion: 1, appId: "crm", forms: [], pages: [
  { id: "p", route: "/ar", locale: "ar", dir: "rtl", developerOwned: false, bindings: ["crm.list"] },
] };

describe("Visual Builder v1 runtime input contract", () => {
  it("accepts existing v1 creation and preserves extension metadata", () => {
    const parsed = VisualBuilderUpdateV1Schema.parse({ ir: { ...ir, futureMetadata: { x: 1 } } });
    expect(parsed.ir.futureMetadata).toEqual({ x: 1 });
  });
  it.each([-1, 1.5, "1", null, 2147483648])("rejects malformed epoch %s", (expectedEpoch) => {
    expect(VisualBuilderUpdateV1Schema.safeParse({ ir, expectedEpoch }).success).toBe(false);
  });
  it("rejects malformed nested IR and duplicate IDs", () => {
    for (const bad of [null, { ...ir, forms: null }, { ...ir, pages: [null] }, { ...ir, pages: [...ir.pages, ...ir.pages] },
      { ...ir, studioDocumentVersion: 2 }, { ...ir, actions: [{ id: "a", requiredPermission: 7 }] }]) {
      expect(VisualBuilderUpdateV1Schema.safeParse({ ir: bad }).success).toBe(false);
    }
  });
});
