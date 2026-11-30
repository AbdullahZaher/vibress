import { describe, expect, it } from "vitest";
import {
  VisualBuilderError,
  assertVisualAccessibilityAndRtl,
  buildIsolatedPreviewConfig,
  syncVisualWithCode,
  type VisualAppIr,
} from "../visual-app-ir";

const ir: VisualAppIr = {
  irVersion: 1,
  studioDocumentVersion: 1,
  appId: "crm-app",
  forms: [
    {
      id: "contact-form",
      fields: [{ id: "full_name", label: "الاسم الكامل", kind: "text", required: true }],
    },
  ],
  pages: [
    { id: "contacts-ar", route: "/ar/contacts", locale: "ar", dir: "rtl", developerOwned: false, bindings: ["contacts.list"] },
    { id: "custom-code", route: "/custom", locale: "en", dir: "ltr", developerOwned: true, bindings: ["custom.fn"] },
  ],
};

describe("M09 Visual Builder IR, RTL/a11y, code sync, and preview isolation", () => {
  it("preserves developer-owned pages across visual/code syncs", () => {
    const incoming: VisualAppIr = {
      ...ir,
      pages: [
        { ...ir.pages[0]!, bindings: ["contacts.list.v2"] },
        { ...ir.pages[1]!, developerOwned: false, bindings: ["overwritten"] },
      ],
    };
    const synced = syncVisualWithCode(ir, incoming);
    expect(synced.pages[0]!.bindings).toEqual(["contacts.list.v2"]);
    expect(synced.pages[1]!.bindings).toEqual(["custom.fn"]);
  });

  it("enforces Arabic/RTL directionality and accessible form labels", () => {
    expect(() => assertVisualAccessibilityAndRtl(ir)).not.toThrow();
    expect(() =>
      assertVisualAccessibilityAndRtl({
        ...ir,
        pages: [{ id: "bad-ar", route: "/ar", locale: "ar", dir: "ltr", developerOwned: false, bindings: [] }],
      }),
    ).toThrow(VisualBuilderError);
  });

  it("produces sandboxed preview configuration without production secrets", () => {
    const preview = buildIsolatedPreviewConfig("crm-app", "https://preview.local");
    expect(preview.sandbox).toBe("allow-scripts");
    expect(preview.injectProductionSecrets).toBe(false);
    expect(preview.csp).toContain("connect-src 'none'");
  });
});
