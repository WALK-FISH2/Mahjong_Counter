import { acceptExportConsent } from './export-consent';
import { expect, test, type Page, type Download } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalJson, inspectFile } from '../src/application/data-transfer/exchange-files';

const integrity = {
  digest: (value: unknown) =>
    Promise.resolve(createHash('sha256').update(canonicalJson(value)).digest('hex')),
};
async function text(download: Download) {
  expect(await download.failure()).toBeNull();
  const path = await download.path();
  if (path === null) throw new Error('DOWNLOAD_MISSING');
  return readFile(path, 'utf8');
}
function observe(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) errors.push(m.text());
  });
  return errors;
}
async function legal(page: Page) {
  await page.goto('/#/rules');
  await page
    .getByRole('heading', { name: '基础示例', exact: true })
    .locator('..')
    .getByRole('button', { name: '带入计算器' })
    .click();
  await page
    .getByRole('dialog', { name: '带入百科示例？' })
    .getByRole('button', { name: '确认带入' })
    .click();
  await page.getByRole('button', { name: '开始分析', exact: true }).click();
  const testing = page.getByRole('dialog', { name: '确认使用测试版规则' });
  if (await testing.isVisible()) await testing.getByRole('button', { name: '确认并继续' }).click();
  await expect(page.getByRole('heading', { name: '合法和牌', exact: true })).toBeVisible();
}
async function save(page: Page) {
  await page.getByRole('button', { name: '保存牌例', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '保存牌例', exact: true });
  await dialog.getByRole('textbox', { name: '名称' }).fill('交换回归');
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(dialog).not.toBeVisible();
}
async function records(page: Page, table = 'savedExamples') {
  return page.evaluate(
    (table) =>
      new Promise<unknown[]>((resolve, reject) => {
        const r = indexedDB.open('MahjongFanCalculatorDB');
        r.onerror = () => reject(r.error ?? new Error('IDB_OPEN_FAILED'));
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction(table);
          const read = tx.objectStore(table).getAll();
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error ?? new Error('IDB_READ_FAILED'));
          tx.oncomplete = () => db.close();
        };
      }),
    table,
  );
}
async function upload(page: Page, value: string) {
  await page.getByLabel('预览导入文件').setInputFiles({
    name: 'input.json',
    mimeType: 'application/json',
    buffer: Buffer.from(value),
  });
  await expect(page.getByRole('heading', { name: '文件隔离预览' })).toBeVisible();
}

for (const count of [1, 2])
  test(
    'T1018 Selected ' + count + ' records, closure, empty device merge, no full restore',
    async ({ page, browser }) => {
      const errors = observe(page);
      await legal(page);
      await save(page);
      await save(page);
      await page.goto('/#/settings');
      await page.getByRole('button', { name: '选择牌例导出' }).click();
      const section = page.getByRole('region', { name: '选择性导出' });
      await expect(section.getByRole('button', { name: '导出所选牌例' })).toBeDisabled();
      for (let i = 0; i < count; i++) await section.getByRole('checkbox').nth(i).check();
      await section.getByRole('button', { name: '导出所选牌例' }).click();
      const disclosure = page.getByRole('dialog', { name: 'JSON 导出与保管确认' });
      await expect(disclosure).toContainText('不包含其他牌例、草稿、回收站和设置');
      const event = page.waitForEvent('download');
      await acceptExportConsent(page);
      const json = await text(await event);
      const file = (await inspectFile(json, integrity)).backup;
      expect(file?.scope).toBe('selected');
      expect(file?.version).toBe(2);
      expect(file?.savedExamples).toHaveLength(count);
      expect(file?.ruleSnapshots).toHaveLength(1);
      for (const key of ['draft', 'trashExamples', 'settings'])
        expect(file).not.toHaveProperty(key);
      const ctx = await browser.newContext();
      const target = await ctx.newPage();
      await target.goto('/#/settings');
      await upload(target, json);
      await expect(target.getByRole('button', { name: '覆盖恢复', exact: true })).toHaveCount(0);
      target.once('dialog', (d) => d.accept());
      await target.getByRole('button', { name: '合并导入', exact: true }).click();
      await expect(target.getByText('合并导入完成。')).toBeVisible();
      expect(await records(target)).toHaveLength(count);
      expect(errors).toEqual([]);
      await ctx.close();
    },
  );
test('T1019 Full/Selected/Single disclosure cancel never downloads; empty selection is disabled', async ({
  page,
}) => {
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.getByRole('button', { name: '导出单牌例 JSON', exact: true }).click();
  await page.getByRole('button', { name: '确认导出单牌例' }).click();
  await expect(page.getByRole('dialog', { name: 'JSON 导出与保管确认' })).toContainText(
    '普通 JSON',
  );
  await page
    .getByRole('dialog', { name: 'JSON 导出与保管确认' })
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/#/settings');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'JSON 导出与保管确认' })).toContainText('完整备份');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByText(/EXPORT_CANCELLED/)).toBeVisible();
  await page.getByRole('button', { name: '选择牌例导出' }).click();
  await expect(page.getByRole('button', { name: '导出所选牌例' })).toBeDisabled();
  await page.getByRole('region', { name: '选择性导出' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: '导出所选牌例' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByText(/EXPORT_CANCELLED/)).toBeVisible();
  expect(downloads).toEqual([]);
  expect(errors).toEqual([]);
});
test('T1018 changed record and failed download stay explicit without false success', async ({
  page,
}) => {
  const errors = observe(page);
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  await page.getByRole('button', { name: '选择牌例导出' }).click();
  await page.getByRole('region', { name: '选择性导出' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: '导出所选牌例' }).click();
  await expect(page.getByRole('dialog', { name: 'JSON 导出与保管确认' })).toBeVisible();
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('MahjongFanCalculatorDB');
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('savedExamples', 'readwrite');
          const table = tx.objectStore('savedExamples');
          const all = table.getAll();
          all.onsuccess = () => {
            const value: unknown = all.result[0];
            if (typeof value !== 'object' || !value) throw new Error('missing record');
            table.put({ ...value, name: 'changed during consent' });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error ?? new Error('IDB_TRANSACTION_FAILED'));
        };
        req.onerror = () => reject(req.error ?? new Error('IDB_OPEN_FAILED'));
      }),
  );
  await acceptExportConsent(page);
  await expect(page.getByText(/EXPORT_SELECTION_CHANGED/)).toBeVisible();
  await page.getByRole('button', { name: '选择牌例导出' }).click();
  // Wait for the reloaded record, not the still-checked checkbox from the stale selection.
  const refreshed = page
    .getByRole('region', { name: '选择性导出' })
    .getByRole('checkbox', { name: '1. changed during consent' });
  await expect(refreshed).not.toBeChecked();
  await refreshed.check();
  await page.evaluate(() => {
    HTMLAnchorElement.prototype.click = () => {
      throw new Error('INJECTED_DOWNLOAD_FAILURE');
    };
  });
  await page.getByRole('button', { name: '导出所选牌例' }).click();
  await acceptExportConsent(page);
  await expect(page.getByText(/INJECTED_DOWNLOAD_FAILURE/)).toBeVisible();
  expect(await records(page)).toHaveLength(1);
  expect(downloads).toEqual([]);
  expect(errors).toEqual([]);
});
for (const change of ['update', 'trash'] as const) {
  test(`T1018 other tab takes over and commits ${change} during disclosure; stale selection never downloads`, async ({
    page,
    context,
  }) => {
    const errors = observe(page);
    const downloads: Download[] = [];
    page.on('download', (d) => downloads.push(d));
    await legal(page);
    await save(page);
    await page.goto('/#/settings');
    await page.getByRole('button', { name: '选择牌例导出' }).click();
    const section = page.getByRole('region', { name: '选择性导出' });
    await section.getByRole('checkbox', { name: '1. 交换回归' }).check();
    await section.getByRole('button', { name: '导出所选牌例' }).click();
    await expect(page.getByRole('dialog', { name: 'JSON 导出与保管确认' })).toBeVisible();

    const other = await context.newPage();
    const otherErrors = observe(other);
    await other.goto('/#/saved');
    await other.getByRole('button', { name: '在此窗口继续编辑' }).click();
    await other.getByRole('button', { name: '继续上次牌面', exact: true }).click();
    await expect(other.getByRole('region', { name: '恢复当前草稿' })).toHaveCount(0);
    if (change === 'trash') {
      await other.getByRole('button', { name: '移入回收站' }).click();
      await expect(other.getByText('没有匹配的已保存牌例。')).toBeVisible();
      expect(await records(other, 'trashExamples')).toHaveLength(1);
    } else {
      await other.getByRole('link', { name: '交换回归', exact: true }).click();
      await other.getByRole('button', { name: '编辑牌例', exact: true }).click();
      await other.getByRole('button', { name: '确认编辑' }).click();
      await other.getByRole('button', { name: '开始分析', exact: true }).click();
      const testing = other.getByRole('dialog', { name: '确认使用测试版规则' });
      if (await testing.isVisible())
        await testing.getByRole('button', { name: '确认并继续' }).click();
      await other.getByRole('button', { name: '更新原记录', exact: true }).click();
      const update = other.getByRole('dialog', { name: '更新原记录' });
      await update.getByRole('textbox', { name: '名称' }).fill('另一个窗口已更新');
      await update.getByRole('button', { name: '确认更新原记录' }).click();
      await expect(update).not.toBeVisible();
      expect(await records(other)).toMatchObject([{ name: '另一个窗口已更新' }]);
    }
    const committed = await records(other);
    await page.bringToFront();
    await acceptExportConsent(page);
    await expect(page.getByText(/EXPORT_SELECTION_CHANGED/)).toBeVisible();
    await expect(page.getByRole('button', { name: '在此窗口继续编辑' })).toBeVisible();
    expect(await records(page)).toEqual(committed);
    expect(downloads).toEqual([]);
    expect([...errors, ...otherErrors]).toEqual([]);
  });
}

test('T1019 cancelling Full disclosure prevents restore and clear before any safety download', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  await acceptExportConsent(page);
  const full = await text(await download);
  const before = await records(page);
  const downloads: Download[] = [];
  page.on('download', (d) => downloads.push(d));
  await upload(page, full);
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  const disclosure = page.getByRole('dialog', { name: 'JSON 导出与保管确认' });
  await expect(disclosure).toContainText('完整备份');
  await page.keyboard.press('Escape');
  await expect(page.getByText(/EXPORT_CANCELLED/)).toBeVisible();
  await expect(page.getByLabel('回读安全备份')).toHaveCount(0);
  expect(await records(page)).toEqual(before);
  await page.getByRole('button', { name: '关闭预览' }).click();
  await page.getByRole('button', { name: '清除全部本地数据', exact: true }).click();
  await page.getByRole('button', { name: '已了解范围，继续' }).click();
  await page.getByRole('button', { name: '先导出完整备份再清除' }).click();
  await expect(disclosure).toContainText('完整备份');
  await disclosure.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'EXPORT_CANCELLED' })).toBeVisible();
  await expect(page.getByLabel('回读安全备份')).toHaveCount(0);
  expect(await records(page)).toEqual(before);
  expect(downloads).toEqual([]);
  expect(errors).toEqual([]);
});
test('T1018 IDB failure rejects selection; core application remains available', async ({
  page,
}) => {
  const errors = observe(page);
  await page.addInitScript(() => {
    indexedDB.open = () => {
      throw new DOMException('Injected unavailable', 'InvalidStateError');
    };
  });
  await page.goto('/#/settings');
  await page.getByRole('button', { name: '选择牌例导出' }).click();
  await expect(page.getByText(/操作未完成：STORAGE_UNAVAILABLE/)).toBeVisible();
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  await expect(page.getByText(/操作未完成：STORAGE_UNAVAILABLE/)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'JSON 导出与保管确认' })).toHaveCount(0);
  // T916 correctly refuses example replacement without Draft protection. Exercise real input.
  await page.goto('/#/calculator');
  for (const code of [
    'm1',
    'm2',
    'm3',
    'p1',
    'p2',
    'p3',
    's1',
    's2',
    's3',
    'east',
    'east',
    'east',
    'white',
  ]) {
    await page.locator(`.tile-palette button[data-tile-code="${code}"]`).click();
  }
  await page.getByRole('button', { name: '选择胡牌张', exact: true }).click();
  await page.locator('.tile-palette button[data-tile-code="white"]').click();
  const conditions = page.getByRole('heading', { name: '和牌条件' }).locator('..');
  await conditions.getByLabel('门风').selectOption({ label: '东风' });
  await conditions.getByLabel('圈风').selectOption({ label: '南风' });
  await page.getByRole('button', { name: '开始分析', exact: true }).click();
  const testing = page.getByRole('dialog', { name: '确认使用测试版规则' });
  if (await testing.isVisible()) await testing.getByRole('button', { name: '确认并继续' }).click();
  await expect(page.getByText('临时使用模式', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '合法和牌', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '导出单牌例 JSON', exact: true }).click();
  await page.getByRole('button', { name: '确认导出单牌例' }).click();
  const event = page.waitForEvent('download');
  await acceptExportConsent(page);
  const file = await inspectFile(await text(await event), integrity);
  expect(file.single?.format).toBe('mahjong-example');
  expect(file.single?.resultSnapshot).toMatchObject({
    kind: 'evaluation',
    contentType: 'legal-win',
  });
  expect(errors).toEqual([]);
});
