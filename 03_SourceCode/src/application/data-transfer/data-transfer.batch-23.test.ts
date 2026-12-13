// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { batch21Fixture } from '../../test/helpers/batch-21-fixture';
import { shareFixture } from '../../test/helpers/share-fixture';
import { persistenceDocument } from '../../test/helpers/persistence-fixture';
import { createCalculatorDocument, createHandSnapshot } from '../../domain/mahjong';
import { LocalPreferences } from '../../infrastructure/preferences/local-preferences';
import { DexieDataTransfer } from '../../infrastructure/db/dexie-data-transfer';
import { sha256Integrity } from '../../infrastructure/data-transfer/json-files';
import {
  canonicalJson,
  createFullBackup,
  createSingleExample,
  inspectFile,
  withIntegrity,
} from './exchange-files';
import { createDataTransferService, remapBackup } from './data-transfer-service';
import { createCalculatorReplaceGuard } from '../calculator/replace-calculator';
import { ENGINE_VERSION } from '../../app/version';
import { captureFormalShare } from '../share/share-service';
import {
  assertExternalResources,
  FILE_INPUT_LIMITS,
  parseExternalJson,
} from '../../schemas/external-input/resources';
import { SavedExampleError } from '../examples/saved-example-repository';
import { parseSingleExample, fullBackupSchema } from '../../schemas/data-transfer/file-schema';
import { RuleRepositoryError } from '../rules/rule-repository';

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
    files: {
      write(_name, text) {
        if (control.exportFailure) return Promise.reject(new Error('EXPORT_FAILED'));
        control.downloads.push(text);
        return Promise.resolve();
      },
    },
    engineVersion: '0.1.0',
    canUseRule: () => true,
    now: () => new Date().toISOString(),
    id: () => `import-${++serial}`,
  });
  return { ...base, preferences, port, transfer: service, control };
}
async function backup(f: Awaited<ReturnType<typeof fixture>>) {
  await f.controller.flush();
  return canonicalJson(
    await createFullBackup(await f.port.read(), sha256Integrity, new Date().toISOString()),
  );
}
async function restore(
  f: Awaited<ReturnType<typeof fixture>>,
  p: Awaited<ReturnType<typeof f.transfer.preview>>,
  confirm: () => boolean | Promise<boolean> = () => true,
) {
  const outcome = f.transfer.importBackup(p, 'restore', confirm).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.waitFor(() => expect(f.transfer.safety.getState().pending).toBe(true));
  await f.transfer.verifySafetyBackup(f.control.downloads.at(-1)!);
  const result = await outcome;
  if ('error' in result) throw result.error;
  return result.value;
}
describe('Batch 23 independent files / input boundaries', () => {
  it.each(['legal-win', 'cannot-win', 'wait', 'discard'] as const)(
    'Single Example %s roundtrip includes exact rule, distinct envelope and all results',
    async (mode) => {
      const doc =
        mode === 'cannot-win'
          ? createCalculatorDocument({
              ...persistenceDocument,
              hand: createHandSnapshot({ ...persistenceDocument.hand, winningTile: 'm9' }),
            })
          : mode === 'wait'
            ? createCalculatorDocument({
                ...persistenceDocument,
                hand: createHandSnapshot({ ...persistenceDocument.hand, winningTile: null }),
              })
            : persistenceDocument;
      const f = shareFixture(doc);
      cleanup.push(() => f.db.delete());
      await f.store.getState().startAnalysis();
      const ready = mode === 'wait' || mode === 'discard';
      const payload = ready
        ? await f.service.captureReady(
            await (mode === 'discard'
              ? f.ready.analyzeDiscardIgnoringWinningTile(doc, f.store.getState().rulePackage)
              : f.ready.analyze(doc, f.store.getState().rulePackage)),
            doc,
            mode === 'discard',
          )
        : f.service.captureFormal();
      const single = await createSingleExample(
        payload,
        f.store.getState().rulePackage,
        sha256Integrity,
      );
      const checked = await inspectFile(canonicalJson(single), sha256Integrity);
      expect(checked.kind).toBe('single');
      expect(checked.single).toEqual(single);
      expect(single.format).toBe('mahjong-example');
      expect(single.calculator).not.toHaveProperty('revision');
      expect(single).not.toHaveProperty('savedExamples');
      expect(single).not.toHaveProperty('settings');
      expect(() => parseSingleExample(payload)).toThrow();
      if (ready) expect(single.resultSnapshot.kind).toBe('ready-analysis');
    },
  );
  it('independent integrity detects damage; safe annotations warn; critical/high-version stays read-only with original bytes', async () => {
    const f = await fixture();
    const text = await backup(f);
    const original: unknown = JSON.parse(text);
    const typed = fullBackupSchema.parse(original);
    const high = await withIntegrity({ ...typed, version: 99 }, sha256Integrity);
    const highText = canonicalJson(high);
    const p = await f.transfer.preview(highText);
    expect(p.kind).toBe('read-only');
    expect(p.raw).toBe(highText);
    await expect(f.transfer.importBackup(p, 'restore', () => true)).rejects.toThrow('READ_ONLY');
    const critical = await withIntegrity({ ...typed, execution: 'alert(1)' }, sha256Integrity);
    expect((await inspectFile(canonicalJson(critical), sha256Integrity)).kind).toBe('read-only');
    const extension = await withIntegrity(
      { ...typed, annotations: { note: '<script>not executed</script>' } },
      sha256Integrity,
    );
    expect((await inspectFile(canonicalJson(extension), sha256Integrity)).warning).toContain(
      'annotations',
    );
    await expect(
      inspectFile(text.replace('mahjong-backup', 'mahjong-example'), sha256Integrity),
    ).rejects.toThrow('INTEGRITY');
  });
  it('rejects malformed, oversized, prototype keys, depth/nodes/fields/arrays, strings and unsafe numbers', () => {
    expect(() => parseExternalJson('{')).toThrow();
    expect(() => parseExternalJson(' '.repeat(FILE_INPUT_LIMITS.bytes + 1))).toThrow();
    expect(() => parseExternalJson('{"__proto__":{"polluted":true}}')).toThrow();
    let deep: unknown = null;
    for (let i = 0; i < 50; i++) deep = { a: deep };
    for (const bad of [
      deep,
      Array(100001).fill(null),
      { a: 'x'.repeat(1048577) },
      { a: Number.MAX_SAFE_INTEGER + 1 },
      Object.fromEntries(Array.from({ length: 257 }, (_, i) => [String(i), 0])),
    ])
      expect(() => assertExternalResources(bad)).toThrow();
    expect(() => assertExternalResources([1, 2, 3], { ...FILE_INPUT_LIMITS, nodes: 3 })).toThrow();
  });
});
describe('Batch 23 backup / merge / restore', () => {
  it.each(['saved', 'settings', 'document'] as const)(
    'restore rejects %s modification during final confirmation',
    async (change) => {
      const f = await fixture();
      await f.service.save('local');
      const p = await f.transfer.preview(await backup(f));
      const confirm = async () => {
        if (change === 'saved') await f.service.save('newer local');
        if (change === 'settings')
          f.preferences.restoreRaw(
            JSON.stringify({
              version: 2,
              preferences: { ...f.preferences.state.getState().preferences, theme: 'dark' },
            }),
          );
        if (change === 'document') f.store.getState().removeWinningTile();
        return true;
      };
      await expect(restore(f, p, confirm)).rejects.toThrow();
      expect(await f.db.savedExamples.count()).toBe(change === 'saved' ? 2 : 1);
      expect(f.controller.state.getState().pending).toBeNull();
    },
  );
  it('merge transaction failure rolls back imported records without disturbing original data', async () => {
    const f = await fixture();
    await f.service.save('local');
    const p = await f.transfer.preview(await backup(f));
    const before = await f.port.read();
    f.control.fault = 'after-records';
    await expect(f.transfer.importBackup(p, 'merge', () => true)).rejects.toThrow();
    expect(await f.port.read()).toEqual(before);
    expect(f.control.downloads).toHaveLength(0);
  });
  it.each(['tile', 'rule-ref', 'candidate', 'integrity', 'envelope'] as const)(
    'invalid %s Single Example cannot become writable or alter the local Draft',
    async (kind) => {
      const f = await fixture();
      const file = await createSingleExample(
        captureFormalShare(f.store.getState(), '0.1.0'),
        f.store.getState().rulePackage,
        sha256Integrity,
      );
      const modified =
        kind === 'tile'
          ? {
              ...file,
              calculator: {
                ...file.calculator,
                hand: { ...file.calculator.hand, concealed: ['invalid-tile'] },
              },
            }
          : kind === 'rule-ref'
            ? { ...file, ruleRef: { ...file.ruleRef, ruleVersion: '999.0.0' } }
            : kind === 'candidate'
              ? { ...file, view: { ...file.view, candidateId: 'nonexistent-candidate' } }
              : kind === 'envelope'
                ? { ...file, format: 'mahjong-share' }
                : file;
      const signed = await withIntegrity(modified, sha256Integrity);
      const incoming =
        kind === 'integrity'
          ? { ...signed, integrity: { algorithm: 'SHA-256', digest: 'not-a-hash' } }
          : signed;
      await f.controller.flush();
      const before = await f.draftRepository.read();
      const p = await f.transfer.preview(canonicalJson(incoming)).catch(() => null);
      if (p !== null) {
        expect(p.kind).toBe('read-only');
        await expect(f.transfer.openSingle(p, () => true)).rejects.toThrow();
      }
      expect(await f.db.savedExamples.count()).toBe(0);
      expect(await f.draftRepository.read()).toEqual(before);
    },
  );
  it('Full Backup roundtrip preserves Saved/Trash/Draft/settings/snapshots without runtime lease', async () => {
    const f = await fixture();
    await f.service.save('same');
    const second = await f.service.save('same');
    await f.service.trash(second);
    await f.controller.flush();
    const text = await backup(f);
    const preview = await inspectFile(text, sha256Integrity);
    expect(preview.kind).toBe('backup');
    if (preview.backup?.scope !== 'full') throw new Error('Expected Full Backup');
    expect(preview.backup?.savedExamples).toHaveLength(1);
    expect(preview.backup?.trashExamples).toHaveLength(1);
    expect(preview.backup?.draft).not.toHaveProperty('lease');
    expect(preview.backup?.draft).not.toHaveProperty('writeToken');
    expect(preview.backup?.ruleSnapshots).toHaveLength(1);
    expect(preview.backup?.draft?.calculator).toEqual((await f.draftRepository.read())?.calculator);
  });
  it('same ID/name and repeated merges create new IDs, rewrite source references, leave local Draft/settings unchanged', async () => {
    const f = await fixture();
    const original = await f.service.save('same');
    await f.controller.flush();
    const before = await f.port.read();
    const text = await backup(f);
    const p = await f.transfer.preview(text);
    await f.transfer.importBackup(p, 'merge', () => true);
    await f.transfer.importBackup(await f.transfer.preview(text), 'merge', () => true);
    const after = await f.port.read();
    expect(after.savedExamples).toHaveLength(3);
    expect(new Set(after.savedExamples.map((r) => r.id)).size).toBe(3);
    expect(after.savedExamples.find((r) => r.id === original.id)).toEqual(original);
    expect(after.draft).toEqual(before.draft);
    expect(after.settings).toEqual(before.settings);
    const linked = {
      ...before,
      savedExamples: before.savedExamples.map((r) => ({
        ...r,
        calculator: {
          ...r.calculator,
          source: { kind: 'saved-example' as const, exampleId: r.id },
        },
      })),
    };
    let i = 0;
    const mapped = remapBackup(linked, () => `new-${++i}`);
    expect(mapped.savedExamples[0]?.calculator.source).toEqual({
      kind: 'saved-example',
      exampleId: mapped.savedExamples[0]?.id,
    });
  });
  it('cancel and failed safety backup never replace DB', async () => {
    const f = await fixture();
    await f.service.save('local');
    const p = await f.transfer.preview(await backup(f));
    await f.controller.flush();
    const before = await f.port.read();
    expect(await restore(f, p, () => false)).toBe(false);
    f.control.downloads.length = 0;
    f.control.exportFailure = true;
    await expect(f.transfer.importBackup(p, 'restore', () => true)).rejects.toThrow(
      'EXPORT_FAILED',
    );
    expect(await f.port.read()).toEqual(before);
    expect(f.control.downloads).toHaveLength(0);
  });
  it.each(['after-clear', 'after-records', 'after-preferences'])(
    'transaction failure at %s rolls back all data and preferences',
    async (point) => {
      const f = await fixture();
      await f.service.save('local');
      await f.controller.flush();
      const before = await f.port.read();
      const incoming = await f.transfer.preview(
        canonicalJson(
          await createFullBackup(
            {
              ...before,
              settings: {
                version: 2,
                preferences: { ...before.settings.preferences, theme: 'dark' },
              },
            },
            sha256Integrity,
            new Date().toISOString(),
          ),
        ),
      );
      f.control.fault = point;
      await expect(restore(f, incoming)).rejects.toThrow();
      expect(await f.port.read()).toEqual(before);
      expect(f.control.downloads).toHaveLength(1);
      expect((await inspectFile(f.control.downloads[0]!, sha256Integrity)).kind).toBe('backup');
    },
  );
  it('successful restore commits atomically then offers imported Draft instead of flushing stale Calculator', async () => {
    const f = await fixture();
    const old = await f.service.save('local');
    const p = await f.transfer.preview(await backup(f));
    expect(await restore(f, p)).toBe(true);
    const after = await f.port.read();
    expect(after.savedExamples).toHaveLength(1);
    expect(after.savedExamples[0]?.id).not.toBe(old.id);
    expect(f.controller.state.getState().pending).not.toBeNull();
    expect(f.control.downloads).toHaveLength(1);
    await f.controller.flush();
    expect((await f.port.read()).draft).toEqual(after.draft);
  });
  it.each(['saved-record', 'document', 'token', 'lease-expired', 'takeover'] as const)(
    'restore rejects %s changes while safety readback is pending',
    async (change) => {
      const f = await fixture();
      await f.service.save('local');
      const preview = await f.transfer.preview(await backup(f));
      const finalConfirm = vi.fn(() => true);
      const pending = f.transfer
        .importBackup(preview, 'restore', finalConfirm)
        .catch((error: unknown) => error);
      await vi.waitFor(() => expect(f.transfer.safety.getState().pending).toBe(true));
      if (change === 'saved-record') await f.service.save('new local');
      if (change === 'document') f.store.getState().removeWinningTile();
      if (change === 'token' || change === 'lease-expired' || change === 'takeover') {
        const draft = await f.draftRepository.read();
        if (!draft?.lease) throw new Error('fixture lease missing');
        await f.db.draft.put({
          ...draft,
          lease: {
            ...draft.lease,
            ...(change === 'lease-expired'
              ? { expiresAt: 0 }
              : change === 'takeover'
                ? { owner: 'other-tab', token: 'new-token' }
                : { token: 'new-token' }),
          },
        });
      }
      const records = await f.db.savedExamples.toArray();
      await f.transfer.verifySafetyBackup(f.control.downloads.at(-1)!);
      expect(await pending).toBeInstanceOf(Error);
      expect(finalConfirm).not.toHaveBeenCalled();
      expect(await f.db.savedExamples.toArray()).toEqual(records);
    },
  );
  it.each(['merge', 'restore'] as const)(
    '%s rejects data/ownership changes during final confirmation',
    async (mode) => {
      const f = await fixture();
      await f.service.save('local');
      const p = await f.transfer.preview(await backup(f));
      const confirm = async () => {
        const draft = await f.draftRepository.read();
        if (!draft?.lease) throw new Error('fixture');
        await f.db.draft.put({ ...draft, lease: { ...draft.lease, token: 'replaced-token' } });
        return true;
      };
      const before = await f.db.savedExamples.toArray();
      if (mode === 'restore') await expect(restore(f, p, confirm)).rejects.toThrow();
      else await expect(f.transfer.importBackup(p, mode, confirm)).rejects.toThrow();
      expect(await f.db.savedExamples.toArray()).toEqual(before);
    },
  );
  it('stale preview cannot silently adopt a newer local baseline or document identity', async () => {
    const f = await fixture();
    await f.service.save('old');
    const p = await f.transfer.preview(await backup(f));
    await f.service.save('new');
    const confirm = vi.fn(() => true);
    await expect(f.transfer.importBackup(p, 'merge', confirm)).rejects.toThrow('CONCURRENT');
    expect(confirm).not.toHaveBeenCalled();
    expect(await f.db.savedExamples.count()).toBe(2);
    const fresh = await f.transfer.preview(await backup(f));
    f.store.getState().removeWinningTile();
    await expect(f.transfer.importBackup(fresh, 'restore', confirm)).rejects.toThrow(
      'EDITOR_CHANGED',
    );
    expect(f.control.downloads).toHaveLength(0);
  });
  it('missing exact Rule and future Single format stay historical with no DB writes', async () => {
    const f = await fixture();
    const file = await createSingleExample(
      captureFormalShare(f.store.getState(), '0.1.0'),
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const future = await withIntegrity({ ...file, version: 99 }, sha256Integrity);
    expect((await f.transfer.preview(canonicalJson(future))).kind).toBe('read-only');
    vi.spyOn(f.rules, 'getInstalledRule').mockRejectedValue(
      new RuleRepositoryError('RULE_NOT_INSTALLED'),
    );
    const p = await f.transfer.preview(canonicalJson(file));
    expect(p.kind).toBe('read-only');
    await expect(f.transfer.openSingle(p, () => true)).rejects.toThrow('READ_ONLY');
    expect(await f.db.savedExamples.count()).toBe(0);
  });
  it('concurrent DB change and takeover reject staged writes', async () => {
    const f = await fixture();
    await f.service.save('one');
    const before = await f.port.read();
    await f.service.save('two');
    await expect(
      f.port.commit(
        remapBackup(before, () => crypto.randomUUID()),
        before,
        'restore',
      ),
    ).rejects.toThrow('CONCURRENT');
    const fresh = await f.port.read();
    const current = await f.draftRepository.read();
    await f.db.draft.put({
      ...current,
      lease: { owner: 'other', token: 'other', expiresAt: Date.now() + 6000 },
    });
    await expect(
      f.port.commit(
        remapBackup(fresh, () => crypto.randomUUID()),
        fresh,
        'restore',
      ),
    ).rejects.toThrow();
    expect(await f.db.savedExamples.count()).toBe(2);
  });
  it('Temporary Mode rejects persistent imports without reporting success', async () => {
    const f = await fixture();
    const p = await f.transfer.preview(await backup(f));
    f.storage.fail(new SavedExampleError('STORAGE_QUOTA'));
    await expect(f.transfer.importBackup(p, 'merge', () => true)).rejects.toThrow();
    expect(await f.db.savedExamples.count()).toBe(0);
  });
  it('empty DB Single import protects local Draft, never trusts external results/revision or saves automatically', async () => {
    const f = await fixture();
    const payload = captureFormalShare(f.store.getState(), '0.1.0');
    const file = await createSingleExample(
      payload,
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const p = await f.transfer.preview(canonicalJson(file));
    const before = f.store.getState().document;
    expect((await f.transfer.openSingle(p, () => false)).status).toBe('cancelled');
    expect(f.store.getState().document).toBe(before);
    expect((await f.transfer.openSingle(p, () => true)).status).toBe('replaced');
    expect(f.store.getState().document).not.toBe(before);
    expect(f.store.getState().document.revision).toBe(before.revision + 1);
    expect(f.store.getState().analysisResult).toBeNull();
    expect(await f.db.savedExamples.count()).toBe(0);
    await f.store.getState().startAnalysis();
    expect(f.store.getState().analysisStatus).toBe('completed');
  });
  it('incompatible Engine stays historical without replacement', async () => {
    const f = await fixture();
    const file = await createSingleExample(
      captureFormalShare(f.store.getState(), ENGINE_VERSION),
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const p = await f.transfer.preview(canonicalJson(file));
    expect(p.kind).toBe('read-only');
    await expect(f.transfer.openSingle(p, () => true)).rejects.toThrow('READ_ONLY');
  });
  it('unconfirmed/mismatched safety readback cannot authorize restore; cancel retains DB', async () => {
    const f = await fixture();
    await f.service.save('local');
    await f.controller.flush();
    const p = await f.transfer.preview(await backup(f));
    const before = await f.port.read();
    const pending = f.transfer
      .importBackup(p, 'restore', () => true)
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(f.transfer.safety.getState().pending).toBe(true));
    expect(await f.port.read()).toEqual(before);
    await expect(f.transfer.verifySafetyBackup('{}')).rejects.toThrow();
    expect(await f.port.read()).toEqual(before);
    f.transfer.cancelSafetyBackup();
    expect(await pending).toBeInstanceOf(Error);
    expect(await f.port.read()).toEqual(before);
  });
  it('Single import cannot bypass Draft failure, Temporary Mode or changed input during confirmation', async () => {
    const f = await fixture();
    const file = await createSingleExample(
      captureFormalShare(f.store.getState(), '0.1.0'),
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const p = await f.transfer.preview(canonicalJson(file));
    const outcome = await f.transfer.openSingle(p, () => {
      f.store.getState().removeWinningTile();
      return true;
    });
    expect(outcome.status).toBe('draft-protection-failed');
    expect(f.store.getState().document.hand.winningTile).toBeNull();
    f.storage.fail(new SavedExampleError('STORAGE_QUOTA'));
    const before = f.store.getState().document;
    await expect(f.transfer.openSingle(p, () => true)).rejects.toThrow();
    expect(f.store.getState().document).toBe(before);
    expect(await f.db.savedExamples.count()).toBe(0);
  });
  it('external rules cannot reuse a trusted manifest hash with altered rule facts', async () => {
    const f = await fixture();
    const file = await createSingleExample(
      captureFormalShare(f.store.getState(), '0.1.0'),
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const altered = await withIntegrity(
      {
        ...file,
        ruleSnapshot: {
          ...file.ruleSnapshot,
          handModel: { ...file.ruleSnapshot.handModel, maxDeclaredMelds: 3 },
        },
      },
      sha256Integrity,
    );
    const p = await f.transfer.preview(canonicalJson(altered));
    expect(p.kind).toBe('read-only');
    await expect(f.transfer.openSingle(p, () => true)).rejects.toThrow('READ_ONLY');
  });
  it('Single export is independent of IDB; a stale request is rejected before writing', async () => {
    const writes: string[] = [];
    const f = shareFixture(undefined, {
      files: {
        write: (_name, text) => {
          writes.push(text);
          return Promise.resolve();
        },
      },
      integrity: sha256Integrity,
    });
    cleanup.push(() => f.db.delete());
    await f.store.getState().startAnalysis();
    const payload = f.service.captureFormal();
    await f.service.exportSingle(payload);
    expect(writes).toHaveLength(1);
    expect(await f.db.savedExamples.count()).toBe(0);
    f.store.getState().removeWinningTile();
    await expect(f.service.exportSingle(payload)).rejects.toThrow('STALE');
    expect(writes).toHaveLength(1);
  });
  it('invalid Mahjong copies are rejected even within resource budgets', async () => {
    const f = await fixture();
    const file = await createSingleExample(
      captureFormalShare(f.store.getState(), '0.1.0'),
      f.store.getState().rulePackage,
      sha256Integrity,
    );
    const bad = await withIntegrity(
      {
        ...file,
        calculator: {
          ...file.calculator,
          hand: {
            ...file.calculator.hand,
            concealed: ['m1', 'm1', 'm1', 'm1', 'm1', ...file.calculator.hand.concealed.slice(5)],
          },
        },
      },
      sha256Integrity,
    );
    await expect(f.transfer.preview(canonicalJson(bad))).rejects.toThrow('MAHJONG');
    expect(await f.db.savedExamples.count()).toBe(0);
  });
});
