import { createCalculatorDocument } from '../../domain/mahjong';
import type { RulePackageDefinition } from '../../domain/rules/rule-package';
import { parseBackupData, type BackupData } from '../../schemas/data-transfer/file-schema';
import type { CalculatorStore } from '../calculator/calculator-store';
import type {
  createCalculatorReplaceGuard,
  ReplaceCalculatorConfirmation,
} from '../calculator/replace-calculator';
import type { DraftController } from '../persistence/draft-controller';
import type { StorageCapability } from '../persistence/storage-capability';
import type { PersistedCalculatorState, SavedExampleRecord } from '../examples/persistence-models';
import type { RuleRepository } from '../rules/rule-repository';
import type { DataTransferPort, FileExportPort, IntegrityPort } from './ports';
import {
  canonicalJson,
  createFullBackup,
  createSelectedBackup,
  inspectFile,
  ruleFromSnapshot,
  type FilePreview,
} from './exchange-files';
import { createAppStore } from '../state/create-app-store';

/** Foreign identities never confer local overwrite authority, including embedded edit origins. */
export function remapBackup(data: BackupData, nextId: () => string): BackupData {
  const mapping = new Map<string, string>();
  const local = (foreign: string): string => {
    const known = mapping.get(foreign);
    if (known !== undefined) return known;
    const fresh = nextId();
    mapping.set(foreign, fresh);
    return fresh;
  };
  const calc = (value: PersistedCalculatorState) => ({
    ...value,
    source:
      value.source.kind === 'saved-example'
        ? { ...value.source, exampleId: local(value.source.exampleId) }
        : value.source,
  });
  const record = (r: SavedExampleRecord) => ({
    ...r,
    id: local(r.id),
    calculator: calc(r.calculator),
  });
  return parseBackupData({
    savedExamples: data.savedExamples.map(record),
    trashExamples: data.trashExamples.map((r) => ({ ...record(r), trashedAt: r.trashedAt })),
    draft:
      data.draft === null
        ? null
        : {
            ...data.draft,
            calculator: { ...calc(data.draft.calculator), revision: 0 },
            editingOrigin:
              data.draft.editingOrigin === null ? null : record(data.draft.editingOrigin),
          },
    settings: data.settings,
    ruleSnapshots: data.ruleSnapshots.map((s) => ({ ...s, snapshotId: local(s.snapshotId) })),
  });
}
export function createDataTransferService(
  input: Readonly<{
    calculator: CalculatorStore;
    rules: RuleRepository;
    replaceGuard: ReturnType<typeof createCalculatorReplaceGuard>;
    storage: StorageCapability;
    drafts: Pick<
      DraftController,
      | 'canEdit'
      | 'editorIdentity'
      | 'protectCurrentDraft'
      | 'flush'
      | 'suspend'
      | 'resume'
      | 'reloadAfterImport'
    >;
    data: DataTransferPort;
    integrity: IntegrityPort;
    files: FileExportPort;
    engineVersion: string;
    canUseRule: (rule: RulePackageDefinition) => boolean;
    id: () => string;
    now: () => string;
  }>,
) {
  const issued = new WeakMap<
    FilePreview,
    {
      text: string;
      document: ReturnType<CalculatorStore['getState']>['document'];
      editor: string;
      baseline: BackupData | null;
    }
  >();
  let busy = false;
  const exportRecords = new WeakMap<SavedExampleRecord, string>();
  const safety = createAppStore<{ pending: boolean }>(() => ({ pending: false }));
  let confirmation: { text: string; resolve: () => void; reject: (error: Error) => void } | null =
    null;
  function cancelSafetyBackup() {
    confirmation?.reject(new Error('SAFETY_BACKUP_NOT_CONFIRMED'));
    confirmation = null;
    safety.setState({ pending: false });
  }
  async function exactRule(snapshot: RulePackageDefinition) {
    const installed = await input.rules.getInstalledRule({
      ruleId: snapshot.manifest.ruleId,
      ruleVersion: snapshot.manifest.ruleVersion,
    });
    const minimal = Object.fromEntries(
      Object.entries(installed).filter(([key]) => key !== 'encyclopedia'),
    );
    const provided = Object.fromEntries(
      Object.entries(snapshot).filter(([key]) => key !== 'encyclopedia'),
    );
    if (canonicalJson(minimal) !== canonicalJson(provided))
      throw new Error('EXACT_RULE_CONTENT_MISMATCH');
    return installed;
  }
  async function check(text: string) {
    const preview = await inspectFile(text, input.integrity);
    if (preview.single !== null) {
      const file = preview.single;
      const snapshot = ruleFromSnapshot(file.ruleSnapshot);
      try {
        const rule = await exactRule(snapshot);
        if (file.engineVersion !== input.engineVersion || !input.canUseRule(rule))
          throw new Error('INCOMPATIBLE');
      } catch {
        return Object.freeze({
          ...preview,
          kind: 'read-only' as const,
          warning: 'Exact Rule / Engine 不兼容；仅展示文件历史事实，不重算、不替换。',
        });
      }
    }
    let rulesAvailable = true;
    if (preview.backup !== null) {
      try {
        for (const s of preview.backup.ruleSnapshots) await exactRule(ruleFromSnapshot(s.payload));
      } catch {
        rulesAvailable = false;
      }
    }
    // Unsupported history may be viewed but must not silently enter the writable database.
    if (
      preview.backup !== null &&
      (!rulesAvailable ||
        preview.backup.ruleSnapshots.some((s) => !input.canUseRule(ruleFromSnapshot(s.payload))) ||
        [
          ...preview.backup.savedExamples,
          ...(preview.backup.scope === 'full' ? preview.backup.trashExamples : []),
          ...(preview.backup.scope === 'full' && preview.backup.draft?.editingOrigin
            ? [preview.backup.draft.editingOrigin]
            : []),
        ].some((r) => r.engineVersion !== input.engineVersion))
    )
      return Object.freeze({
        ...preview,
        kind: 'read-only' as const,
        warning: '备份含不兼容 Engine / Rule；完整文件只读保留，不写入本地。',
      });
    return preview;
  }
  async function preview(text: string) {
    const document = input.calculator.getState().document;
    const editor = input.drafts.editorIdentity();
    const value = await check(text);
    // Observe only; preview never flushes or writes external input.
    const baseline =
      value.kind === 'backup' && input.storage.state.getState().mode === 'persistent'
        ? await input.data.read()
        : null;
    issued.set(value, { text, document, editor, baseline });
    return value;
  }
  async function validated(value: FilePreview) {
    const issuedPreview = issued.get(value);
    if (issuedPreview === undefined) throw new Error('IMPORT_PREVIEW_REQUIRED');
    const checked = await check(issuedPreview.text);
    if (checked.kind === 'read-only') throw new Error('IMPORT_READ_ONLY');
    if (
      input.calculator.getState().document !== issuedPreview.document ||
      input.drafts.editorIdentity() !== issuedPreview.editor
    )
      throw new Error('IMPORT_EDITOR_CHANGED');
    return checked;
  }
  async function exportData(data: BackupData, requireReadback = false) {
    const file = await createFullBackup(data, input.integrity, input.now());
    const text = canonicalJson(file);
    const checked = await inspectFile(text, input.integrity);
    if (checked.kind !== 'backup') throw new Error('BACKUP_VERIFICATION_FAILED');
    await input.files.write('mahjong-backup.json', text, () => {
      input.storage.requirePersistence();
      return Promise.resolve();
    });
    if (requireReadback) {
      if (confirmation !== null) throw new Error('SAFETY_BACKUP_BUSY');
      await new Promise<void>((resolve, reject) => {
        confirmation = { text, resolve, reject };
        safety.setState({ pending: true });
      });
    }
    return text;
  }
  return Object.freeze({
    preview,
    async listExportable() {
      const records = await input.data.listSaved();
      records.forEach((r) => exportRecords.set(r, canonicalJson(r)));
      return records;
    },
    async exportSelected(records: readonly SavedExampleRecord[]) {
      if (!records.length || records.some((r) => exportRecords.get(r) !== canonicalJson(r)))
        throw new Error('EXPORT_SELECTION_REQUIRED');
      const data = await input.data.readSelected(records);
      const file = await createSelectedBackup(data, input.integrity, input.now());
      const text = canonicalJson(file);
      if ((await inspectFile(text, input.integrity)).kind !== 'backup')
        throw new Error('EXPORT_INVALID');
      await input.files.write('mahjong-selected.json', text, async () => {
        if (canonicalJson(await input.data.readSelected(records)) !== canonicalJson(data))
          throw new Error('EXPORT_SELECTION_CHANGED');
      });
    },
    safety,
    cancelSafetyBackup,
    async verifySafetyBackup(text: string) {
      const pending = confirmation;
      if (pending === null) throw new Error('NO_PENDING_SAFETY_BACKUP');
      const checked = await inspectFile(text, input.integrity);
      if (
        checked.kind !== 'backup' ||
        checked.backup === null ||
        checked.backup.scope !== 'full' ||
        canonicalJson(checked.backup) !== pending.text
      )
        throw new Error('SAFETY_BACKUP_MISMATCH');
      if (confirmation !== pending) throw new Error('SAFETY_BACKUP_EXPIRED');
      confirmation = null;
      safety.setState({ pending: false });
      pending.resolve();
    },
    async exportSafetyBackup() {
      input.storage.requirePersistence();
      const before = await input.data.read();
      await exportData(before, true);
      await input.data.assertCurrent(before);
    },
    async exportFullBackup() {
      // A quota failure can leave the database readable but the persisted Draft stale.
      input.storage.requirePersistence();
      await input.drafts.flush();
      input.storage.requirePersistence();
      await exportData(await input.data.read());
    },
    async openSingle(value: FilePreview, confirm: ReplaceCalculatorConfirmation) {
      const checked = await validated(value);
      const file = checked.single;
      if (file === null) throw new Error('SINGLE_EXAMPLE_REQUIRED');
      const rule = await exactRule(ruleFromSnapshot(file.ruleSnapshot));
      input.storage.requirePersistence(); // Cannot protect a local draft in Temporary Mode.
      return input.replaceGuard.prepareToReplaceCalculator('import', confirm, () => {
        if (input.drafts.editorIdentity() !== issued.get(value)?.editor)
          throw new Error('IMPORT_EDITOR_CHANGED');
        return {
          rulePackage: rule,
          document: createCalculatorDocument({
            ...file.calculator,
            source: { kind: 'imported' },
            revision: input.calculator.getState().document.revision + 1,
          }),
        };
      });
    },
    async importBackup(
      value: FilePreview,
      mode: 'merge' | 'restore',
      confirm: () => boolean | Promise<boolean>,
    ) {
      if (busy) throw new Error('IMPORT_BUSY');
      busy = true;
      let suspended = false;
      const document = input.calculator.getState().document;
      try {
        const checked = await validated(value);
        if (checked.backup === null) throw new Error('FULL_BACKUP_REQUIRED');
        if (mode === 'restore' && checked.backup.scope !== 'full')
          throw new Error('SELECTED_CANNOT_RESTORE');
        input.storage.requirePersistence();
        const previewBaseline = issued.get(value)?.baseline;
        if (previewBaseline === null || previewBaseline === undefined)
          throw new Error('IMPORT_PREVIEW_REQUIRED');
        await input.data.assertCurrent(previewBaseline);
        if (!input.drafts.canEdit() || input.calculator.getState().document !== document)
          throw new Error('IMPORT_EDITOR_CHANGED');
        await input.drafts.protectCurrentDraft(document);
        await input.data.assertCurrent(previewBaseline);
        const before = await input.data.read();
        // Must finish and verify the actual safety export before preparing a destructive transaction.
        if (mode === 'restore') await exportData(before, true);
        await input.data.assertCurrent(before);
        if (
          !input.drafts.canEdit() ||
          input.calculator.getState().document !== document ||
          input.drafts.editorIdentity() !== issued.get(value)?.editor
        )
          throw new Error('IMPORT_EDITOR_CHANGED');
        if (!(await confirm())) return false;
        if (!input.drafts.canEdit() || input.calculator.getState().document !== document)
          throw new Error('IMPORT_EDITOR_CHANGED');
        await input.drafts.protectCurrentDraft(document);
        await input.data.assertCurrent(before);
        await input.drafts.suspend();
        suspended = true;
        input.storage.requirePersistence();
        // Merge staging retains local-only fields; they are never added to a Selected file.
        const staged = remapBackup(
          checked.backup.scope === 'full'
            ? checked.backup
            : {
                savedExamples: checked.backup.savedExamples,
                ruleSnapshots: checked.backup.ruleSnapshots,
                trashExamples: [],
                draft: null,
                settings: before.settings,
              },
          input.id,
        );
        await input.data.commit(staged, before, mode);
        if (mode === 'restore') await input.drafts.reloadAfterImport();
        return true;
      } finally {
        if (suspended) input.drafts.resume();
        busy = false;
      }
    },
  });
}
export type DataTransferService = ReturnType<typeof createDataTransferService>;
