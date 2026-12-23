import { isEqualWith } from 'es-toolkit';

const isDecimal = (value: unknown): value is { equals: (other: unknown) => boolean } =>
  typeof value === 'object' &&
  value !== null &&
  Object.prototype.toString.call(value) === '[object Decimal]' &&
  typeof (value as { equals?: unknown }).equals === 'function';

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);

// why: es-toolkit's isEqual returns false for custom-tagged objects like Prisma's [object Decimal]
// and distinguishes Buffer from Uint8Array.
export const isEqualValue = (a: unknown, b: unknown): boolean =>
  isEqualWith(a, b, (x, y) => {
    if (isDecimal(x) && isDecimal(y)) return x.equals(y);
    if (x instanceof Uint8Array && y instanceof Uint8Array) return sameBytes(x, y);
    return undefined;
  });
