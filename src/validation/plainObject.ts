import { isPlainObject as isPlainObjectLodash } from 'lodash-es';

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  isPlainObjectLodash(value);
