import Link from 'next/link';
import { appPath } from '@/lib/base-path';
import { describeRegionalReview, type RegionalReviewExcerpt } from '@/lib/schools/regionalReviewExcerpts';
import type { RegionalReviewTheme } from '@/lib/schools/regionalReviewThemes';

export function CompactRegionalReview({ review }: { review: RegionalReviewExcerpt }) {
  return (
    <div className="mt-2 border-l-2 border-blue-100 pl-3" data-regional-school-review={review.id}>
      <p className="text-xs font-medium text-slate-600">{describeRegionalReview(review).join(' ／ ')}</p>
      <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-slate-700">{review.good ?? review.bad}</p>
      <Link href={appPath(`/reviews/${review.id}`)} prefetch={false} aria-label={`${review.schoolName}のこの口コミを全文で読む`} className="text-xs font-semibold text-blue-700 underline underline-offset-2">
        この口コミを全文で読む
      </Link>
    </div>
  );
}

function ThemeReview({ review, text }: RegionalReviewTheme['reviews'][number]) {
  return (
    <li className="border-b border-slate-100 py-3 last:border-b-0" data-regional-theme-review={review.id}>
      <p className="text-sm font-bold text-slate-900">{review.schoolName}</p>
      <p className="mt-1 text-xs text-slate-600">{describeRegionalReview(review).join(' ／ ')}</p>
      <blockquote className="mt-1 text-sm leading-relaxed text-slate-700">{text}</blockquote>
      <Link href={appPath(`/reviews/${review.id}`)} prefetch={false} aria-label={`${review.schoolName}のこの口コミを全文で読む`} className="mt-1 inline-block text-xs font-semibold text-blue-700 underline underline-offset-2">
        この口コミを全文で読む
      </Link>
    </li>
  );
}

export default function RegionalReviewThemes({ themes }: { themes: RegionalReviewTheme[] }) {
  if (themes.length === 0) return null;

  return (
    <section className="mb-10 border-t border-blue-100 pt-7" aria-labelledby="regional-review-themes">
      <h2 id="regional-review-themes" className="text-xl font-bold text-slate-950">口コミから知る 通い方と学校生活</h2>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {themes.map((theme) => (
          <section key={theme.key} className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="font-bold text-slate-900">{theme.label}</h3>
            <ul>
              {theme.reviews.slice(0, 2).map((entry) => <ThemeReview key={entry.review.id} {...entry} />)}
            </ul>
            {theme.reviews.length > 2 && (
              <details className="mt-2 border-t border-slate-100 pt-2">
                <summary className="cursor-pointer py-2 text-sm font-semibold text-blue-700">
                  このテーマの口コミをもっと読む（あと{theme.reviews.length - 2}件）
                </summary>
                <ul>
                  {theme.reviews.slice(2).map((entry) => <ThemeReview key={entry.review.id} {...entry} />)}
                </ul>
              </details>
            )}
          </section>
        ))}
      </div>
    </section>
  );
}
