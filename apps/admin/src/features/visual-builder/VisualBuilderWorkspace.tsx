import { useState } from "react";
import {
  assertVisualAccessibilityAndRtl,
  buildIsolatedPreviewConfig,
  syncVisualWithCode,
  type VisualAppIr,
} from "@vibress/studio-core";

const INITIAL_CRM_IR: VisualAppIr = {
  irVersion: 1,
  studioDocumentVersion: 1,
  appId: "crm-app",
  forms: [
    {
      id: "contact-form",
      fields: [
        { id: "full_name", label: "Full Name", kind: "text", required: true },
        { id: "deal_value", label: "Deal Value", kind: "money", required: false },
      ],
    },
  ],
  pages: [
    {
      id: "contacts-page",
      route: "/contacts",
      locale: "en",
      dir: "ltr",
      developerOwned: false,
      bindings: ["contacts.list"],
    },
  ],
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function VisualBuilderWorkspace() {
  const [ir, setIr] = useState<VisualAppIr>(INITIAL_CRM_IR);
  const [locale, setLocale] = useState<"en" | "ar">("en");
  const [validationError, setValidationError] = useState<string | null>(null);
  const preview = buildIsolatedPreviewConfig(ir.appId, "https://preview.local");

  const toggleLocale = (nextLocale: "en" | "ar") => {
    setLocale(nextLocale);
    const nextIr: VisualAppIr = {
      ...ir,
      pages: ir.pages.map((p) =>
        p.developerOwned
          ? p
          : { ...p, locale: nextLocale, dir: nextLocale === "ar" ? "rtl" : "ltr" },
      ),
    };
    const synced = syncVisualWithCode(ir, nextIr);
    try {
      assertVisualAccessibilityAndRtl(synced);
      setValidationError(null);
      setIr(synced);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : "Validation failed");
    }
  };

  return (
    <section
      aria-label="Visual Application Builder"
      dir={locale === "ar" ? "rtl" : "ltr"}
      data-testid="visual-builder-workspace"
    >
      <header>
        <h1>{locale === "ar" ? "منشئ التطبيقات المرئي" : "Visual Application Builder"}</h1>
        <button
          type="button"
          onClick={() => toggleLocale(locale === "en" ? "ar" : "en")}
          aria-label="Toggle RTL Locale"
        >
          {locale === "en" ? "Switch to Arabic (RTL)" : "Switch to English (LTR)"}
        </button>
      </header>

      {validationError ? (
        <div role="alert">{validationError}</div>
      ) : null}

      <div role="region" aria-label="Form Builder">
        {ir.forms.map((form) => (
          <div key={form.id}>
            <h2>{form.id}</h2>
            {form.fields.map((field) => (
              <label key={field.id} htmlFor={`vb-field-${field.id}`}>
                {field.label}
                <input
                  id={`vb-field-${field.id}`}
                  type="text"
                  required={field.required}
                  readOnly
                  value={field.kind}
                />
              </label>
            ))}
          </div>
        ))}
      </div>

      <iframe
        title="Isolated App Preview"
        sandbox={preview.sandbox}
        srcDoc={`<!doctype html><html dir="${locale === "ar" ? "rtl" : "ltr"}"><head><meta http-equiv="Content-Security-Policy" content="${escapeHtml(preview.csp)}"></head><body>${escapeHtml(ir.appId)}</body></html>`}
      />
    </section>
  );
}
