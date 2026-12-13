import { acceptExportConsent } from './export-consent';
import { expect, test, type Page, type Download } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  canonicalJson,
  inspectFile,
  withIntegrity,
} from '../src/application/data-transfer/exchange-files';
import { fullBackupSchema } from '../src/schemas/data-transfer/file-schema';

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
async function single(page: Page) {
  await page.getByRole('button', { name: '导出单牌例 JSON', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出单牌例', exact: true }).click();
  await acceptExportConsent(page);
  const d = await download;
  expect(d.suggestedFilename()).toBe('mahjong-example.json');
  return text(d);
}
async function backup(page: Page) {
  const event = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出完整备份', exact: true }).click();
  await acceptExportConsent(page);
  return text(await event);
}

test('T1010/T1015 empty-device single roundtrip, isolated preview, cancel and local reanalysis', async ({
  page,
  browser,
}) => {
  const errors = observe(page);
  await legal(page);
  const json = await single(page);
  expect((await inspectFile(json, integrity)).kind).toBe('single');
  const context = await browser.newContext();
  const target = await context.newPage();
  const targetErrors = observe(target);
  await target.goto('/#/settings');
  await upload(target, json);
  expect(await records(target)).toEqual([]);
  target.once('dialog', (d) => d.dismiss());
  await target.getByRole('button', { name: '临时打开到计算器' }).click();
  await expect(target.getByText('未打开：cancelled')).toBeVisible();
  expect(await records(target)).toEqual([]);
  target.once('dialog', (d) => d.accept());
  await target.getByRole('button', { name: '临时打开到计算器' }).click();
  await expect(target).toHaveURL(/calculator$/);
  expect(await records(target)).toEqual([]);
  await expect(target.getByRole('heading', { name: '合法和牌', exact: true })).toHaveCount(0);
  await target.getByRole('button', { name: '开始分析', exact: true }).click();
  const testing = target.getByRole('dialog', { name: '确认使用测试版规则' });
  if (await testing.isVisible()) await testing.getByRole('button', { name: '确认并继续' }).click();
  await expect(target.getByRole('heading', { name: '合法和牌', exact: true })).toBeVisible();
  await save(target);
  expect(await records(target)).toHaveLength(1);
  expect(errors).toEqual([]);
  expect(targetErrors).toEqual([]);
  await context.close();
});

test('T1008-T1014 full backup, repeated merge collision, failed safety export, rollback and successful restore', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const json = await backup(page);
  const p = await inspectFile(json, integrity);
  expect(p.kind).toBe('backup');
  if (p.backup?.scope !== 'full') throw new Error('Expected Full Backup');
  expect(p.backup?.savedExamples).toHaveLength(1);
  expect(p.backup?.draft).not.toHaveProperty('lease');
  await upload(page, json);
  for (const count of [2, 3]) {
    await upload(page, json);
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '合并导入', exact: true }).click();
    await expect(page.getByText('合并导入完成。')).toBeVisible();
    expect(await records(page)).toHaveLength(count);
  }
  const before = await records(page);
  await upload(page, json);
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- restored, never invoked unbound.
    const old = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      HTMLAnchorElement.prototype.click = old;
      throw new Error('INJECTED_EXPORT_FAILURE');
    };
  });
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  await acceptExportConsent(page);
  await expect(page.getByText(/INJECTED_EXPORT_FAILURE/)).toBeVisible();
  expect(await records(page)).toEqual(before);
  const safety = page.waitForEvent('download');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  await acceptExportConsent(page);
  const safetyText = await text(await safety);
  expect((await inspectFile(safetyText, integrity)).backup?.savedExamples).toHaveLength(3);
  await page.getByLabel('回读安全备份').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(safetyText),
  });
  await expect(page.getByText(/覆盖恢复完成/)).toBeVisible();
  expect(await records(page)).toHaveLength(1);
  await page.goto('/#/calculator');
  await expect(page.getByRole('button', { name: '继续上次牌面', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('T1014 real IndexedDB fault aborts destructive transaction without partial restore', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const json = await backup(page);
  await upload(page, json);
  const before = await records(page);
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- receiver preserved with apply.
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args: Parameters<IDBObjectStore['add']>) {
      if (this.name === 'savedExamples') {
        this.transaction.abort();
        throw new DOMException('Injected rollback', 'AbortError');
      }
      return add.apply(this, args);
    };
  });
  const safety = page.waitForEvent('download');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  await acceptExportConsent(page);
  const safetyText = await text(await safety);
  await page.getByLabel('回读安全备份').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(safetyText),
  });
  await expect(page.getByText(/操作未完成：/)).toBeVisible();
  expect(await records(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test('T1016/T1017 high version and critical fields remain read-only; corrupt integrity cannot alter DB', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const json = await backup(page);
  const data: unknown = JSON.parse(json);
  const checked = fullBackupSchema.parse(data);
  const before = await records(page);
  await upload(page, canonicalJson(await withIntegrity({ ...checked, version: 99 }, integrity)));
  await expect(page.getByRole('alert')).toContainText('只读');
  await expect(page.getByRole('button', { name: '覆盖恢复', exact: true })).toHaveCount(0);
  await upload(
    page,
    canonicalJson(
      await withIntegrity({ ...checked, criticalInstruction: '<img onerror=alert(1)>' }, integrity),
    ),
  );
  await expect(page.getByRole('alert')).toContainText('只读');
  expect(await records(page)).toEqual(before);
  await page.getByLabel('预览导入文件').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from(json.replace('mahjong-backup', 'mahjong-example')),
  });
  await expect(page.getByText(/FILE_INTEGRITY_FAILED/)).toBeVisible();
  expect(await records(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test('T1007 long ready URL uses real single example, with text still available', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await page.getByRole('button', { name: '忽略当前和牌，继续分析出牌' }).click();
  await expect(page.locator('.ready-discard-options button').first()).toBeVisible();
  await page.getByRole('button', { name: '分享链接', exact: true }).click();
  const summary = page.getByRole('dialog', { name: '分享前摘要' });
  await expect(summary).toContainText('ready-analysis');
  const download = page.waitForEvent('download');
  await summary.getByRole('button', { name: '确认生成分享链接' }).click();
  await acceptExportConsent(page);
  const json = await text(await download);
  const p = await inspectFile(json, integrity);
  expect(p.single?.resultSnapshot.kind).toBe('ready-analysis');
  expect(p.single?.format).toBe('mahjong-example');
  await expect(page.getByText(/single-example-fallback-required/)).toBeVisible();
  await page.getByRole('button', { name: '复制结果', exact: true }).first().click();
  await expect(page.getByRole('textbox', { name: '结果文字' }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

for (const kind of ['legal-win', 'cannot-win'] as const)
  test(`T1007 ${kind} long URL fallback retains full same content`, async ({ page }) => {
    const errors = observe(page);
    await legal(page);
    if (kind === 'cannot-win') {
      await page.getByRole('button', { name: '临时调整本次规则' }).click();
      const dialog = page.getByRole('dialog', { name: '临时规则调整' });
      await dialog.getByLabel('最低起胡值').fill('1000');
      await dialog.getByRole('button', { name: '应用本次规则' }).click();
      await expect(
        page.getByRole('heading', { name: '结构成和，但按当前规则不能胡' }),
      ).toBeVisible();
    }
    // A long deployment pathname counts toward the complete URL safety budget.
    await page.evaluate(() =>
      history.replaceState(null, '', `/${'x'.repeat(9000)}${location.hash}`),
    );
    await page.getByRole('button', { name: '分享链接', exact: true }).click();
    const summary = page.getByRole('dialog', { name: '分享前摘要' });
    await expect(summary).toContainText(kind);
    const event = page.waitForEvent('download');
    await summary.getByRole('button', { name: '确认生成分享链接' }).click();
    await acceptExportConsent(page);
    const file = await inspectFile(await text(await event), integrity);
    expect(file.single?.resultSnapshot).toMatchObject({ kind: 'evaluation', contentType: kind });
    await expect(page.getByRole('textbox', { name: '分享 URL' })).toHaveCount(0);
    await expect(page.getByText(/没有截断链接/)).toBeVisible();
    expect(errors).toEqual([]);
  });

test('T1013 cancelled safety readback leaves original DB; T919 real backup port readback gates clear', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const json = await backup(page);
  await upload(page, json);
  const before = await records(page);
  const first = page.waitForEvent('download');
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  await acceptExportConsent(page);
  await first;
  await page.getByRole('button', { name: '取消破坏性操作' }).click();
  await expect(page.getByText(/SAFETY_BACKUP_NOT_CONFIRMED/)).toBeVisible();
  expect(await records(page)).toEqual(before);
  await page.getByRole('button', { name: '关闭预览' }).click();
  await page.getByRole('button', { name: '清除全部本地数据', exact: true }).click();
  await page.getByRole('button', { name: '已了解范围，继续' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '先导出完整备份再清除' }).click();
  await acceptExportConsent(page);
  const safety = await text(await download);
  expect(await records(page)).toEqual(before);
  await page.getByLabel('回读安全备份').setInputFiles({
    name: 'safe.json',
    mimeType: 'application/json',
    buffer: Buffer.from(safety),
  });
  await expect(page.getByText(/本地用户数据已清除/)).toBeVisible();
  expect(await records(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('T1007 wait-analysis long URL exports its full result without automatically saving', async ({
  page,
}) => {
  const errors = observe(page);
  await legal(page);
  await page.getByRole('button', { name: /撤回胡牌张/u }).click();
  await page
    .getByRole('region', { name: '听牌分析', exact: true })
    .getByRole('button', { name: '开始分析', exact: true })
    .click();
  await expect(page.locator('.ready-primary-mode')).toBeVisible();
  await page.evaluate(() => history.replaceState(null, '', `/${'w'.repeat(9000)}${location.hash}`));
  await page.getByRole('button', { name: '分享链接', exact: true }).click();
  const summary = page.getByRole('dialog', { name: '分享前摘要' });
  await expect(summary).toContainText('ready-analysis');
  const download = page.waitForEvent('download');
  await summary.getByRole('button', { name: '确认生成分享链接' }).click();
  await acceptExportConsent(page);
  const p = await inspectFile(await text(await download), integrity);
  expect(p.single?.format).toBe('mahjong-example');
  expect(p.single?.resultSnapshot).toMatchObject({
    kind: 'ready-analysis',
    preset: { kind: 'wait-analysis' },
  });
  expect(await records(page)).toEqual([]);
  await expect(page.getByRole('textbox', { name: '分享 URL' })).toHaveCount(0);
  await page.getByRole('button', { name: '复制结果', exact: true }).first().click();
  await expect(page.getByRole('textbox', { name: '结果文字' }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('T1013/T1014 real second-tab takeover invalidates pending safety readback before final confirmation', async ({
  page,
  context,
}) => {
  const errors = observe(page);
  await legal(page);
  await save(page);
  await page.goto('/#/settings');
  const json = await backup(page);
  await upload(page, json);
  const before = await records(page);
  let confirmed = false;
  page.on('dialog', async (d) => {
    confirmed = true;
    await d.dismiss();
  });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '覆盖恢复', exact: true }).click();
  await acceptExportConsent(page);
  const safe = await text(await download);
  const other = await context.newPage();
  const otherErrors = observe(other);
  await other.goto('/#/calculator');
  await other.getByRole('button', { name: '在此窗口继续编辑' }).click();
  await expect(other.getByRole('button', { name: '继续上次牌面', exact: true })).toBeVisible();
  await page
    .getByLabel('回读安全备份')
    .setInputFiles({ name: 'safe.json', mimeType: 'application/json', buffer: Buffer.from(safe) });
  await expect(page.getByText(/操作未完成：/)).toBeVisible();
  expect(confirmed).toBe(false);
  expect(await records(page)).toEqual(before);
  await page.goto('/#/calculator');
  await expect(
    page.getByText('已在另一窗口编辑；当前计算器只读，未保存输入仍保留在本窗口。'),
  ).toBeVisible();
  expect(errors).toEqual([]);
  expect(otherErrors).toEqual([]);
});
