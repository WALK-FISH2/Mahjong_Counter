import { z } from 'zod';
import {
  BACKUP_FORMAT_VERSION,
  SINGLE_EXAMPLE_FORMAT_VERSION,
  SHARE_FORMAT_VERSION,
} from '../../app/version';
import {
  calculatorStateSchema,
  idSchema,
  ruleRefSchema,
} from '../persistence/calculator-state-schema';
import { savedExampleSchema } from '../persistence/saved-example-schema';
import {
  draftRecordSchema,
  minimalRuleSchema,
  ruleSnapshotSchema,
  trashExampleSchema,
} from '../persistence/batch-21-schema';
import { preferencesSchema } from '../persistence/preferences-schema';
import { sharePayloadSchema, shareableCalculatorSchema } from '../share/share-payload-schema';
import { savedResultSchema } from '../persistence/saved-result-schema';
import { assertExternalResources } from '../external-input/resources';

export const integritySchema = z.strictObject({
  algorithm: z.literal('SHA-256'),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
});
const ready = sharePayloadSchema.shape.resultSnapshot.options[1];
export const singleResultSchema = z.union([
  z.strictObject({
    kind: z.literal('evaluation'),
    contentType: z.enum(['legal-win', 'cannot-win']),
    value: savedResultSchema,
  }),
  ready,
]);
export const singleExampleSchema = z
  .strictObject({
    format: z.literal('mahjong-example'),
    version: z.literal(SINGLE_EXAMPLE_FORMAT_VERSION),
    name: z.string().min(1).max(256).optional(),
    calculator: shareableCalculatorSchema,
    resultSnapshot: singleResultSchema,
    view: sharePayloadSchema.shape.view,
    ruleSnapshot: minimalRuleSchema,
    ruleRef: ruleRefSchema,
    engineVersion: idSchema,
    integrity: integritySchema,
  })
  .superRefine((file, ctx) => {
    const result = sharePayloadSchema.safeParse(singleAsShare(file));
    if (
      !result.success ||
      file.ruleRef.ruleId !== file.calculator.ruleRef.ruleId ||
      file.ruleRef.ruleVersion !== file.calculator.ruleRef.ruleVersion ||
      file.ruleSnapshot.manifest.ruleId !== file.ruleRef.ruleId ||
      file.ruleSnapshot.manifest.ruleVersion !== file.ruleRef.ruleVersion
    )
      ctx.addIssue({ code: 'custom', message: 'Single example result/input references mismatch' });
  });
export type SingleExampleFile = z.infer<typeof singleExampleSchema>;
export type SingleExampleResultSnapshot = z.infer<typeof singleResultSchema>;
export function singleAsShare(
  file: Readonly<{
    calculator: z.infer<typeof shareableCalculatorSchema>;
    resultSnapshot: z.infer<typeof singleResultSchema>;
    view: z.infer<typeof sharePayloadSchema.shape.view>;
    ruleSnapshot: z.infer<typeof minimalRuleSchema>;
    engineVersion: string;
  }>,
) {
  const r = file.resultSnapshot;
  const m = file.ruleSnapshot.manifest;
  return {
    format: 'mahjong-share',
    version: SHARE_FORMAT_VERSION,
    contentType: r.kind === 'evaluation' ? r.contentType : 'ready-analysis',
    calculator: file.calculator,
    view: file.view,
    rule: {
      name: m.displayName,
      status: m.status,
      contentHash: m.contentHash,
      engineVersion: file.engineVersion,
    },
    resultSnapshot: r.kind === 'evaluation' ? { kind: r.kind, value: r.value } : r,
  };
}
// Exported Draft deliberately omits runtime lease/writeToken; it remains a single current input.
export const exportedDraftSchema = z
  .strictObject({
    key: draftRecordSchema.shape.key,
    formatVersion: draftRecordSchema.shape.formatVersion,
    savedAt: draftRecordSchema.shape.savedAt,
    calculator: draftRecordSchema.shape.calculator,
    editingMeldId: draftRecordSchema.shape.editingMeldId,
    editingOrigin: draftRecordSchema.shape.editingOrigin,
  })
  .superRefine((value, ctx) => {
    if (
      !draftRecordSchema.safeParse({ ...value, writeToken: 'validation-only', lease: null }).success
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid exported draft' });
  });
export const backupDataSchema = z
  .strictObject({
    savedExamples: z.array(savedExampleSchema),
    trashExamples: z.array(trashExampleSchema),
    draft: exportedDraftSchema.nullable(),
    settings: z.strictObject({ version: z.literal(2), preferences: preferencesSchema }),
    ruleSnapshots: z.array(ruleSnapshotSchema),
  })
  .superRefine((data, ctx) => {
    const ids = [...data.savedExamples, ...data.trashExamples].map((r) => r.id);
    if (
      new Set(ids).size !== ids.length ||
      new Set(data.ruleSnapshots.map((r) => r.snapshotId)).size !== data.ruleSnapshots.length
    )
      ctx.addIssue({ code: 'custom', message: 'Duplicate record IDs' });
    const records = [
      ...data.savedExamples,
      ...data.trashExamples,
      ...(data.draft?.editingOrigin ? [data.draft.editingOrigin] : []),
    ];
    for (const record of records) {
      if (
        !data.ruleSnapshots.some(
          (s) =>
            s.payload.manifest.contentHash === record.resultSnapshot.display.ruleContentHash &&
            s.ruleRef.ruleId === record.ruleRef.ruleId &&
            s.ruleRef.ruleVersion === record.ruleRef.ruleVersion,
        )
      )
        ctx.addIssue({ code: 'custom', message: 'Missing exact rule snapshot' });
    }
    if (
      data.draft !== null &&
      !data.ruleSnapshots.some(
        (s) =>
          s.ruleRef.ruleId === data.draft?.calculator.ruleRef.ruleId &&
          s.ruleRef.ruleVersion === data.draft.calculator.ruleRef.ruleVersion,
      )
    )
      ctx.addIssue({ code: 'custom', message: 'Missing draft rule snapshot' });
  });
export const fullBackupSchema = backupDataSchema.safeExtend({
  format: z.literal('mahjong-backup'),
  version: z.literal(BACKUP_FORMAT_VERSION),
  scope: z.literal('full'),
  exportedAt: z.iso.datetime(),
  appVersion: idSchema,
  integrity: integritySchema,
});
export type BackupData = z.infer<typeof backupDataSchema>;
export type FullBackup = z.infer<typeof fullBackupSchema>;
export const legacyFullBackupSchema = backupDataSchema.safeExtend({
  format: z.literal('mahjong-backup'),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  appVersion: idSchema,
  integrity: integritySchema,
});
export const selectedDataSchema = z
  .strictObject({
    savedExamples: z.array(savedExampleSchema).min(1),
    ruleSnapshots: z.array(ruleSnapshotSchema).min(1),
  })
  .superRefine((data, ctx) => {
    const used = new Set<string>();
    for (const record of data.savedExamples) {
      const matches = data.ruleSnapshots.filter(
        (s) =>
          s.ruleRef.ruleId === record.ruleRef.ruleId &&
          s.ruleRef.ruleVersion === record.ruleRef.ruleVersion &&
          s.payload.manifest.contentHash === record.resultSnapshot.display.ruleContentHash,
      );
      if (matches.length !== 1)
        ctx.addIssue({ code: 'custom', message: 'Selected exact snapshot missing or duplicated' });
      for (const s of matches) used.add(s.snapshotId);
    }
    if (
      used.size !== data.ruleSnapshots.length ||
      new Set(data.savedExamples.map((r) => r.id)).size !== data.savedExamples.length
    )
      ctx.addIssue({ code: 'custom', message: 'Unrelated snapshot or duplicate selected record' });
  });
export const selectedBackupSchema = selectedDataSchema.safeExtend({
  format: z.literal('mahjong-backup'),
  version: z.literal(BACKUP_FORMAT_VERSION),
  scope: z.literal('selected'),
  exportedAt: z.iso.datetime(),
  appVersion: idSchema,
  singleExampleFormatVersion: z.literal(SINGLE_EXAMPLE_FORMAT_VERSION),
  integrity: integritySchema,
});
export const backupFileSchema = z.union([fullBackupSchema, selectedBackupSchema]);
export type SelectedData = z.infer<typeof selectedDataSchema>;
export type BackupFile = z.infer<typeof backupFileSchema>;
// Reader normalization adds authority explicitly without relabeling the original format version.
export type ReadableBackup =
  BackupFile | (z.infer<typeof legacyFullBackupSchema> & Readonly<{ scope: 'full' }>);
export function parseBackupData(input: unknown): BackupData {
  assertExternalResources(input);
  return backupDataSchema.parse(input);
}
export function parseSingleExample(input: unknown): SingleExampleFile {
  assertExternalResources(input);
  return singleExampleSchema.parse(input);
}
// Keep the persisted Calculator contract authoritative, including transient/correction input.
export { calculatorStateSchema };
