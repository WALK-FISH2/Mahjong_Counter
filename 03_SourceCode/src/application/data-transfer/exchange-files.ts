import { z } from 'zod';
import {
  APP_VERSION,
  BACKUP_FORMAT_VERSION,
  SINGLE_EXAMPLE_FORMAT_VERSION,
} from '../../app/version';
import {
  fullBackupSchema,
  parseSingleExample,
  singleAsShare,
  integritySchema,
  type BackupData,
  type FullBackup,
  type BackupFile,
  type ReadableBackup,
  type SelectedData,
  selectedBackupSchema,
  backupFileSchema,
  legacyFullBackupSchema,
  type SingleExampleFile,
} from '../../schemas/data-transfer/file-schema';
import { parseExternalJson } from '../../schemas/external-input/resources';
import { sharePayloadSchema } from '../../schemas/share/share-payload-schema';
import type { SharePayloadV1 } from '../share/share-models';
import type { IntegrityPort } from './ports';
import type { RulePackageDefinition } from '../../domain/rules/rule-package';
import { parseRulePackageDefinition } from '../../schemas/rule-package/rule-package-definition-schema';
import { createCalculatorDocument } from '../../domain/mahjong';
import { getCorrectionIssues } from '../calculator/calculator-store';
import { buildEffectiveRule } from '../../domain/rules/effective-rule';

export function withoutIntegrity(input: object) {
  return Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'integrity'));
}
export async function withIntegrity(input: object, integrity: IntegrityPort) {
  const body = withoutIntegrity(input);
  return { ...body, integrity: { algorithm: 'SHA-256', digest: await integrity.digest(body) } };
}
export function ruleFromSnapshot(
  snapshot: SingleExampleFile['ruleSnapshot'],
): RulePackageDefinition {
  return parseRulePackageDefinition({
    ...snapshot,
    encyclopedia: {
      ruleId: snapshot.manifest.ruleId,
      ruleVersion: snapshot.manifest.ruleVersion,
      intro: [],
      patternArticles: [],
      examples: [],
      sourceArticles: [],
      knownLimitations: [],
    },
  });
}
export function assertCalculatorRule(
  calculator: SingleExampleFile['calculator'],
  rule: RulePackageDefinition,
  allowCorrection = false,
) {
  if (
    calculator.ruleRef.ruleId !== rule.manifest.ruleId ||
    calculator.ruleRef.ruleVersion !== rule.manifest.ruleVersion
  )
    throw new Error('EXACT_RULE_MISMATCH');
  const document = createCalculatorDocument(calculator);
  buildEffectiveRule(rule, document.temporaryRuleAdjustment);
  const issues = getCorrectionIssues(document, rule);
  if (!allowCorrection && issues.length > 0) throw new Error('EXTERNAL_MAHJONG_INVALID');
  for (const [key, value] of Object.entries(calculator.context.values)) {
    const d = rule.contexts.find((c) => c.contextId === key);
    if (allowCorrection && d === undefined) continue; // Domain marks this retained Draft context for correction.
    if (
      d === undefined ||
      (value.status === 'known' &&
        !(d.valueType === 'boolean'
          ? typeof value.value === 'boolean'
          : d.valueType === 'integer'
            ? Number.isSafeInteger(value.value)
            : d.valueType === 'text'
              ? typeof value.value === 'string'
              : d.options?.some((o) => o.value === value.value)))
    )
      throw new Error('EXTERNAL_CONTEXT_INVALID');
  }
  if (
    calculator.fanAdjustments.some((a) => !rule.patterns.some((p) => p.patternId === a.patternId))
  )
    throw new Error('EXTERNAL_PATTERN_INVALID');
}
export async function createSingleExample(
  payload: SharePayloadV1,
  rule: RulePackageDefinition,
  integrity: IntegrityPort,
  name?: string,
): Promise<SingleExampleFile> {
  const checked = sharePayloadSchema.parse(payload);
  if (checked.rule.contentHash !== rule.manifest.contentHash)
    throw new Error('EXACT_RULE_MISMATCH');
  const { encyclopedia: _encyclopedia, ...snapshot } = rule;
  void _encyclopedia;
  const result = checked.resultSnapshot;
  return parseSingleExample(
    await withIntegrity(
      {
        format: 'mahjong-example',
        version: SINGLE_EXAMPLE_FORMAT_VERSION,
        ...(name === undefined ? {} : { name }),
        calculator: checked.calculator,
        resultSnapshot:
          result.kind === 'evaluation' ? { ...result, contentType: checked.contentType } : result,
        view: checked.view,
        ruleSnapshot: snapshot,
        ruleRef: checked.calculator.ruleRef,
        engineVersion: checked.rule.engineVersion,
      },
      integrity,
    ),
  );
}
export async function createFullBackup(
  data: BackupData,
  integrity: IntegrityPort,
  now: string,
): Promise<FullBackup> {
  return fullBackupSchema.parse(
    await withIntegrity(
      {
        ...data,
        format: 'mahjong-backup',
        scope: 'full',
        version: BACKUP_FORMAT_VERSION,
        appVersion: APP_VERSION,
        exportedAt: now,
      },
      integrity,
    ),
  );
}
export type FilePreview = Readonly<{
  kind: 'single' | 'backup' | 'read-only';
  raw: string;
  single: SingleExampleFile | null;
  backup: ReadableBackup | null;
  warning: string | null;
}>;
const envelope = z
  .object({
    format: z.enum(['mahjong-example', 'mahjong-backup']),
    version: z.number().int().positive().safe(),
    integrity: integritySchema,
  })
  .passthrough();
export async function inspectFile(text: string, integrity: IntegrityPort): Promise<FilePreview> {
  const input = parseExternalJson(text);
  const header = envelope.parse(input);
  if ((await integrity.digest(withoutIntegrity(header))) !== header.integrity.digest)
    throw new Error('FILE_INTEGRITY_FAILED');
  const expected =
    header.format === 'mahjong-example' ? SINGLE_EXAMPLE_FORMAT_VERSION : BACKUP_FORMAT_VERSION;
  const legacy = header.format === 'mahjong-backup' && header.version === 1;
  if (header.version !== expected && !legacy)
    return Object.freeze({
      kind: 'read-only',
      raw: text,
      single: null,
      backup: null,
      warning: '关键格式版本不兼容，仅保留原文件只读预览；请更新应用。',
    });
  // Only this explicitly non-semantic extension can be ignored. Original bytes are retained.
  const { annotations, ...content } = header;
  if (annotations !== undefined)
    z.record(z.string().max(256), z.string().max(4096)).parse(annotations);
  const warning = annotations === undefined ? null : '已忽略非关键 annotations；原文件仍完整保留。';
  if (header.format === 'mahjong-example') {
    const parsed = fullOrReadOnly(() => parseSingleExample(content));
    if (parsed === null)
      return Object.freeze({
        kind: 'read-only',
        raw: text,
        single: null,
        backup: null,
        warning: '关键字段或叶子格式不可兼容；原文件仅只读保留，不载入。',
      });
    assertCalculatorRule(parsed.calculator, ruleFromSnapshot(parsed.ruleSnapshot));
    return Object.freeze({ kind: 'single', raw: text, single: parsed, backup: null, warning });
  }
  const backup = fullOrReadOnly(() =>
    legacy
      ? {
          ...legacyFullBackupSchema.parse(content),
          scope: 'full' as const,
        }
      : backupFileSchema.parse(content),
  );
  if (backup === null)
    return Object.freeze({
      kind: 'read-only',
      raw: text,
      single: null,
      backup: null,
      warning: '关键记录/版本不可兼容；完整原文件只读保留，未导入。',
    });
  for (const snapshot of backup.ruleSnapshots) {
    // M9 snapshot checksum is SHA-256 of the JSON string of its canonical payload.
    if (snapshot.contentHash !== (await integrity.digest(canonicalJson(snapshot.payload))))
      throw new Error('RULE_SNAPSHOT_INTEGRITY_FAILED');
  }
  for (const record of [
    ...backup.savedExamples,
    ...(backup.scope === 'full' ? backup.trashExamples : []),
    ...(backup.scope === 'full' && backup.draft?.editingOrigin ? [backup.draft.editingOrigin] : []),
  ]) {
    const snapshot = backup.ruleSnapshots.find(
      (s) =>
        s.ruleRef.ruleId === record.ruleRef.ruleId &&
        s.ruleRef.ruleVersion === record.ruleRef.ruleVersion &&
        s.payload.manifest.contentHash === record.resultSnapshot.display.ruleContentHash,
    );
    if (snapshot === undefined) throw new Error('RULE_SNAPSHOT_MISSING');
    assertCalculatorRule(record.calculator, ruleFromSnapshot(snapshot.payload));
  }
  if (backup.scope === 'full' && backup.draft !== null) {
    const draft = backup.draft;
    const s = backup.ruleSnapshots.find(
      (s) =>
        s.ruleRef.ruleId === draft.calculator.ruleRef.ruleId &&
        s.ruleRef.ruleVersion === draft.calculator.ruleRef.ruleVersion,
    );
    if (s === undefined) throw new Error('RULE_SNAPSHOT_MISSING');
    // Draft may intentionally be incomplete/Needs Correction; preserve it, never promote to Saved.
    assertCalculatorRule(draft.calculator, ruleFromSnapshot(s.payload), true);
  }
  return Object.freeze({ kind: 'backup', raw: text, single: null, backup, warning });
}
export async function createSelectedBackup(
  data: SelectedData,
  integrity: IntegrityPort,
  now: string,
): Promise<BackupFile> {
  return selectedBackupSchema.parse(
    await withIntegrity(
      {
        format: 'mahjong-backup',
        version: BACKUP_FORMAT_VERSION,
        scope: 'selected',
        exportedAt: now,
        appVersion: APP_VERSION,
        singleExampleFormatVersion: SINGLE_EXAMPLE_FORMAT_VERSION,
        savedExamples: data.savedExamples,
        ruleSnapshots: data.ruleSnapshots,
      },
      integrity,
    ),
  );
}
function fullOrReadOnly<T>(parse: () => T): T | null {
  try {
    return parse();
  } catch {
    return null;
  }
}
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((c: unknown) => canonicalJson(c)).join(',')}]`;
  if (v !== null && typeof v === 'object')
    return `{${Object.entries(v)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, c]) => `${JSON.stringify(k)}:${canonicalJson(c)}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
export function singlePreviewPayload(single: SingleExampleFile): SharePayloadV1 {
  const p = sharePayloadSchema.parse(singleAsShare(single));
  if (p.resultSnapshot.kind === 'ready-analysis') {
    const { sessionRule, ...snapshot } = p.resultSnapshot;
    return {
      ...p,
      resultSnapshot: { ...snapshot, ...(sessionRule === undefined ? {} : { sessionRule }) },
    };
  }
  return { ...p, resultSnapshot: p.resultSnapshot };
}
