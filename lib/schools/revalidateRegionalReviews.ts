import { revalidatePath, revalidateTag } from 'next/cache';
import { BASE_PATH } from '@/lib/base-path';

export const REGIONAL_REVIEWS_CACHE_TAG = 'regional-public-reviews';

/** Remove stale copies of edited or withdrawn reviews from all pages that may quote them. */
export function revalidateRegionalReviews(reviewId?: string): void {
  revalidateTag(REGIONAL_REVIEWS_CACHE_TAG, { expire: 0 });
  for (const prefix of ['', BASE_PATH]) {
    revalidatePath(`${prefix}/schools/prefecture/[prefecture]`, 'page');
    revalidatePath(`${prefix}/schools/prefecture/[prefecture]/[city]`, 'page');
    revalidatePath(`${prefix}/sitemap.xml`);
    if (reviewId) revalidatePath(`${prefix}/reviews/${encodeURIComponent(reviewId)}`);
  }
}
