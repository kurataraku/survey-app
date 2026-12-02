export type ReviewSearchParams = Record<string, string | string[] | undefined>;

const FILTER_KEYS = [
  'role', 'graduation_path', 'enrollment_type', 'attendance_frequency',
  'campus_prefecture', 'reason_for_choosing', 'prefecture', 'reason_group',
  'overall', 'staff', 'atmosphere', 'credit', 'tuition',
] as const;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

export function reviewPageNumber(params: ReviewSearchParams): number {
  const value = first(params.page);
  const page = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(page) && page > 0 ? page : 1;
}

/** 通常のページ送りは各ページを正規URLにし、絞り込み・別順序だけを検索対象外にする。 */
export function getReviewListSeo(baseUrl: string, params: ReviewSearchParams = {}) {
  const page = reviewPageNumber(params);
  const query = new URLSearchParams();
  if (page > 1) query.set('page', String(page));
  let filtered = false;
  for (const key of FILTER_KEYS) {
    const value = first(params[key]).trim();
    if (!value) continue;
    query.set(key, value);
    filtered = true;
  }
  const sort = first(params.sort);
  if (sort && sort !== 'newest') {
    query.set('sort', sort);
    filtered = true;
  }
  return {
    page,
    filtered,
    canonical: `${baseUrl}${query.size ? `?${query.toString()}` : ''}`,
    robots: { index: !filtered, follow: true },
  };
}
