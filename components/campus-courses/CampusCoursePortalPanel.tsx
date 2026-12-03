'use client';

import { useState } from 'react';
import {
  campusLabel,
  formatYearMonth,
  resolveCampusCourseBadge,
  type CampusCourseRecord,
} from '@/lib/campus-courses/model';
import type { CampusCourseWorkspace } from '@/lib/campus-courses/server';
import { CAMPUS_LOCATION_TYPE_LABELS } from '@/lib/schools/campusLocations';
import CampusCourseForm, { draftFrom, draftToPayload, type CampusCourseDraft } from './CampusCourseForm';

// 学校向け管理画面「キャンパス別の開講コース」。
// 学校: 入力して提出（運営が承認して掲載）／公開中の内容に「相違ありません」（すぐに確認日を更新）
// 運営の代理表示: 代理で入力してそのまま公開（「相違ありません」は学校だけ）

type Result = { ok: boolean; message: string };

const primary = 'rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const secondary = 'rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm text-slate-800 disabled:opacity-50';

function badgeText(record: CampusCourseRecord) {
  const badge = resolveCampusCourseBadge(record);
  const month = formatYearMonth(badge.date);
  if (badge.kind === 'school_confirmed') return { text: `公開中・学校確認済み ${month}`, tone: 'bg-emerald-50 text-emerald-800' };
  if (badge.kind === 'official_site') return { text: `公開中・公式サイトをもとに運営が掲載 ${month}（貴校の確認待ち）`, tone: 'bg-slate-100 text-slate-700' };
  return { text: `公開中・最終確認 ${month}（確認から1年を過ぎています）`, tone: 'bg-amber-50 text-amber-800' };
}

export default function CampusCoursePortalPanel({
  workspace,
  operator,
  onSubmit,
  onConfirm,
}: {
  workspace: CampusCourseWorkspace;
  operator: boolean;
  onSubmit: (payload: ReturnType<typeof draftToPayload>) => Promise<Result>;
  onConfirm: (id: string) => Promise<Result>;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<CampusCourseDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, Result>>({});

  const find = (key: string, status: CampusCourseRecord['status']) =>
    workspace.records.find((record) => record.campus_key === key && record.status === status) ?? null;

  const run = async (key: string, action: () => Promise<Result>) => {
    setBusy(true);
    setResults((current) => ({ ...current, [key]: undefined as unknown as Result }));
    try {
      const outcome = await action();
      setResults((current) => ({ ...current, [key]: outcome }));
      if (outcome.ok) setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="space-y-2">
        <h3 className="font-bold">キャンパス別の開講コース</h3>
        <p className="text-sm text-slate-600">
          キャンパスごとに開講しているコースを、学校ページの「キャンパス別の開講コース」に掲載します。
          {operator
            ? '運営として代理で入力すると、そのまま公開されます（「公式サイトをもとに掲載」と表示されます）。'
            : '提出した内容は、運営が確認してから掲載します（結果はメールでお知らせします）。'}
        </p>
        {!operator && (
          <p className="text-sm text-slate-600">
            掲載中の内容に変更がなければ「内容に相違ありません」を押してください。学校ページに「学校確認済み」と確認月が表示されます。確認から1年を過ぎると、内容が古い可能性がある旨の注意書きが出ます。
          </p>
        )}
        <p className="text-xs text-slate-500">
          キャンパスの追加・閉鎖・所在地の変更は、この画面では編集できません。運営までメールでご連絡ください。
        </p>
      </div>

      <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
        {workspace.campuses.map((campus) => {
          const published = find(campus.key, 'published');
          const pending = find(campus.key, 'pending');
          const rejected = find(campus.key, 'rejected');
          const status = published ? badgeText(published) : null;
          const result = results[campus.key];
          return (
            <li key={campus.key} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-bold">
                    {campusLabel(campus)}
                    {campus.location_type && (
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">
                        {CAMPUS_LOCATION_TYPE_LABELS[campus.location_type]}
                      </span>
                    )}
                  </p>
                  {status ? (
                    <p className={`inline-block rounded px-2 py-0.5 text-xs ${status.tone}`}>{status.text}</p>
                  ) : (
                    <p className="text-xs text-slate-500">未掲載（学校ページでは「コース情報は準備中です」と表示）</p>
                  )}
                  {pending && <p className="text-xs font-medium text-blue-700">提出済み・運営の確認待ち（{new Date(pending.created_at).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}）</p>}
                  {rejected && !pending && (
                    <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">修正のお願い：{rejected.reject_reason}</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {!operator && published && !pending && (
                    <button
                      type="button"
                      disabled={busy}
                      className={secondary}
                      onClick={() => {
                        if (confirm(`${campusLabel(campus)}の掲載内容に相違がないことを確認しましたか？`)) {
                          void run(campus.key, () => onConfirm(published.id));
                        }
                      }}
                    >
                      内容に相違ありません
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    className={secondary}
                    onClick={() => {
                      if (editing === campus.key) {
                        setEditing(null);
                        return;
                      }
                      setEditing(campus.key);
                      setDraft(draftFrom(pending ?? rejected ?? published));
                    }}
                  >
                    {editing === campus.key ? '閉じる' : published || pending ? '修正する' : '入力する'}
                  </button>
                </div>
              </div>

              {published && editing !== campus.key && (
                <ul className="space-y-1 text-sm">
                  {published.courses.map((course) => (
                    <li key={course.name}>
                      <span className="font-medium">{course.name}</span>
                      {course.attendance && <span className="text-slate-600">（{course.attendance}）</span>}
                      {course.note && <span className="text-xs text-slate-500"> {course.note}</span>}
                    </li>
                  ))}
                  {published.public_note && <li className="text-xs text-slate-600">注記：{published.public_note}</li>}
                </ul>
              )}

              {editing === campus.key && draft && (
                <div className="space-y-3 rounded-lg bg-slate-50 p-4">
                  <CampusCourseForm
                    idPrefix={`portal-${campus.key}`}
                    draft={draft}
                    onChange={setDraft}
                    suggestions={workspace.courseNameSuggestions}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    disabled={busy || !draft.courses.some((course) => course.name.trim())}
                    className={primary}
                    onClick={() => void run(campus.key, () => onSubmit(draftToPayload(campus.key, draft)))}
                  >
                    {busy ? '送信中…' : operator ? '代理で入力して公開する' : pending ? '提出内容を差し替える' : '提出する'}
                  </button>
                </div>
              )}

              {result && (
                <p role={result.ok ? 'status' : 'alert'} className={`rounded p-3 text-sm ${result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
                  {result.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
