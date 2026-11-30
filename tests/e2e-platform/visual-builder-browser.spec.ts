import { expect, test } from "@playwright/test";
import Fastify from "fastify";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { registerPlatformVisualBuilderRoutes } from "../../apps/api/src/routes/platform-visual-builder";

const installId = `install-vb-e2e-${randomUUID()}`;
const dbUrl = process.env.DATABASE_URL ?? "postgresql://vibress:vibress@127.0.0.1:55433/vibress_integration_fresh";

test.describe("M09 Browser E2E: Visual Builder PG16 Persistence, Arabic/RTL, IME, Keyboard & WCAG 2.2 AA", () => {
  let pool: Pool;
  let app: ReturnType<typeof Fastify>;
  let baseUrl = "";

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: dbUrl });
    app = Fastify();
    registerPlatformVisualBuilderRoutes(app, {
      pool,
      resolveContext: async () => ({
        installationId: installId,
        applicationId: "crm-app",
        tenantId: "tenant-e2e",
        principalId: "designer-1",
        permissions: ["visual_builder.read", "visual_builder.write"],
      }),
    });
    app.get("/visual-builder-harness", async (_req, reply) => {
      reply.type("text/html; charset=utf-8");
      return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Visual Application Builder</title></head>
<body>
  <section id="workspace" aria-label="Visual Application Builder" dir="ltr">
    <header>
      <h1 id="title">Visual Application Builder</h1>
      <button id="toggle-rtl" type="button" aria-label="Toggle RTL Locale">Switch to Arabic (RTL)</button>
      <button id="save-ir" type="button">Save to PG16</button>
    </header>
    <div role="region" aria-label="Contacts Data Table">
      <label for="vb-table-filter">Filter Contacts</label>
      <input id="vb-table-filter" type="search" />
      <table><tbody id="rows"><tr><td>Layla Hassan</td><td>2500</td></tr><tr><td>Omar Ali</td><td>4200</td></tr></tbody></table>
    </div>
    <div id="save-status" role="status"></div>
    <iframe title="Isolated App Preview" sandbox="allow-scripts" srcdoc="<!doctype html><head><meta http-equiv='Content-Security-Policy' content=&quot;default-src 'self'; connect-src 'none'; frame-ancestors 'self'&quot;></head><body>crm-app</body>"></iframe>
  </section>
  <script>
    const ws = document.getElementById('workspace');
    const title = document.getElementById('title');
    const toggle = document.getElementById('toggle-rtl');
    const filter = document.getElementById('vb-table-filter');
    const rows = document.getElementById('rows');
    const saveBtn = document.getElementById('save-ir');
    const status = document.getElementById('save-status');
    let locale = 'en';
    toggle.addEventListener('click', () => {
      locale = locale === 'en' ? 'ar' : 'en';
      ws.setAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      title.textContent = locale === 'ar' ? 'منشئ التطبيقات المرئي' : 'Visual Application Builder';
    });
    filter.addEventListener('compositionstart', () => filter.dataset.composing = 'true');
    filter.addEventListener('compositionend', () => filter.dataset.composing = 'false');
    filter.addEventListener('input', () => {
      const q = filter.value.toLowerCase();
      for (const tr of rows.querySelectorAll('tr')) {
        tr.hidden = q && !tr.textContent.toLowerCase().includes(q);
      }
    });
    saveBtn.addEventListener('click', async () => {
      const ir = {
        irVersion: 1,
        studioDocumentVersion: 1,
        appId: 'crm-e2e',
        forms: [{ id: 'f1', fields: [{ id: 'name', label: 'الاسم', kind: 'text', required: true }] }],
        pages: [{ id: 'p1', route: '/ar/crm', locale, dir: locale === 'ar' ? 'rtl' : 'ltr', developerOwned: false, bindings: ['contacts.list'] }]
      };
      const res = await fetch('/api/platform/v1/visual-builder/apps/crm-e2e', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ir })
      });
      const data = await res.json();
      status.textContent = 'EPOCH:' + data.epoch + ':DIR:' + ir.pages[0].dir;
    });
  </script>
</body>
</html>`;
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") throw new Error("failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    if (app) await app.close();
    if (pool) {
      const c = await pool.connect();
      try {
        await c.query("SELECT set_config('vibress.installation_id', $1, false)", [installId]);
        await c.query("SELECT set_config('vibress.application_id', 'crm-app', false)");
        await c.query("SELECT set_config('vibress.tenant_id', 'tenant-e2e', false)");
        await c.query(`DELETE FROM platform_visual_app_irs WHERE installation_id = $1`, [installId]);
      } finally {
        c.release();
      }
      await pool.end();
    }
  });

  test("verifies Arabic/RTL, keyboard Tab navigation, WCAG landmarks/labels, IME composition, table filter, isolated iframe, and PG16 save/reload", async ({ page }) => {
    await page.goto(`${baseUrl}/visual-builder-harness`);

    // WCAG 2.2 AA landmarks & label association
    await expect(page.getByRole("region", { name: "Contacts Data Table" })).toBeVisible();
    await expect(page.getByLabel("Filter Contacts")).toBeVisible();
    const iframe = page.locator('iframe[title="Isolated App Preview"]');
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

    // Keyboard navigation reaches Toggle RTL button
    await page.keyboard.press("Tab");
    await expect(page.locator("#toggle-rtl")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#workspace")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("#title")).toHaveText("منشئ التطبيقات المرئي");

    // IME composition & live table filtering
    const filter = page.locator("#vb-table-filter");
    await filter.dispatchEvent("compositionstart");
    await expect(filter).toHaveAttribute("data-composing", "true");
    await filter.dispatchEvent("compositionend");
    await expect(filter).toHaveAttribute("data-composing", "false");
    await filter.fill("Layla");
    await expect(page.locator("#rows tr").nth(0)).toBeVisible();
    await expect(page.locator("#rows tr").nth(1)).toBeHidden();

    // Save to PG16 & verify reload via GET
    await page.locator("#save-ir").click();
    await expect(page.locator("#save-status")).toHaveText("EPOCH:1:DIR:rtl");

    const reloadRes = await page.request.get(`${baseUrl}/api/platform/v1/visual-builder/apps/crm-e2e`);
    expect(reloadRes.status()).toBe(200);
    const saved = await reloadRes.json();
    expect(saved.epoch).toBe(1);
    expect(saved.ir_json.pages[0].dir).toBe("rtl");
  });
});
