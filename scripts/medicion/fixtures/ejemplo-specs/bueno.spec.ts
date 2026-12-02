import { test, expect } from '@playwright/test';

test('login muestra el panel', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Correo').fill('usuario@example.test');
  await page.getByLabel('Contraseña').fill(process.env.AUTOQA_FIXTURE_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL('/dashboard');
});
