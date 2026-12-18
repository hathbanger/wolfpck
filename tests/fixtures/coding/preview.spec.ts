import { test, expect } from '@playwright/test'

test('saved preference survives reload', async ({ page }) => {
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Saved in this Pack')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('status')).toHaveText('Saved in this Pack')
})
