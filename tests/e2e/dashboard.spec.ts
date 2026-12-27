import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const token = process.env.TASKFORGE_TEST_TOKEN;
  if (!token) throw new Error('Set TASKFORGE_TEST_TOKEN to a disposable project token.');
  await page.goto('/#connect');
  await page.getByLabel('Project access token').fill(token);
  await page.getByRole('button', { name: 'Open workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Project overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit job' })).toBeEnabled();
});

test('submit a sum, inspect its result and find the completed job by ID', async ({ page }) => {
  await page.getByRole('button', { name: 'Submit job' }).click();
  const form = page.getByRole('dialog', { name: 'Submit a job' });
  await form.getByLabel('Handler').selectOption('sum');
  await form.getByLabel('Payload').fill('{"numbers":[12,-5,35]}');
  await form.getByRole('button', { name: 'Submit job' }).click();

  const details = page.getByRole('dialog', { name: 'Execution details' });
  await expect(details.getByText(/"sum":\s*42\b/)).toBeVisible({ timeout: 30_000 });
  const id = await details.getByText(/^[a-f0-9-]{36}$/).innerText();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation').getByRole('button', { name: 'Jobs' }).click();
  await page.getByLabel('Filter job status').selectOption('COMPLETED');
  await page.getByLabel('Search jobs').fill(id);
  await expect(page.getByRole('button', { name: 'Inspect job ' + id })).toBeVisible();
  await expect(page.getByText('1 job on this page')).toBeVisible();
});

test('retry a delayed submission after losing its response, then cancel it', async ({ page }) => {
  const attempts: { key?: string; body: unknown; status: number; id: string }[] = [];
  await page.route('**/api/v1/jobs', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    // Let PostgreSQL commit before dropping only the response to the first submission.
    const response = await route.fetch();
    attempts.push({
      key: request.headers()['idempotency-key'],
      body: request.postDataJSON(),
      status: response.status(),
      id: (await response.json()).data?.id,
    });
    if (attempts.length === 1) return route.abort('failed');
    return route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Submit job' }).click();
  const form = page.getByRole('dialog', { name: 'Submit a job' });
  await form.getByLabel('Delay (seconds)').fill('120');
  const submit = form.getByRole('button', { name: 'Submit job' });
  await submit.click();
  await expect(form.getByRole('alert')).toBeVisible();
  const first = attempts[0]!;
  expect(first.status).toBe(201);
  expect(first.key).toBeTruthy();
  expect(first.body).toHaveProperty('available_at');
  await submit.click();
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[1]).toEqual({ ...first, status: 200 });

  const details = page.getByRole('dialog', { name: 'Execution details' });
  await expect(details.getByText(first.id, { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Cancel job' }).click();
  await expect(details.getByText(/^cancelled$/i)).toBeVisible();
  await expect(details.getByRole('button', { name: 'Retry job' })).toBeVisible();
});

test('run the diamond workflow and cancel a linked retry without changing the first run', async ({
  page,
}) => {
  await page.getByRole('navigation').getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create workflow' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await page.getByRole('button', { name: 'Run workflow' }).click();
  const completed = page.getByRole('button', { name: /completed.*4\/4 nodes/i });
  await expect(completed).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'New execution' }).click();
  await expect(page.getByRole('button', { name: 'Run workflow' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: /cancelled.*0\/4 nodes/i })).toBeVisible();
  await expect(completed).toBeVisible();

  await page.getByText('prepare', { exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Execution details' });
  await expect(details.getByText(/^cancelled$/i)).toBeVisible();
  await expect(details.getByRole('button', { name: 'Retry job' })).toHaveCount(0);
});

test.describe('mobile workspace', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('navigate by keyboard, restore dialog focus and clear the session on disconnect', async ({
    page,
  }) => {
    const menu = page.getByRole('button', { name: 'Open navigation' });
    const dialog = page.getByRole('dialog', { name: 'Workspace' });
    await menu.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await menu.click();
    await dialog.getByRole('button', { name: 'Jobs' }).click();
    await expect(page.getByLabel('Search jobs')).toBeVisible();
    await expect(page.getByText('Loading project data…')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    // Only return booleans to the test reporter, never the access token.
    expect(await page.evaluate(() => !!sessionStorage.getItem('taskforge_token'))).toBe(true);
    await menu.click();
    await dialog.getByRole('button', { name: 'Disconnect project' }).click();
    await expect(menu).toBeHidden();
    expect(
      await page.evaluate(
        () =>
          !sessionStorage.getItem('taskforge_token') && !localStorage.getItem('taskforge_token'),
      ),
    ).toBe(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('Project access token')).toBeVisible();
  });
});
