'use client';

import type { EditorialReview } from '@/lib/campus-courses/model';

// AI校閲（一次チェック）の結果表示。紹介文・キャンパス別コースで共通。保存や公開は止めない（助言）。
export default function AiReviewResult({ review }: { review: EditorialReview | null }) {
  if (!review) return null;
  if (review.failed) {
    return <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">AI校閲は実行できませんでした（内容を目視で確認してください）。</p>;
  }
  const tone = review.risk === 'high' ? 'bg-red-50 text-red-800 ring-red-200' : review.risk === 'medium' ? 'bg-amber-50 text-amber-800 ring-amber-200' : 'bg-emerald-50 text-emerald-800 ring-emerald-200';
  return (
    <div className={`rounded-lg px-3 py-2 text-xs ring-1 ring-inset ${tone}`}>
      <p className="font-bold">AI校閲：{review.risk === 'high' ? '要修正の可能性が高い' : review.risk === 'medium' ? '確認が必要な点あり' : '指摘なし'}</p>
      {review.findings.length > 0 && (
        <ul className="mt-1 space-y-1">
          {review.findings.map((finding, index) => (
            <li key={index}>
              {finding.quote && <span className="font-medium">「{finding.quote}」</span>} {finding.reason}
              {finding.suggestion && <span className="text-gray-600"> → {finding.suggestion}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

