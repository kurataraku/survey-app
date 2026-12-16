/** アフィタウン入稿URLのクエリ（?from=affitown） */
export const AFFITOWN_QUERY_PARAM = 'from';
export const AFFITOWN_SOURCE_VALUE = 'affitown';

export const AFFITOWN_STORAGE_KEY = 'tk_affiliate_source';
export const AFFITOWN_STORAGE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function isAffiTownSource(value: unknown): value is typeof AFFITOWN_SOURCE_VALUE {
  return value === AFFITOWN_SOURCE_VALUE;
}
