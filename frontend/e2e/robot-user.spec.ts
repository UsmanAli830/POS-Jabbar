import { test, expect } from '@playwright/test';
import { loginAs, openScreen, field, api } from './helpers';

// A store admin adds a customer, then sells to them on credit from the Sale
// screen. Checks the customer shows up straight away, the sale is saved, the
// stock goes down and the customer's balance goes up by exactly the bill.
test('add a customer, then make a credit sale to them', async ({ page }) => {
  const token = await loginAs(page);
  await expect(page.getByText('CEO Analytics Dashboard')).toBeVisible({ timeout: 15000 });

  // ---- Customer
  await openScreen(page, 'Manage', 'Customers');
  await expect(page.getByText(/Enterprise Customer CRM/i)).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const name = `Robot Customer ${Date.now()}`;
  await field(page, 'Customer Name').fill(name);
  await field(page, 'Phone').fill('0300-5550199');
  await field(page, 'Opening Balance (Rs.)').fill('500');
  await page.getByRole('button', { name: /Save New Customer/i }).click();
  await expect(page.locator('.ag-row').filter({ hasText: name })).toBeVisible({ timeout: 10000 });

  const customers = await api(token, '/api/customers');
  const customer = customers.find((c: any) => c.custName === name);
  expect(customer.liveBalance).toBe(500);

  // ---- Credit sale on the Sale screen
  const before = (await api(token, '/api/products')).find((p: any) => p.productName === 'PVC Pipe 1 inch');
  await openScreen(page, 'Sales', 'Cash Register');
  await expect(page.getByPlaceholder(/Search Product/i)).toBeVisible({ timeout: 15000 });
  await page.locator('select').filter({ hasText: 'Walk-in Customer' }).first()
    .selectOption({ label: `${name} - Balance: Rs. 500` });
  await page.locator('div').getByText('PVC Pipe 1 inch', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Credit / Unpaid' }).click();
  await page.getByRole('button', { name: /COMPLETE SALE/ }).click();

  // Receipt shows the saved bill for this customer
  await expect(page.getByText(/^Receipt — INV-/)).toBeVisible({ timeout: 10000 });
  await expect(page.locator('.receipt-print-wrapper')).toContainText(name);

  const after = (await api(token, '/api/products')).find((p: any) => p.id === before.id);
  expect(after.currentStock).toBe(before.currentStock - 1);
  const updated = (await api(token, '/api/customers')).find((c: any) => c.id === customer.id);
  expect(updated.liveBalance).toBe(500 + before.retailPrice);
});
