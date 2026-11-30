import { useState } from "react";
import {
  assertVisualAccessibilityAndRtl,
  buildIsolatedPreviewConfig,
  queryVisualTableRows,
  serializeVisualAppIr,
  syncVisualWithCode,
  type VisualAppIr,
  type VisualTableIr,
} from "@vibress/studio-core";

const CRM_TABLE: VisualTableIr = {
  id: "contacts-table",
  resourceId: "contacts",
  defaultPageSize: 5,
  columns: [
    { field: "full_name", label: "Full Name", sortable: true, filterable: true },
    { field: "deal_value", label: "Deal Value", sortable: true, filterable: false },
  ],
};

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
      layout: "two-column",
    },
  ],
  tables: [CRM_TABLE],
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
  const [filterText, setFilterText] = useState("");
  const [isComposing, setIsComposing] = useState(false);
  const [exportedIr, setExportedIr] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const preview = buildIsolatedPreviewConfig(ir.appId, "https://preview.local");
  const tablePage = queryVisualTableRows(
    CRM_TABLE,
    [{ full_name: "Layla Hassan", deal_value: 2500 }, { full_name: "Omar Ali", deal_value: 4200 }],
    { authorizedFields: new Set(["full_name", "deal_value"]), filterText, sortBy: "full_name", sortDir: "asc" },
  );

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

      <div role="region" aria-label="Contacts Data Table">
        <label htmlFor="vb-table-filter">
          Filter Contacts
          <input
            id="vb-table-filter"
            type="search"
            value={filterText}
            data-composing={isComposing ? "true" : "false"}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => setIsComposing(false)}
            onChange={(e) => setFilterText(e.target.value)}
          />
        </label>
        <button type="button" onClick={() => setExportedIr(serializeVisualAppIr(ir))}>
          Export Visual IR
        </button>
        {exportedIr ? <pre data-testid="exported-ir">{exportedIr}</pre> : null}
        <table>
          <tbody>
            {tablePage.rows.map((row, idx) => (
              <tr key={idx}>
                <td>{String(row.full_name ?? "")}</td>
                <td>{String(row.deal_value ?? "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <iframe
        title="Isolated App Preview"
        sandbox={preview.sandbox}
        srcDoc={`<!doctype html><html dir="${locale === "ar" ? "rtl" : "ltr"}"><head><meta http-equiv="Content-Security-Policy" content="${escapeHtml(preview.csp)}"></head><body>${escapeHtml(ir.appId)}</body></html>`}
      />
    </section>
  );
}
