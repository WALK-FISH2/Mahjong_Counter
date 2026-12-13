import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { ShareDialog } from '../share/ShareDialog';
import { useNavigate } from 'react-router-dom';
import type { DataTransferService } from '../../application/data-transfer/data-transfer-service';
import {
  singlePreviewPayload,
  type FilePreview,
} from '../../application/data-transfer/exchange-files';
import { formatShareText } from '../../application/result-text/result-text-formatter';
import { FILE_INPUT_LIMITS } from '../../schemas/external-input/resources';
import type { SavedExampleRecord } from '../../application/examples/persistence-models';

export function DataTransferPanel({ service }: Readonly<{ service: DataTransferService }>) {
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [records, setRecords] = useState<readonly SavedExampleRecord[] | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const navigate = useNavigate();
  const safety = useStore(service.safety);
  useEffect(() => () => service.cancelSafetyBackup(), [service]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setNotice(
        `操作未完成：${error instanceof Error ? error.message : 'FILE_OPERATION_FAILED'}；未报告导入成功。`,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="备份与导入">
      <h2>备份与导入</h2>
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setRecords(await service.listExportable());
            setSelection(new Set());
          })
        }
      >
        选择牌例导出
      </button>
      {records !== null && (
        <section aria-label="选择性导出">
          <p>仅选择已保存牌例；不支持选择草稿、回收站或设置。</p>
          {records.length === 0 && <p>没有可导出的已保存牌例。</p>}
          {records.map((r, i) => (
            <label key={r.id} style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={selection.has(r.id)}
                disabled={busy}
                onChange={(e) => {
                  const next = new Set(selection);
                  if (e.target.checked) next.add(r.id);
                  else next.delete(r.id);
                  setSelection(next);
                }}
              />
              {i + 1}. {r.name}
            </label>
          ))}
          <button
            disabled={busy || selection.size === 0}
            onClick={() =>
              void run(async () => {
                await service.exportSelected(records.filter((r) => selection.has(r.id)));
                setNotice('所选牌例文件已生成，请确认下载已保存。');
              })
            }
          >
            导出所选牌例
          </button>
          <button
            disabled={busy}
            onClick={() => {
              setRecords(null);
              setSelection(new Set());
            }}
          >
            取消选择
          </button>
        </section>
      )}
      {safety.pending && (
        <ShareDialog title="校验安全备份" onClose={service.cancelSafetyBackup}>
          <p>
            尚未覆盖或清除数据。请选择刚下载的
            mahjong-backup.json；回读内容与当前安全备份完全一致后才继续。
          </p>
          <label>
            回读安全备份{' '}
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file)
                  void (async () => {
                    if (file.size > FILE_INPUT_LIMITS.bytes)
                      throw new Error('EXTERNAL_FILE_TOO_LARGE');
                    await service.verifySafetyBackup(await file.text());
                  })().catch((error) =>
                    setNotice(
                      `安全备份校验失败：${error instanceof Error ? error.message : 'INVALID_FILE'}`,
                    ),
                  );
              }}
            />
          </label>
          <button onClick={service.cancelSafetyBackup}>取消破坏性操作</button>
        </ShareDialog>
      )}
      <p>
        完整备份包含已保存牌例、回收站、唯一草稿、设置与规则快照，请妥善保管。JSON 不加密；Hash
        仅用于完整性校验，不证明来源。
      </p>
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await service.exportFullBackup();
            setNotice('完整备份已生成，请确认下载文件已保存。');
          })
        }
      >
        导出完整备份
      </button>
      <label>
        预览导入文件{' '}
        <input
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            setPreview(null);
            if (file)
              void run(async () => {
                if (file.size > FILE_INPUT_LIMITS.bytes) throw new Error('EXTERNAL_FILE_TOO_LARGE');
                setPreview(await service.preview(await file.text()));
              });
          }}
        />
      </label>
      {notice !== null && <p role="status">{notice}</p>}
      {preview !== null && (
        <section aria-label="文件隔离预览">
          <h3>文件隔离预览</h3>
          <p>未写入外部文件数据。结果是文件提供的历史事实，不是本地已验证结果。</p>
          {preview.warning !== null && <p role="alert">{preview.warning}</p>}
          {preview.single !== null && (
            <>
              <p>
                mahjong-example / version {preview.single.version} / Engine{' '}
                {preview.single.engineVersion}
              </p>
              <pre style={{ whiteSpace: 'pre-wrap' }}>
                {formatShareText(singlePreviewPayload(preview.single), 'detailed')}
              </pre>
              {preview.kind === 'single' && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await service.openSingle(preview, () =>
                        window.confirm(
                          '保护当前本地草稿后，替换计算器输入？文件结果不会成为本地计算结果，也不会自动保存牌例。',
                        ),
                      );
                      if (result.status === 'replaced') void navigate('/calculator');
                      else setNotice(`未打开：${result.status}`);
                    })
                  }
                >
                  临时打开到计算器
                </button>
              )}
            </>
          )}
          {preview.backup !== null && (
            <>
              <p>
                mahjong-backup / version {preview.backup.version} / App {preview.backup.appVersion}
              </p>
              <p>
                已保存 {preview.backup.savedExamples.length}；规则快照{' '}
                {preview.backup.ruleSnapshots.length}；范围 {preview.backup.scope}。
                {preview.backup.scope === 'full'
                  ? `回收站 ${preview.backup.trashExamples.length}；草稿 ${preview.backup.draft === null ? 0 : 1}；含设置。`
                  : '仅所选牌例，不含草稿、回收站或设置；不能覆盖恢复或作为安全备份。'}
              </p>
              <p>
                {preview.backup.scope === 'full'
                  ? '合并只增加牌例、回收站和规则快照，保留本地唯一草稿与设置。要使用文件中的草稿与设置，请选择覆盖恢复。'
                  : '合并仅增加所选牌例和必要规则快照，不改变本地草稿、回收站和设置。'}
              </p>
              <p>此备份可能已导入过；重复导入不会覆盖，但可能产生重复记录。</p>
              {preview.backup.scope === 'full' && (
                <p>
                  覆盖恢复会替换本地牌例、回收站、草稿、设置与规则快照。先生成并回读校验当前安全备份；取消、失败或文件不一致则不覆盖。
                </p>
              )}
              {preview.kind === 'backup' &&
                (preview.backup.scope === 'full'
                  ? (['merge', 'restore'] as const)
                  : (['merge'] as const)
                ).map((mode) => (
                  <button
                    key={mode}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const done = await service.importBackup(preview, mode, () =>
                          window.confirm(
                            mode === 'merge'
                              ? '确认合并？允许同名或重复记录；本地草稿和设置不变。'
                              : '安全备份已回读校验，最终确认覆盖恢复？任何失败均停止覆盖。',
                          ),
                        );
                        setNotice(
                          done
                            ? mode === 'merge'
                              ? '合并导入完成。'
                              : '覆盖恢复完成。请前往计算器选择恢复导入草稿。'
                            : '已取消，未导入。',
                        );
                      })
                    }
                  >
                    {mode === 'merge' ? '合并导入' : '覆盖恢复'}
                  </button>
                ))}
            </>
          )}
          <details>
            <summary>完整原文件（只读保留）</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{preview.raw}</pre>
          </details>
          <button disabled={busy} onClick={() => setPreview(null)}>
            关闭预览
          </button>
        </section>
      )}
    </section>
  );
}
