import { readFile } from 'node:fs/promises';
import { expect, test, type Page, type Response } from '@playwright/test';

async function openSample(page: Page) {
  // Resolve against the configured base path, including a GitHub Pages project directory.
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Expense report' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Completed');
  await expect(page.getByText('$1,964.90', { exact: true })).toBeVisible();
  await expect(page.getByText('6 / 6 jobs')).toBeVisible();
}

test('the sample runs in browser workers without calling the cluster', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes('/api/')) requests.push(path);
  });
  await openSample(page);
  await expect(page.getByText('Browser workers')).toBeVisible();
  const rows = page.getByRole('listitem');
  await expect(rows.filter({ hasText: 'Browser 1 · 1 try' }).first()).toBeVisible();
  await expect(rows.filter({ hasText: 'Browser 2 · 1 try' }).first()).toBeVisible();
  await expect(rows.filter({ hasText: 'Final total' })).toContainText('Browser 1 · 1 try');
  expect(requests).toEqual([]);
});

test.describe('mobile report', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('import expenses, apply a refund and export exact decimal totals', async ({ page }) => {
    await openSample(page);
    await page.getByRole('button', { name: 'Import CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import expenses' });
    const upload = dialog.locator('input[type=file]');
    await upload.setInputFiles({
      name: 'invalid.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Category,Amount\nTravel,1.234'),
    });
    await expect(dialog.getByRole('alert')).toContainText('Row 2');
    await upload.setInputFiles({
      name: 'expenses.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Category,Amount,Note\r\n"Coffee, tea",0.10,One\r\n"Coffee, tea",0.20,Two\r\nTravel,12.00,Bus',
      ),
    });
    await expect(page.getByText('$12.30', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add expense' }).click();
    const add = page.getByRole('dialog', { name: 'Add expense' });
    await add.getByLabel('Category').fill('Coffee, tea');
    await add.getByLabel('Amount').fill('-0.01');
    await add.getByRole('button', { name: 'Add expense' }).click();
    await expect(page.getByText('$12.29', { exact: true })).toBeVisible();
    const category = page.getByRole('button', { name: /^Coffee, tea/ });
    await expect(category).toContainText('$0.29');
    await category.click();
    await expect(page.getByText('Refund 3')).toBeVisible();
    const finalJob = page.getByText('Final total', { exact: true });
    await finalJob.scrollIntoViewIfNeeded();
    await expect(finalJob).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );

    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe('expense-report-USD.csv');
    expect(await readFile(await file.path(), 'utf8')).toBe(
      'Category,Amount\r\n"Coffee, tea",0.29\r\n"Travel",12.00',
    );
  });
});

test('the cluster reproduces the sample and displays the actual final worker', async ({ page }) => {
  const token = process.env.TASKFORGE_TEST_TOKEN;
  test.skip(!token, 'A disposable TaskForge project is required for the cluster run.');
  await openSample(page);
  await page.getByRole('button', { name: 'Run on cluster' }).click();
  const dialog = page.getByRole('dialog', { name: 'Run on cluster' });
  await dialog.getByLabel('Project access token').fill(token!);
  const responses: Response[] = [];
  page.on('response', (response) => {
    if (response.ok() && /\/api\/v1\/jobs\/[a-f0-9-]{36}$/.test(response.url()))
      responses.push(response);
  });
  await dialog.getByRole('button', { name: 'Start workflow' }).click();
  await expect(page.getByText('C++ workers')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Completed', { timeout: 30_000 });
  await expect(page.getByText('6 / 6 jobs')).toBeVisible();
  await expect(page.getByText('$1,964.90', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();

  const jobs = await Promise.all(responses.map(async (response) => (await response.json()).data));
  const total = jobs.find((job) => job.node_key === 'total');
  expect(total).toMatchObject({ status: 'COMPLETED', result: { sum: 196490 } });
  await expect(page.getByText(total.workflow_id, { exact: true })).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Final total' });
  await expect(row).toContainText('Worker ' + total.worker_id.slice(0, 8));
  await expect(row.getByTitle(total.worker_id)).toBeVisible();
});
