import { ShareError } from '../../application/share/share-models';
import { assertExternalResources } from '../external-input/resources';

// Project security budgets, not browser/platform maximums or saved-record count limits.
export const MAX_SAFE_SHARE_URL_LENGTH = 8_000;
export const MAX_DECOMPRESSED_SHARE_BYTES = 1_048_576;
export const MAX_JSON_DEPTH = 32;
export const MAX_JSON_NODES = 100_000;
export const MAX_OBJECT_FIELDS = 256;
export const MAX_ARRAY_ITEMS = 10_000;
export const MAX_SHARE_STRING_LENGTH = 16_384;
export const MAX_ENCODED_SHARE_LENGTH = 8_000;

export function assertShareResources(input: unknown): void {
  try {
    assertExternalResources(input, {
      bytes: MAX_DECOMPRESSED_SHARE_BYTES,
      depth: MAX_JSON_DEPTH,
      nodes: MAX_JSON_NODES,
      fields: MAX_OBJECT_FIELDS,
      items: MAX_ARRAY_ITEMS,
      string: MAX_SHARE_STRING_LENGTH,
    });
  } catch {
    throw new ShareError('SHARE_LIMIT');
  }
}
