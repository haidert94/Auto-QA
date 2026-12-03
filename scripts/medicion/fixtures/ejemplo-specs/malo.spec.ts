import { test, expect } from '@playwright/test';

// Spec de ejemplo con defectos que el linter DEBE bloquear:
// credencial literal, navegación externa absoluta y waitForTimeout.
test('ejemplo con problemas', async ({ page }) => {
  await page.goto('https://externo.com/login');
  await page.fill('#pwd', 'password=Secr3t!');
  await page.waitForTimeout(3000);
  await expect(page.locator('#ok')).toBeVisible();
});
