// Project security budgets, not browser limits or business record-count quotas.
export type ResourceLimits = Readonly<{
  bytes: number;
  depth: number;
  nodes: number;
  fields: number;
  items: number;
  string: number;
}>;
export const FILE_INPUT_LIMITS: ResourceLimits = Object.freeze({
  bytes: 32 * 1024 * 1024,
  depth: 48,
  nodes: 2_000_000,
  fields: 256,
  items: 100_000,
  string: 1_000_000,
});
export function assertExternalResources(input: unknown, limits = FILE_INPUT_LIMITS): void {
  let nodes = 0;
  const ancestors = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++nodes > limits.nodes || depth > limits.depth) throw new Error('EXTERNAL_INPUT_LIMIT');
    if (value === null || typeof value === 'boolean') return;
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      Math.abs(value) <= Number.MAX_SAFE_INTEGER
    )
      return;
    if (typeof value === 'string' && value.length <= limits.string) return;
    if (typeof value !== 'object' || ancestors.has(value))
      throw new Error('EXTERNAL_INVALID_VALUE');
    ancestors.add(value);
    if (Array.isArray(value)) {
      if (value.length > limits.items) throw new Error('EXTERNAL_INPUT_LIMIT');
      value.forEach((v: unknown) => visit(v, depth + 1));
    } else {
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null)
        throw new Error('EXTERNAL_INVALID_OBJECT');
      const entries = Object.entries(value);
      if (entries.length > limits.fields) throw new Error('EXTERNAL_INPUT_LIMIT');
      for (const [key, child] of entries) {
        if (['__proto__', 'prototype', 'constructor'].includes(key))
          throw new Error('EXTERNAL_INVALID_KEY');
        visit(key, depth + 1);
        visit(child, depth + 1);
      }
    }
    ancestors.delete(value);
  }
  visit(input, 0);
}
export function parseExternalJson(text: string): unknown {
  if (
    text.length > FILE_INPUT_LIMITS.bytes ||
    new TextEncoder().encode(text).byteLength > FILE_INPUT_LIMITS.bytes
  )
    throw new Error('EXTERNAL_FILE_LIMIT');
  const input: unknown = JSON.parse(text);
  assertExternalResources(input);
  return input;
}
