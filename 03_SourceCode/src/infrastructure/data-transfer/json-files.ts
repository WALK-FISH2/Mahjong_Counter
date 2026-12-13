import type { FileExportPort, IntegrityPort } from '../../application/data-transfer/ports';
import { assertExternalResources, FILE_INPUT_LIMITS } from '../../schemas/external-input/resources';
import { canonicalPersistence } from '../db/persistence-operation';
export const sha256Integrity: IntegrityPort = {
  async digest(value) {
    assertExternalResources(value);
    const bytes = new TextEncoder().encode(canonicalPersistence(value));
    if (bytes.length > FILE_INPUT_LIMITS.bytes) throw new Error('EXTERNAL_FILE_LIMIT');
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  },
};
export const browserFileExport: FileExportPort = {
  write(name, text) {
    if (typeof Blob === 'undefined' || typeof URL.createObjectURL !== 'function')
      throw new Error('FILE_EXPORT_UNAVAILABLE');
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    if (blob.size > FILE_INPUT_LIMITS.bytes) throw new Error('EXTERNAL_FILE_LIMIT');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      // Revocation is deferred for browser download consumers, never used for validation timing.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return Promise.resolve();
  },
};
