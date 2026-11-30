import { z } from "zod";

// Validate known v1 fields while retaining extension metadata on persisted IR.
const identifier = z.string().min(1).refine((value) => value.trim().length > 0 && !value.includes("\0"));
const uniqueIds = (items: readonly { id: string }[]) => new Set(items.map((item) => item.id)).size === items.length;
const field = z.object({ id: identifier, label: z.string(), kind: z.enum(["text", "number", "money", "date", "select"]), required: z.boolean() }).passthrough();
const form = z.object({ id: identifier, fields: z.array(field).refine(uniqueIds) }).passthrough();
const page = z.object({
  id: identifier, route: z.string().min(1), locale: z.enum(["ar", "en"]), dir: z.enum(["rtl", "ltr"]),
  developerOwned: z.boolean(), bindings: z.array(identifier),
  layout: z.enum(["single-column", "two-column", "sidebar-detail", "responsive-grid"]).optional(),
  keyboardNavOrder: z.array(identifier).optional(),
}).passthrough();
const column = z.object({ field: identifier, label: z.string(), sortable: z.boolean().optional(), filterable: z.boolean().optional() }).passthrough();
const table = z.object({ id: identifier, resourceId: identifier, columns: z.array(column).refine((items) => new Set(items.map((item) => item.field)).size === items.length), defaultPageSize: z.number().int().positive() }).passthrough();
const widget = z.object({ id: identifier, title: z.string(), resourceId: identifier, aggregation: z.enum(["count", "sum"]), field: identifier.optional() }).passthrough();
const action = z.object({ id: identifier, resourceId: identifier, trigger: z.enum(["submit", "click", "row-action"]), operation: z.enum(["create", "update", "custom"]), requiredPermission: identifier }).passthrough();

export const VisualAppIrV1Schema = z.object({
  irVersion: z.literal(1), studioDocumentVersion: z.literal(1), appId: identifier,
  forms: z.array(form).refine(uniqueIds), pages: z.array(page).refine(uniqueIds),
  tables: z.array(table).refine(uniqueIds).optional(), widgets: z.array(widget).refine(uniqueIds).optional(),
  actions: z.array(action).refine(uniqueIds).optional(),
}).passthrough();
export const VisualBuilderParamsV1Schema = z.object({ appId: identifier }).strict();
export const VisualBuilderUpdateV1Schema = z.object({
  // Missing epoch is supported for initial creation only, never for overwrite.
  expectedEpoch: z.number().int().min(0).max(2147483647).optional(),
  ir: VisualAppIrV1Schema,
}).strict();
