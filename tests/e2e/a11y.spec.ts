import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Acessibilidade (axe-core)', () => {
  test('página inicial não possui violações WCAG A/AA', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 860 });
    await page.goto('/');
    await expect(page.locator('.jarvis-auth-panel')).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

    expect(results.violations).toEqual([]);
  });
});

