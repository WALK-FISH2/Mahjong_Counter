import type { DataTransferPort } from '../../application/data-transfer/ports';
import {
  parseBackupData,
  selectedDataSchema,
  type BackupData,
} from '../../schemas/data-transfer/file-schema';
import type { SavedExampleRecord } from '../../application/examples/persistence-models';
import {
  parseDraftRecord,
  parseRuleSnapshot,
  parseTrashExample,
} from '../../schemas/persistence/batch-21-schema';
import { parseSavedExample } from '../../schemas/persistence/saved-example-schema';
import { parsePreferences } from '../../schemas/persistence/preferences-schema';
import type { DraftRecord } from '../../application/persistence/persistence-models';
import type { StorageCapability } from '../../application/persistence/storage-capability';
import type { RulePackageDefinition } from '../../domain/rules/rule-package';
import type { LocalPreferences } from '../preferences/local-preferences';
import type { MahjongDatabase } from './mahjong-database';
import { DexieRuleSnapshots } from './dexie-rule-snapshots';
import { canonicalPersistence, persistenceOperation } from './persistence-operation';
import { DraftOwnershipError } from '../../application/persistence/draft-repository';
import { DEFAULT_CALCULATOR_PREFERENCES } from '../../application/preferences';

export class DexieDataTransfer implements DataTransferPort {
  private readonly baselines = new WeakMap<BackupData, string>();
  constructor(
    private readonly input: Readonly<{
      db: MahjongDatabase;
      preferences: LocalPreferences;
      storage: StorageCapability;
      draftRule: (ref: DraftRecord['calculator']['ruleRef']) => Promise<RulePackageDefinition>;
      fence: () => Readonly<{ owner: string; token: string; blank: DraftRecord }>;
      now: () => number;
      id: () => string;
      fault?: (point: 'after-clear' | 'after-records' | 'after-preferences') => void;
    }>,
  ) {}
  private async raw() {
    const db = this.input.db;
    return {
      savedExamples: await db.savedExamples.toArray(),
      trashExamples: await db.trashExamples.toArray(),
      draft: await db.draft.get('current'),
      ruleSnapshots: await db.ruleSnapshots.toArray(),
      preferences: this.input.preferences.raw(),
    };
  }
  private stamp(raw: Awaited<ReturnType<DexieDataTransfer['raw']>>) {
    const draft = raw.draft === undefined ? null : parseDraftRecord(raw.draft);
    return canonicalPersistence({
      ...raw,
      draft:
        draft === null
          ? null
          : {
              ...draft,
              lease:
                draft.lease === null
                  ? null
                  : { owner: draft.lease.owner, token: draft.lease.token },
            },
    });
  }
  async read(): Promise<BackupData> {
    const db = this.input.db;
    const raw = await db.transaction(
      'r',
      db.savedExamples,
      db.trashExamples,
      db.draft,
      db.ruleSnapshots,
      () => this.raw(),
    );
    const draft = raw.draft === undefined ? null : parseDraftRecord(raw.draft);
    const snapshots = raw.ruleSnapshots.map(parseRuleSnapshot);
    if (
      draft !== null &&
      !snapshots.some(
        (s) =>
          s.ruleRef.ruleId === draft.calculator.ruleRef.ruleId &&
          s.ruleRef.ruleVersion === draft.calculator.ruleRef.ruleVersion,
      )
    ) {
      const rule = await this.input.draftRule(draft.calculator.ruleRef);
      snapshots.push(await new DexieRuleSnapshots(db).capture(rule));
    }
    const content =
      draft === null
        ? null
        : {
            key: draft.key,
            formatVersion: draft.formatVersion,
            savedAt: draft.savedAt,
            calculator: draft.calculator,
            editingMeldId: draft.editingMeldId,
            editingOrigin: draft.editingOrigin,
          };
    const data = parseBackupData({
      savedExamples: raw.savedExamples.map(parseSavedExample),
      trashExamples: raw.trashExamples.map(parseTrashExample),
      draft: content,
      ruleSnapshots: snapshots,
      settings: {
        version: 2,
        preferences:
          raw.preferences === null
            ? DEFAULT_CALCULATOR_PREFERENCES
            : parsePreferences(JSON.parse(raw.preferences)),
      },
    });
    this.baselines.set(data, this.stamp(raw));
    return data;
  }
  async listSaved(): Promise<readonly SavedExampleRecord[]> {
    this.input.storage.requirePersistence();
    return persistenceOperation(
      async () => (await this.input.db.savedExamples.toArray()).map(parseSavedExample),
      this.input.storage,
    );
  }
  async readSelected(expected: readonly SavedExampleRecord[]) {
    this.input.storage.requirePersistence();
    if (!expected.length || new Set(expected.map((r) => r.id)).size !== expected.length)
      throw new Error('EXPORT_EMPTY_OR_DUPLICATE_SELECTION');
    const db = this.input.db;
    return db
      .transaction('r', db.savedExamples, db.ruleSnapshots, async () => {
        const records = [];
        const snapshots = new Map<string, ReturnType<typeof parseRuleSnapshot>>();
        for (const original of expected) {
          const raw = await db.savedExamples.get(original.id);
          if (raw === undefined) throw new Error('EXPORT_SELECTION_CHANGED');
          const record = parseSavedExample(raw);
          if (canonicalPersistence(record) !== canonicalPersistence(original))
            throw new Error('EXPORT_SELECTION_CHANGED');
          records.push(record);
          const candidates = (
            await db.ruleSnapshots
              .where('[ruleRef.ruleId+ruleRef.ruleVersion]')
              .equals([record.ruleRef.ruleId, record.ruleRef.ruleVersion])
              .toArray()
          ).map(parseRuleSnapshot);
          const matching = candidates.filter(
            (s) => s.payload.manifest.contentHash === record.resultSnapshot.display.ruleContentHash,
          );
          const snapshot = matching[0];
          if (!snapshot) throw new Error('EXPORT_SNAPSHOT_MISSING');
          if (
            matching.some(
              (s) => canonicalPersistence(s.payload) !== canonicalPersistence(snapshot.payload),
            )
          )
            throw new Error('EXPORT_SNAPSHOT_CONFLICT');
          snapshots.set(
            canonicalPersistence([snapshot.ruleRef, snapshot.payload.manifest.contentHash]),
            snapshot,
          );
        }
        return selectedDataSchema.parse({
          savedExamples: records,
          ruleSnapshots: [...snapshots.values()],
        });
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith('EXPORT_')) throw error;
        return persistenceOperation(
          () => Promise.reject(error instanceof Error ? error : new Error('EXPORT_STORAGE_FAILED')),
          this.input.storage,
        );
      });
  }
  async commit(data: BackupData, expected: BackupData, mode: 'merge' | 'restore'): Promise<void> {
    this.input.storage.requirePersistence();
    const staged = parseBackupData(data);
    const baseline = this.baselines.get(expected);
    if (baseline === undefined) throw new Error('IMPORT_UNISSUED_BASELINE');
    const fence = this.input.fence();
    const previousPreferences = this.input.preferences.raw();
    let settingsWritten = false;
    const db = this.input.db;
    try {
      await db.transaction(
        'rw',
        db.savedExamples,
        db.trashExamples,
        db.draft,
        db.ruleSnapshots,
        async () => {
          const raw = await this.raw();
          if (this.stamp(raw) !== baseline) throw new Error('IMPORT_CONCURRENT_CHANGE');
          const current = parseDraftRecord(raw.draft);
          if (
            current.lease?.owner !== fence.owner ||
            current.lease.token !== fence.token ||
            current.lease.expiresAt <= this.input.now()
          )
            throw new DraftOwnershipError();
          if (mode === 'restore') {
            await db.savedExamples.clear();
            await db.trashExamples.clear();
            await db.ruleSnapshots.clear();
            this.input.fault?.('after-clear');
          }
          await db.savedExamples.bulkAdd(staged.savedExamples);
          await db.trashExamples.bulkAdd(staged.trashExamples);
          await db.ruleSnapshots.bulkAdd(staged.ruleSnapshots);
          this.input.fault?.('after-records');
          if (mode === 'restore') {
            const draft =
              staged.draft === null
                ? fence.blank
                : { ...staged.draft, lease: current.lease, writeToken: this.input.id() };
            await db.draft.put(parseDraftRecord(draft));
            this.input.preferences.restoreRaw(JSON.stringify(staged.settings));
            settingsWritten = true;
            this.input.fault?.('after-preferences');
          }
        },
      );
    } catch (error) {
      if (settingsWritten) this.input.preferences.restoreRaw(previousPreferences);
      if (
        error instanceof DraftOwnershipError ||
        (error instanceof Error && error.message.startsWith('IMPORT_'))
      )
        throw error;
      await persistenceOperation(
        () => Promise.reject(error instanceof Error ? error : new Error('IMPORT_FAILED')),
        this.input.storage,
      );
      throw error;
    }
    if (mode === 'restore') this.input.preferences.acceptRestored(staged.settings.preferences);
  }
  async assertCurrent(expected: BackupData): Promise<void> {
    this.input.storage.requirePersistence();
    const baseline = this.baselines.get(expected);
    if (baseline === undefined) throw new Error('IMPORT_UNISSUED_BASELINE');
    const fence = this.input.fence();
    const db = this.input.db;
    await db.transaction(
      'r',
      db.savedExamples,
      db.trashExamples,
      db.draft,
      db.ruleSnapshots,
      async () => {
        const raw = await this.raw();
        if (this.stamp(raw) !== baseline) throw new Error('IMPORT_CONCURRENT_CHANGE');
        const current = parseDraftRecord(raw.draft);
        if (
          current.lease?.owner !== fence.owner ||
          current.lease.token !== fence.token ||
          current.lease.expiresAt <= this.input.now()
        )
          throw new DraftOwnershipError();
      },
    );
  }
}
