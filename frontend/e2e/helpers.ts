import type { Page } from '@playwright/test';

/** The app under test (started by tools/ui-check/run.js, which seeds the store). */
export const BASE = process.env.PW_BASE_URL || 'http://localhost:5173';

/** Logs in through the API and opens the app as that user. */
export async function loginAs(page: Page, username = 'storeadmin', password = 'admin123', gate = 'ADMIN') {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, loginGate: gate }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`login failed: ${JSON.stringify(data)}`);
  await page.addInitScript(([t, u]) => {
    localStorage.setItem('pos_token', t);
    localStorage.setItem('pos_user', u);
  }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto('/');
  return data.token as string;
}

/** Opens a screen from the left menu, e.g. openScreen(page, 'Manage', 'Customers'). */
export async function openScreen(page: Page, menu: string, screen: string) {
  const item = page.getByText(screen, { exact: true }).first();
  if (!(await item.isVisible().catch(() => false))) {
    await page.getByText(menu, { exact: true }).first().click();
  }
  await item.click();
}

/** The input/select that follows a label with this exact text. */
export function field(page: Page, label: string, tag: 'input' | 'select' = 'input') {
  return page.locator(`div:has(> label:text-is("${label}")) ${tag}`).first();
}

export async function api(token: string, url: string) {
  const res = await fetch(`${BASE}${url}`, { headers: { Authorization: `Bearer ${token}` } });
  return res.json();
}
