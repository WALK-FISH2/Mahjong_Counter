import type { BackupData, SelectedData } from '../../schemas/data-transfer/file-schema';
import type { SavedExampleRecord } from '../examples/persistence-models';
export interface IntegrityPort {
  digest(value: unknown): Promise<string>;
}
export interface FileExportPort {
  /** verify runs after disclosure confirmation and before any download side effect. */
  write(name: string, text: string, verify?: () => Promise<void>): Promise<void>;
}
export interface DataTransferPort {
  listSaved(): Promise<readonly SavedExampleRecord[]>;
  readSelected(expected: readonly SavedExampleRecord[]): Promise<SelectedData>;
  read(): Promise<BackupData>;
  assertCurrent(expected: BackupData): Promise<void>;
  // expected is a compare-and-swap baseline, excluding renewable runtime lease expiry.
  commit(data: BackupData, expected: BackupData, mode: 'merge' | 'restore'): Promise<void>;
}
