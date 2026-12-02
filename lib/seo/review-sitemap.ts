import type { MetadataRoute } from 'next';

export type SitemapReview = {
  id: string;
  school_id: string | null;
  school_name: string | null;
  created_at: string | null;
  good_comment: string | null;
  bad_comment: string | null;
};

/** 公開済み口コミを渡す。非公開校・統合済み校の404になるURLは含めない。 */
export function buildReviewSitemapEntries(
  baseUrl: string,
  schools: { id: string; name: string }[],
  reviews: SitemapReview[]
): MetadataRoute.Sitemap {
  const ids = new Set(schools.map(s => s.id));
  const nameCounts = new Map<string, number>();
  for (const school of schools) nameCounts.set(school.name, (nameCounts.get(school.name) ?? 0) + 1);
  return reviews.filter(review =>
    Boolean(review.id) &&
    Boolean(review.good_comment?.trim() || review.bad_comment?.trim()) &&
    (review.school_id ? ids.has(review.school_id) : nameCounts.get(review.school_name ?? '') === 1)
  ).map(review => {
    const date = review.created_at ? new Date(review.created_at) : null;
    return {
      url: `${baseUrl}/reviews/${encodeURIComponent(review.id)}`,
      ...(date && Number.isFinite(date.getTime()) ? { lastModified: date } : {}),
    };
  });
}
