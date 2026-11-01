import type { BackupData } from '../../schemas/data-transfer/file-schema';
export interface IntegrityPort {
  digest(value: unknown): Promise<string>;
}
export interface FileExportPort {
  write(name: string, text: string): Promise<void>;
}
export interface DataTransferPort {
  read(): Promise<BackupData>;
  assertCurrent(expected: BackupData): Promise<void>;
  // expected is a compare-and-swap baseline, excluding renewable runtime lease expiry.
  commit(data: BackupData, expected: BackupData, mode: 'merge' | 'restore'): Promise<void>;
}
