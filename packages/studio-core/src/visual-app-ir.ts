export interface VisualFieldIr {
  readonly id: string;
  readonly label: string;
  readonly kind: "text" | "number" | "money" | "date" | "select";
  readonly required: boolean;
}

export interface VisualPageIr {
  readonly id: string;
  readonly route: string;
  readonly locale: "ar" | "en";
  readonly dir: "rtl" | "ltr";
  readonly developerOwned: boolean;
  readonly bindings: readonly string[];
}

export interface VisualAppIr {
  readonly irVersion: 1;
  readonly studioDocumentVersion: 1;
  readonly appId: string;
  readonly forms: readonly { readonly id: string; readonly fields: readonly VisualFieldIr[] }[];
  readonly pages: readonly VisualPageIr[];
}

export class VisualBuilderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisualBuilderError";
  }
}

export function syncVisualWithCode(
  current: VisualAppIr,
  incoming: VisualAppIr,
): VisualAppIr {
  const existingById = new Map(current.pages.map((p) => [p.id, p]));
  const mergedPages = incoming.pages.map((page) => {
    const prev = existingById.get(page.id);
    if (prev?.developerOwned) {
      // Preserve developer-owned custom code pages across visual-to-code syncs.
      return prev;
    }
    return page;
  });
  return Object.freeze({
    ...incoming,
    pages: Object.freeze(mergedPages),
  });
}

export function assertVisualAccessibilityAndRtl(ir: VisualAppIr): void {
  for (const form of ir.forms) {
    for (const field of form.fields) {
      if (!field.label || field.label.trim() === "") {
        throw new VisualBuilderError(`form ${form.id} field ${field.id} missing accessible label`);
      }
    }
  }
  for (const page of ir.pages) {
    const expectedDir = page.locale === "ar" ? "rtl" : "ltr";
    if (page.dir !== expectedDir) {
      throw new VisualBuilderError(
        `page ${page.id} locale ${page.locale} requires dir=${expectedDir}`,
      );
    }
  }
}

export function buildIsolatedPreviewConfig(appId: string, origin: string) {
  return Object.freeze({
    appId,
    sandbox: "allow-scripts",
    csp: "default-src 'self'; connect-src 'none'; frame-ancestors 'self'",
    origin,
    injectProductionSecrets: false as const,
  });
}
