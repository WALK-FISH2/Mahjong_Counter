import { createAppStore } from '../state/create-app-store';
import { inspectFile } from './exchange-files';
import type { FileExportPort, IntegrityPort } from './ports';

export type ExportKind = 'full' | 'selected' | 'single';
export const EXPORT_DISCLOSURE =
  '文件是普通 JSON / 可解析数据，未加密。压缩、Base64 和 hash 都不是加密；Integrity hash 仅检查完整性，不验证来源身份。文件不是密码保护或加密备份。分享或上传前请检查内容；由你负责保管文件和选择分享对象，高敏感环境请自行选择安全存储位置。';
export const EXPORT_RANGES: Record<ExportKind, string> = {
  full: '完整备份：包含已保存牌例、回收站、当前草稿、设置、规则调整、历史结果和必要规则快照；不包含运行时编辑锁、Undo、Worker、可重新下载规则包或 PWA 缓存。',
  selected:
    '选择性导出：仅包含你选择的牌例及其必要规则快照（含历史结果与规则调整），不包含其他牌例、草稿、回收站和设置。不是完整设备备份，不能用于覆盖恢复或安全备份证明。',
  single:
    '单牌例：包含本次牌面、条件、规则调整、历史结果和必要规则快照；不包含其他牌例、草稿、回收站或设置。',
};
export function createExportDisclosure(files: FileExportPort, integrity: IntegrityPort) {
  const state = createAppStore<{ pending: ExportKind | null }>(() => ({ pending: null }));
  let resolve: ((accepted: boolean) => void) | null = null;
  function answer(value: boolean) {
    resolve?.(value);
    resolve = null;
    state.setState({ pending: null });
  }
  const port: FileExportPort = {
    async write(name, text, verify) {
      if (resolve) throw new Error('EXPORT_DISCLOSURE_BUSY');
      const preview = await inspectFile(text, integrity);
      if (preview.kind === 'read-only') throw new Error('EXPORT_INVALID');
      const kind = preview.single !== null ? 'single' : preview.backup?.scope;
      if (!kind) throw new Error('EXPORT_INVALID');
      if (resolve) throw new Error('EXPORT_DISCLOSURE_BUSY');
      const accepted = await new Promise<boolean>((done) => {
        resolve = done;
        state.setState({ pending: kind });
      });
      if (!accepted) throw new Error('EXPORT_CANCELLED');
      await verify?.();
      await files.write(name, text);
    },
  };
  return { state, port, confirm: () => answer(true), cancel: () => answer(false) };
}
export type ExportDisclosureService = ReturnType<typeof createExportDisclosure>;
