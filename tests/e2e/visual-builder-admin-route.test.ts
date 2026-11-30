import { expect, test } from "@playwright/test";

// Exercise the existing Admin application, not the standalone HTML harness.
// Run against a built disposable gateway with PLAYWRIGHT_SKIP_WEBSERVER=1.
// This intentionally does not certify persistence or WCAG conformance: the
// currently routed workspace is a local IR demo and has no save API wiring.
const BASE = "http://localhost:7777";

test("authenticated Admin Visual Builder workspace: RTL, keyboard, IME, preview and export", async ({ page }) => {
  await page.goto(`${BASE}/admin`);
  const email = page.locator("#email");
  await expect(email.or(page.locator("#admin-main")).first()).toBeVisible({ timeout: 15000 });
  if (await email.isVisible()) {
    await email.fill("owner@example.com");
    await page.locator("#password").fill("OwnerPass123!");
    await page.locator('button[type="submit"]').click();
    await expect(email).toHaveCount(0, { timeout: 15000 });
  }
  await expect(page.locator("#admin-main")).toBeVisible();
  await page.goto(`${BASE}/admin/visual-builder`);
  const workspace = page.getByTestId("visual-builder-workspace");
  await expect(workspace).toBeVisible();
  const toggle = workspace.getByRole("button", { name: "Toggle RTL Locale" });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(workspace).toHaveAttribute("dir", "rtl");
  await expect(workspace.getByRole("heading", { name: "منشئ التطبيقات المرئي" })).toBeVisible();
  const filter = workspace.getByRole("searchbox", { name: "Filter Contacts" });
  await filter.dispatchEvent("compositionstart");
  await expect(filter).toHaveAttribute("data-composing", "true");
  await filter.dispatchEvent("compositionend");
  await expect(filter).toHaveAttribute("data-composing", "false");
  await filter.fill("Layla");
  await expect(workspace.getByRole("row")).toHaveCount(1);
  await expect(workspace.getByText("Layla Hassan")).toBeVisible();
  await expect(workspace.locator('iframe[title="Isolated App Preview"]')).toHaveAttribute("sandbox", "allow-scripts");
  await workspace.getByRole("button", { name: "Export Visual IR" }).click();
  await expect(workspace.getByTestId("exported-ir")).toContainText('"dir": "rtl"');
});
