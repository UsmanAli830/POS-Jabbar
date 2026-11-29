import { test, expect } from '@playwright/test';
import { loginAs, openScreen, api } from './helpers';

// Product Catalog: next product code, saving a product with a colour, the
// "+" quick-add boxes (category, colour, zone) and "+ Colour" variants.
test('product codes, inline lookups and colour variants', async ({ page }) => {
  const token = await loginAs(page);
  await openScreen(page, 'Inventory', 'Product Catalog');
  await expect(page.getByText('Product Master')).toBeVisible({ timeout: 10000 });

  // Next code is filled in automatically
  await page.getByRole('button', { name: /Add New/ }).click();
  const code = page.locator('input[name="productCode"]');
  await expect(code).not.toHaveValue('', { timeout: 5000 });

  // Our own code, then a new category created with "+"
  await code.fill('5000');
  await page.locator('input[name="productName"]').fill('QA Kitchen Sink');
  await page.getByTitle('Add New Category').click();
  await page.getByPlaceholder('Enter new Category name...').fill('Sinks QA');
  await page.getByRole('button', { name: 'Save Option' }).click();
  await expect(page.locator('select[name="pCatId"] option:checked')).toHaveText('Sinks QA');

  // New colour created with "+" and selected
  await page.getByTitle('Add New Colour').click();
  await page.getByPlaceholder('Enter new Colour name...').fill('Steel');
  await page.getByRole('button', { name: 'Save Option' }).click();
  await expect(page.locator('select[name="colorId"] option:checked')).toHaveText('Steel');

  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Save New' }).click();
  await expect(page.locator('.ag-row').filter({ hasText: 'QA Kitchen Sink' })).toBeVisible({ timeout: 10000 });

  // Next code is the lowest unused number from 1 (agreed "reusable codes"
  // rule): the seeded products use 1001-1005 and ours 5000, so 1.
  await page.getByRole('button', { name: /Add New/ }).click();
  await expect(code).toHaveValue('1', { timeout: 5000 });
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Same product in another colour: open it, "+ Colour", pick Black, save
  await page.locator('.ag-row').filter({ hasText: 'QA Kitchen Sink' }).first().click();
  await page.getByRole('button', { name: '+ Colour' }).click();
  await expect(page.locator('input[name="productName"]')).toHaveValue('QA Kitchen Sink');
  await page.locator('select[name="colorId"]').selectOption({ label: 'Black' });
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Save New' }).click();

  const sinks = (await api(token, '/api/products')).filter((p: any) => p.productName === 'QA Kitchen Sink');
  expect(sinks.map((p: any) => p.color?.name).sort()).toEqual(['Black', 'Steel']);
  expect(new Set(sinks.map((p: any) => p.productCode)).size).toBe(2);

  // Zone created with "+" on the customer form
  await openScreen(page, 'Manage', 'Customers');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByTitle('Add New Zone').click();
  await page.getByPlaceholder(/Enter new Zone name/i).fill('Zone West QA');
  await page.getByRole('button', { name: 'Save Option' }).click();
  await expect(page.locator('select').filter({ hasText: 'Zone West QA' }).first().locator('option:checked')).toHaveText('Zone West QA');
});
