'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiPath, appPath } from '@/lib/base-path';

// キャンパス別コースの確認状況。AIが公式サイトから取得して未確認のもの・学校の提出（確認待ち）が
// 残っている学校を一覧にし、各校の編集画面「キャンパス別コース」タブへつなぐ。

type Row = { id: string; name: string; slug: string | null; published: number; unverifiedAi: number; pendingSchool: number };
type Data = { schools: Row[]; totals: { schools: number; published: number; unverifiedAi: number; pendingSchool: number } };

export default function CampusCoursesAdminPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(true);

  useEffect(() => {
    fetch(apiPath('/api/admin/campus-courses'), { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error ?? '読み込みに失敗しました');
        setData(body as Data);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : '読み込みに失敗しました'));
  }, []);

  const rows = (data?.schools ?? []).filter((row) => !onlyOpen || row.unverifiedAi > 0 || row.pendingSchool > 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">キャンパス別コースの確認</h1>
        <p className="mt-2 text-sm text-gray-600">
          AIが学校公式サイトから取得したキャンパス別コースは、取得した時点で公開ページに出ています（表示は「公式サイトをもとに掲載」）。
          各校のタブで根拠の抜粋と公式サイトを見て、「確認済みにする」を押してください。誤りがあれば「運営が修正」か「取り下げ」で直します。
        </p>
      </div>

      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!data && !error && <p className="text-sm text-gray-500">読み込み中…</p>}

      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['掲載中の学校', `${data.totals.schools}校`],
              ['公開中のキャンパス', `${data.totals.published}件`],
              ['AI取得・未確認', `${data.totals.unverifiedAi}件`],
              ['学校の提出（確認待ち）', `${data.totals.pendingSchool}件`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-gray-200 bg-white p-3">
                <dt className="text-xs text-gray-500">{label}</dt>
                <dd className="text-lg font-bold text-gray-900">{value}</dd>
              </div>
            ))}
          </dl>

          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={onlyOpen} onChange={(event) => setOnlyOpen(event.target.checked)} />
            確認が残っている学校だけ表示
          </label>

          <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500">
                <tr>
                  <th className="px-4 py-2 font-medium">学校</th>
                  <th className="px-4 py-2 font-medium">公開中</th>
                  <th className="px-4 py-2 font-medium">AI取得・未確認</th>
                  <th className="px-4 py-2 font-medium">学校の提出</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2 font-medium text-gray-900">{row.name}</td>
                    <td className="px-4 py-2 text-gray-700">{row.published}</td>
                    <td className={`px-4 py-2 ${row.unverifiedAi > 0 ? 'font-bold text-amber-700' : 'text-gray-400'}`}>{row.unverifiedAi}</td>
                    <td className={`px-4 py-2 ${row.pendingSchool > 0 ? 'font-bold text-blue-700' : 'text-gray-400'}`}>{row.pendingSchool}</td>
                    <td className="space-x-3 whitespace-nowrap px-4 py-2 text-right">
                      <Link href={appPath(`/admin/schools/${row.id}/edit?tab=campus-courses`)} className="text-blue-600 hover:underline">
                        確認する
                      </Link>
                      {row.slug && (
                        <a href={appPath(`/schools/${encodeURIComponent(row.slug)}#section-campus-courses`)} target="_blank" rel="noopener noreferrer" className="text-gray-500 hover:underline">
                          公開ページ
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-500">確認が残っている学校はありません。</p>}
          </div>
        </>
      )}
    </div>
  );
}
