import { expect, type Page } from '@playwright/test';
/** Legacy regression journeys now explicitly accept the new T1019 interstitial. */
export async function acceptExportConsent(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'JSON 导出与保管确认' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('未加密');
  await expect(dialog).toContainText('不验证来源身份');
  await dialog.getByRole('button', { name: '了解内容，确认下载' }).click();
}
