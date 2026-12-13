// @vitest-environment node
import { createExportDisclosure } from './export-disclosure';
import type { FileExportPort } from './ports';
import { parseSavedExample } from '../../schemas/persistence/saved-example-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { batch21Fixture } from '../../test/helpers/batch-21-fixture';

import { LocalPreferences } from '../../infrastructure/preferences/local-preferences';
import { DexieDataTransfer } from '../../infrastructure/db/dexie-data-transfer';
import { sha256Integrity } from '../../infrastructure/data-transfer/json-files';
import {
  canonicalJson,
  createFullBackup,
  createSelectedBackup,
  createSingleExample,
  inspectFile,
  withIntegrity,
} from './exchange-files';
import { createDataTransferService } from './data-transfer-service';
import { createCalculatorReplaceGuard } from '../calculator/replace-calculator';

import { captureFormalShare } from '../share/share-service';
import { SavedExampleError } from '../examples/saved-example-repository';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0)) await f();
});
async function fixture() {
  const base = batch21Fixture();
  cleanup.push(() => base.dispose());
  await base.controller.start();
  await base.store.getState().startAnalysis();
  let raw: string | null = null;
  const preferences = new LocalPreferences(() => ({
    getItem: () => raw,
    setItem: (_k, v) => {
      raw = v;
    },
    removeItem: () => {
      raw = null;
    },
  }));
  let serial = 0;
  const control = { fault: '', exportFailure: false, downloads: [] as string[] };
  const port = new DexieDataTransfer({
    db: base.db,
    preferences,
    storage: base.storage,
    draftRule: () => Promise.resolve(base.store.getState().rulePackage),
    fence: () => base.controller.clearFence(),
    id: () => `local-${++serial}`,
    now: () => Date.now(),
    fault: (p) => {
      if (p === control.fault) throw new Error('INJECTED_TRANSACTION_FAILURE');
    },
  });
  const filePort: FileExportPort = {
    write: async (_name, text, verify) => {
      await verify?.();
      if (control.exportFailure) throw new Error('EXPORT_FAILED');
      control.downloads.push(text);
    },
  };
  const service = createDataTransferService({
    calculator: base.store,
    rules: base.rules,
    replaceGuard: createCalculatorReplaceGuard(
      base.store,
      { protectBeforeReplacement: (d) => base.controller.protectCurrentDraft(d) },
      base.controller.canEdit,
    ),
    storage: base.storage,
    drafts: base.controller,
    data: port,
    integrity: sha256Integrity,
    files: filePort,
    engineVersion: '0.1.0',
    canUseRule: () => true,
    now: () => new Date().toISOString(),
    id: () => `import-${++serial}`,
  });
  return { ...base, preferences, port, transfer: service, control, filePort };
}

describe('Batch 23A selected backup / disclosure', () => {
  it.each([1, 2])(
    'exports %i explicit Saved with deduplicated exact closure and no private extras',
    async (count) => {
      const f = await fixture();
      await f.service.save('same');
      await f.service.save('same');
      const trash = await f.service.save('trash');
      await f.service.trash(trash);
      const all = await f.transfer.listExportable();
      await f.transfer.exportSelected(all.slice(0, count));
      const p = await inspectFile(f.control.downloads[0]!, sha256Integrity);
      expect(p.backup?.scope).toBe('selected');
      expect(p.backup?.version).toBe(2);
      expect(p.backup?.savedExamples.map((r) => r.id)).toEqual(
        all.slice(0, count).map((r) => r.id),
      );
      expect(p.backup?.ruleSnapshots).toHaveLength(1);
      for (const key of ['draft', 'settings', 'trashExamples', 'lease', 'writeToken', 'history'])
        expect(p.backup).not.toHaveProperty(key);
      await f.controller.flush();
      const incoming = await f.transfer.preview(f.control.downloads[0]!);
      const before = await f.port.read();
      await expect(f.transfer.importBackup(incoming, 'restore', () => true)).rejects.toThrow(
        'SELECTED_CANNOT_RESTORE',
      );
      expect(await f.port.read()).toEqual(before);
      expect(await f.transfer.importBackup(incoming, 'merge', () => true)).toBe(true);
      expect(await f.db.savedExamples.count()).toBe(2 + count);
      expect(
        new Set((await f.db.savedExamples.toArray()).map(parseSavedExample).map((r) => r.id)).size,
      ).toBe(2 + count);
      const after = await f.port.read();
      expect(after.draft).toEqual(before.draft);
      expect(after.trashExamples).toEqual(before.trashExamples);
      expect(after.settings).toEqual(before.settings);
    },
  );
  it('Selected imports into an empty device and all imported identities are new', async () => {
    const f = await fixture();
    await f.service.save('one');
    await f.transfer.exportSelected(await f.transfer.listExportable());
    const target = await fixture();
    await target.controller.flush();
    const p = await target.transfer.preview(f.control.downloads[0]!);
    expect(await target.transfer.importBackup(p, 'merge', () => true)).toBe(true);
    const result = await target.db.savedExamples.toArray();
    expect(result).toHaveLength(1);
    expect(result[0]).not.toHaveProperty('id', p.backup?.savedExamples[0]?.id);
    const imported = await target.port.read();
    expect(imported.ruleSnapshots).toHaveLength(1);
    expect(imported.ruleSnapshots[0]?.snapshotId).not.toBe(p.backup?.ruleSnapshots[0]?.snapshotId);
    expect(imported.savedExamples[0]?.resultSnapshot).toEqual(
      p.backup?.savedExamples[0]?.resultSnapshot,
    );
    expect(await target.snapshots.load(imported.savedExamples[0]!)).not.toBeNull();
  });
  it('empty database, empty/forged selection and missing snapshots never download', async () => {
    const f = await fixture();
    expect(await f.transfer.listExportable()).toEqual([]);
    await expect(f.transfer.exportSelected([])).rejects.toThrow('SELECTION');
    const r = await f.service.save('one');
    await expect(f.transfer.exportSelected([r])).rejects.toThrow('SELECTION');
    const selected = await f.transfer.listExportable();
    await f.db.ruleSnapshots.clear();
    await expect(f.transfer.exportSelected(selected)).rejects.toThrow('SNAPSHOT_MISSING');
    expect(f.control.downloads).toEqual([]);
  });
  it.each(['modified', 'deleted'])(
    'refuses a %s selected record instead of changing selection silently',
    async (change) => {
      const f = await fixture();
      const r = await f.service.save('one');
      const selected = await f.transfer.listExportable();
      if (change === 'deleted') await f.db.savedExamples.delete(r.id);
      else await f.db.savedExamples.put({ ...r, name: 'changed' });
      await expect(f.transfer.exportSelected(selected)).rejects.toThrow('SELECTION_CHANGED');
      expect(f.control.downloads).toEqual([]);
      expect(f.storage.state.getState().mode).toBe('persistent');
    },
  );
  it('Temporary Mode and export failures cannot report a file', async () => {
    const f = await fixture();
    await f.service.save('one');
    const records = await f.transfer.listExportable();
    f.control.exportFailure = true;
    await expect(f.transfer.exportSelected(records)).rejects.toThrow('EXPORT_FAILED');
    f.storage.fail(new SavedExampleError('STORAGE_UNAVAILABLE'));
    await expect(f.transfer.exportSelected(records)).rejects.toThrow();
    await expect(f.transfer.listExportable()).rejects.toThrow();
    expect(f.control.downloads).toEqual([]);
  });
  it('Temporary Mode refuses even readable Full and Safety data before any download', async () => {
    const f = await fixture();
    await f.service.save('local');
    await f.controller.flush();
    f.storage.fail(new SavedExampleError('STORAGE_QUOTA'));
    f.store.getState().removeWinningTile();
    const read = vi.spyOn(f.port, 'read');
    await expect(f.transfer.exportFullBackup()).rejects.toThrow('STORAGE_UNAVAILABLE');
    await expect(f.transfer.exportSafetyBackup()).rejects.toThrow('STORAGE_UNAVAILABLE');
    expect(read).not.toHaveBeenCalled();
    expect(f.transfer.safety.getState().pending).toBe(false);
    expect(f.control.downloads).toEqual([]);
  });
  it('uses one readonly transaction for both Saved records and the dependency closure', async () => {
    const f = await fixture();
    await f.service.save('a');
    await f.service.save('b');
    const selection = await f.transfer.listExportable();
    const reads = new Set<string>();
    const transactions = new Set<unknown>();
    for (const table of [f.db.savedExamples, f.db.ruleSnapshots]) {
      table.hook('reading', (record) => {
        reads.add(table.name);
        const transaction = Dexie.currentTransaction;
        expect(transaction?.mode).toBe('readonly');
        transactions.add(transaction);
        return record;
      });
    }
    const data = await f.port.readSelected(selection);
    expect(data.savedExamples).toEqual(selection);
    expect(data.ruleSnapshots).toHaveLength(1);
    expect(reads).toEqual(new Set(['savedExamples', 'ruleSnapshots']));
    expect(transactions.size).toBe(1);
  });
  it('legacy v1 only normalizes a strict Full; v2 always requires scope', async () => {
    const f = await fixture();
    await f.service.save('one');
    await f.controller.flush();
    const full = await createFullBackup(
      await f.port.read(),
      sha256Integrity,
      new Date().toISOString(),
    );
    expect(full.scope).toBe('full');
    expect(full.version).toBe(2);
    const { scope, ...rest } = full;
    void scope;
    const legacy = await withIntegrity({ ...rest, version: 1 }, sha256Integrity);
    const p = await f.transfer.preview(canonicalJson(legacy));
    expect(p.raw).toBe(canonicalJson(legacy));
    await expect(f.transfer.preview(canonicalJson({ ...legacy, scope: 'full' }))).rejects.toThrow(
      'FILE_INTEGRITY_FAILED',
    );
    expect(p.backup?.scope).toBe('full');
    expect(p.backup?.version).toBe(1);
    expect(await f.transfer.importBackup(p, 'merge', () => true)).toBe(true);
    expect(
      (
        await inspectFile(
          canonicalJson(await withIntegrity(rest, sha256Integrity)),
          sha256Integrity,
        )
      ).kind,
    ).toBe('read-only');
    const selected = await createSelectedBackup(
      await f.port.readSelected(await f.port.listSaved()),
      sha256Integrity,
      new Date().toISOString(),
    );
    expect(
      (
        await inspectFile(
          canonicalJson(await withIntegrity({ ...selected, version: 1 }, sha256Integrity)),
          sha256Integrity,
        )
      ).kind,
    ).toBe('read-only');
  });
  it('Selected cannot serve as a Full safety proof even through a direct application call', async () => {
    const f = await fixture();
    await f.service.save('one');
    await f.controller.flush();
    await f.transfer.exportSelected(await f.transfer.listExportable());
    const selected = f.control.downloads[0]!;
    const outcome = f.transfer.exportSafetyBackup().catch((error: unknown) => error);
    await vi.waitFor(() => expect(f.transfer.safety.getState().pending).toBe(true));
    await expect(f.transfer.verifySafetyBackup(selected)).rejects.toThrow('SAFETY_BACKUP_MISMATCH');
    f.transfer.cancelSafetyBackup();
    expect(await outcome).toBeInstanceOf(Error);
    expect(await f.db.savedExamples.count()).toBe(1);
  });
  it('legacy v1 Full restore still requires a new v2 Full safety backup and verified readback', async () => {
    const f = await fixture();
    const old = await f.service.save('legacy');
    await f.controller.flush();
    const full = await createFullBackup(
      await f.port.read(),
      sha256Integrity,
      new Date().toISOString(),
    );
    const { scope, ...rest } = full;
    void scope;
    const legacy = await withIntegrity({ ...rest, version: 1 }, sha256Integrity);
    const p = await f.transfer.preview(canonicalJson(legacy));
    const confirm = vi.fn(() => true);
    const pending = f.transfer.importBackup(p, 'restore', confirm);
    await vi.waitFor(() => expect(f.transfer.safety.getState().pending).toBe(true));
    expect(confirm).not.toHaveBeenCalled();
    const safety = f.control.downloads[0]!;
    expect((await inspectFile(safety, sha256Integrity)).backup).toMatchObject({
      version: 2,
      scope: 'full',
    });
    await f.transfer.verifySafetyBackup(safety);
    expect(await pending).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    const after = await f.port.read();
    expect(after.savedExamples).toHaveLength(1);
    expect(after.savedExamples[0]?.id).not.toBe(old.id);
    expect(after.savedExamples[0]?.resultSnapshot).toEqual(old.resultSnapshot);
    expect(f.controller.state.getState().pending).not.toBeNull();
  });
  it('Selected schema rejects forbidden fields, missing/duplicate closure and wrong format versions', async () => {
    const f = await fixture();
    await f.service.save('one');
    const selected = await createSelectedBackup(
      await f.port.readSelected(await f.port.listSaved()),
      sha256Integrity,
      new Date().toISOString(),
    );
    for (const change of [
      { draft: null },
      { trashExamples: [] },
      { settings: (await f.port.read()).settings },
      { singleExampleFormatVersion: 99 },
      { ruleSnapshots: [] },
      {
        ruleSnapshots: [
          ...selected.ruleSnapshots,
          { ...selected.ruleSnapshots[0], snapshotId: 'duplicate-dependency' },
        ],
      },
      { savedExamples: [...selected.savedExamples, ...selected.savedExamples] },
    ]) {
      const raw = canonicalJson(await withIntegrity({ ...selected, ...change }, sha256Integrity));
      const p = await f.transfer.preview(raw);
      expect(p.kind).toBe('read-only');
      expect(p.raw).toBe(raw);
      await expect(f.transfer.importBackup(p, 'merge', () => true)).rejects.toThrow();
    }
    expect(await f.db.savedExamples.count()).toBe(1);
    expect(f.control.downloads).toEqual([]);
  });
  it.each(['full', 'selected', 'single'] as const)(
    '%s disclosure cancel prevents file adapter calls; accept validates then downloads',
    async (kind) => {
      const f = await fixture();
      await f.service.save('one');
      await f.controller.flush();
      const file =
        kind === 'full'
          ? await createFullBackup(await f.port.read(), sha256Integrity, new Date().toISOString())
          : kind === 'selected'
            ? await createSelectedBackup(
                await f.port.readSelected(await f.port.listSaved()),
                sha256Integrity,
                new Date().toISOString(),
              )
            : await createSingleExample(
                captureFormalShare(f.store.getState(), '0.1.0'),
                f.store.getState().rulePackage,
                sha256Integrity,
              );
      const write = vi.fn<FileExportPort['write']>().mockResolvedValue();
      const disclosure = createExportDisclosure({ write }, sha256Integrity);
      const text = canonicalJson(file);
      const cancelled = disclosure.port.write('file.json', text).catch((e: unknown) => e);
      await vi.waitFor(() => expect(disclosure.state.getState().pending).toBe(kind));
      disclosure.cancel();
      expect(await cancelled).toBeInstanceOf(Error);
      expect(write).not.toHaveBeenCalled();
      const accepted = disclosure.port.write('file.json', text);
      await vi.waitFor(() => expect(disclosure.state.getState().pending).toBe(kind));
      disclosure.confirm();
      await accepted;
      expect(write).toHaveBeenCalledWith('file.json', text);
    },
  );
  it.each(['modified', 'deleted', 'snapshot'] as const)(
    'confirmation-time mutation (%s) aborts Selected download instead of exporting a mixed time point',
    async (change) => {
      const f = await fixture();
      const saved = await f.service.save('one');
      const selected = await f.transfer.listExportable();
      const writes = vi.fn<FileExportPort['write']>().mockResolvedValue();
      const disclosure = createExportDisclosure({ write: writes }, sha256Integrity);
      f.filePort.write = (...args) => disclosure.port.write(...args);
      const result = f.transfer.exportSelected(selected).catch((e: unknown) => e);
      await vi.waitFor(() => expect(disclosure.state.getState().pending).toBe('selected'));
      if (change === 'deleted') await f.db.savedExamples.delete(saved.id);
      else if (change === 'snapshot') {
        const [snapshot] = (await f.port.read()).ruleSnapshots;
        if (!snapshot) throw new Error('Missing fixture snapshot');
        await f.db.ruleSnapshots.update(snapshot.snapshotId, { contentHash: '0'.repeat(64) });
      } else await f.db.savedExamples.put({ ...saved, name: 'new state' });
      disclosure.confirm();
      expect(await result).toMatchObject({ message: 'EXPORT_SELECTION_CHANGED' });
      expect(writes).not.toHaveBeenCalled();
    },
  );
});
