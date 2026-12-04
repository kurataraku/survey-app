'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiPath } from '@/lib/base-path';
import {
  campusLabel,
  formatYearMonth,
  isUnverifiedAiRecord,
  resolveCampusCourseBadge,
  type CampusCourseAdminRecord,
  type CampusCourseItem,
  type EditorialReview,
} from '@/lib/campus-courses/model';
import type { CampusCourseWorkspace } from '@/lib/campus-courses/server';
import { CAMPUS_LOCATION_TYPE_LABELS } from '@/lib/schools/campusLocations';
import AiReviewResult from '@/components/editorial/AiReviewResult';
import CampusCourseForm, { diffCourseNames, draftFrom, draftToPayload, type CampusCourseDraft } from './CampusCourseForm';

// 管理画面「キャンパス別コース」タブ。
// ・学校の提出（確認待ち）を、公開中との差分とAI校閲を見て承認／差し戻しする
// ・学校が入力しない場合は運営が入力して公開する（AI校閲を見てから公開）
// ・AIが公式サイトから取得して公開した内容（未確認）を、根拠の抜粋を見て「確認済み」にする

type Workspace = CampusCourseWorkspace<CampusCourseAdminRecord>;

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());

function CourseList({ courses }: { courses: CampusCourseItem[] }) {
  if (courses.length === 0) return <p className="text-xs text-gray-400">（なし）</p>;
  return (
    <ul className="space-y-1 text-sm">
      {courses.map((course) => (
        <li key={course.name}>
          <span className="font-medium text-gray-900">{course.name}</span>
          {course.attendance && <span className="text-gray-600">（{course.attendance}）</span>}
          {course.note && <span className="text-xs text-gray-500"> {course.note}</span>}
        </li>
      ))}
    </ul>
  );
}

export default function CampusCourseAdminEditor({ schoolId }: { schoolId: string }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<CampusCourseDraft | null>(null);
  const [verifiedAt, setVerifiedAt] = useState(today());
  const [excerpt, setExcerpt] = useState('');
  const [memo, setMemo] = useState('');
  const [check, setCheck] = useState<EditorialReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);

  const endpoint = apiPath(`/api/admin/schools/${schoolId}/campus-courses`);
  const load = useCallback(async () => {
    setError(null);
    const response = await fetch(endpoint, { cache: 'no-store' });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      setError(body?.error ?? '読み込みに失敗しました');
      return;
    }
    setWorkspace(body as Workspace);
  }, [endpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const post = async (payload: unknown) => {
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? '保存に失敗しました');
      return body;
    } catch (cause) {
      alert(cause instanceof Error ? cause.message : '保存に失敗しました');
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>;
  if (!workspace) return <p className="text-sm text-gray-500">読み込み中…</p>;

  const byCampus = (key: string, status: CampusCourseAdminRecord['status']) =>
    workspace.records.find((record) => record.campus_key === key && record.status === status) ?? null;
  const pending = workspace.records.filter((record) => record.status === 'pending');
  const unverifiedAi = workspace.records.filter((record) => record.status === 'published' && isUnverifiedAiRecord(record));
  const campusOf = (key: string) => workspace.campuses.find((campus) => campus.key === key);

  const startEdit = (key: string) => {
    const published = byCampus(key, 'published');
    setEditing(key);
    setDraft(draftFrom(published));
    setVerifiedAt(today());
    setExcerpt(published?.source_excerpt ?? '');
    setMemo(published?.internal_memo ?? '');
    setCheck(null);
  };
  const operatorPayload = (key: string) => ({
    ...draftToPayload(key, draft!),
    verified_at: verifiedAt || null,
    source_excerpt: excerpt.trim() || null,
    internal_memo: memo.trim() || null,
  });

  return (
    <div className="space-y-8">
      <div className="space-y-2 text-sm text-gray-600">
        <p>
          キャンパスごとに開講しているコースを入力します。公開すると学校詳細ページの「キャンパス別の開講コース」に出ます（対象キャンパスが2つ以上あり、1つ以上公開したときだけセクションが表示されます）。
        </p>
        <p>
          対象は本校・通学キャンパス・サポート校です。キャンパス自体の追加・修正は「基本情報」タブで行ってください。
        </p>
        {workspace.campusesWithoutKey > 0 && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
            キーが未設定のキャンパスが{workspace.campusesWithoutKey}件あります。「基本情報」タブで保存し直すと入力できるようになります。
          </p>
        )}
      </div>

      {pending.length > 0 && (
        <section className="space-y-4">
          <h3 className="text-lg font-bold text-gray-900">学校からの提出（確認待ち {pending.length}件）</h3>
          {pending.map((record) => {
            const campus = campusOf(record.campus_key);
            const published = byCampus(record.campus_key, 'published');
            const diff = diffCourseNames(published?.courses ?? [], record.courses);
            return (
              <div key={record.id} className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-bold text-gray-900">{campus ? campusLabel(campus) : record.campus_key}</p>
                  <p className="text-xs text-gray-500">提出 {new Date(record.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</p>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-lg bg-white p-3">
                    <p className="mb-1 text-xs font-bold text-gray-500">公開中</p>
                    <CourseList courses={published?.courses ?? []} />
                    {published?.public_note && <p className="mt-2 text-xs text-gray-600">注記：{published.public_note}</p>}
                  </div>
                  <div className="rounded-lg bg-white p-3 ring-1 ring-inset ring-blue-200">
                    <p className="mb-1 text-xs font-bold text-blue-700">提出内容</p>
                    <CourseList courses={record.courses} />
                    {record.public_note && <p className="mt-2 text-xs text-gray-600">注記：{record.public_note}</p>}
                  </div>
                </div>
                <p className="text-xs text-gray-700">
                  {diff.added.length > 0 && <span className="mr-3 text-emerald-700">追加：{diff.added.join('、')}</span>}
                  {diff.removed.length > 0 && <span className="mr-3 text-red-700">削除：{diff.removed.join('、')}</span>}
                  {diff.changed.length > 0 && <span className="text-amber-700">内容変更：{diff.changed.join('、')}</span>}
                  {diff.added.length + diff.removed.length + diff.changed.length === 0 && 'コースの変更なし（注記・出典のみ）'}
                </p>
                {record.source_urls.length > 0 && (
                  <p className="text-xs">
                    根拠：
                    {record.source_urls.map((source) => (
                      <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                        {source.url}
                      </a>
                    ))}
                  </p>
                )}
                <AiReviewResult review={record.ai_review} />
                {rejecting?.id === record.id ? (
                  <div className="space-y-2">
                    <textarea
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                      rows={3}
                      maxLength={600}
                      placeholder="学校へのメールに載る、修正のお願い"
                      value={rejecting.reason}
                      onChange={(event) => setRejecting({ id: record.id, reason: event.target.value })}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy || !rejecting.reason.trim()}
                        onClick={async () => {
                          if (await post({ type: 'review', id: record.id, action: 'reject', reason: rejecting.reason.trim() })) {
                            setRejecting(null);
                            await load();
                          }
                        }}
                        className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        差し戻して学校に通知
                      </button>
                      <button type="button" onClick={() => setRejecting(null)} className="rounded-lg px-4 py-2 text-sm text-gray-600 hover:bg-gray-100">
                        やめる
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (await post({ type: 'review', id: record.id, action: 'approve' })) await load();
                      }}
                      className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      承認して公開
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRejecting({ id: record.id, reason: '' })}
                      className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      差し戻す
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-gray-900">キャンパス（{workspace.campuses.length}）</h3>
          {unverifiedAi.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">AI取得・未確認 {unverifiedAi.length}件</span>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (!confirm(`AIが取得した${unverifiedAi.length}キャンパス分を、内容を確認したうえで「確認済み」にしますか？（公開ページの見た目は変わりません）`)) return;
                  const result = await post({ type: 'verify_all_ai' });
                  if (result) {
                    alert(`${result.verified}件を確認済みにしました`);
                    await load();
                  }
                }}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                AI取得分をまとめて確認済みにする
              </button>
            </div>
          )}
        </div>
        {workspace.campuses.length === 0 && <p className="text-sm text-gray-500">対象のキャンパスが登録されていません。</p>}
        <div className="divide-y divide-gray-200 rounded-xl border border-gray-200">
          {workspace.campuses.map((campus) => {
            const published = byCampus(campus.key, 'published');
            const waiting = byCampus(campus.key, 'pending');
            const rejected = byCampus(campus.key, 'rejected');
            const badge = published ? resolveCampusCourseBadge(published) : null;
            return (
              <div key={campus.key} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-bold text-gray-900">
                      {campusLabel(campus)}
                      {campus.location_type && (
                        <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">
                          {CAMPUS_LOCATION_TYPE_LABELS[campus.location_type]}
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                      {published && isUnverifiedAiRecord(published) && (
                        <span className="mr-1 rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">AI取得・未確認</span>
                      )}
                      {published
                        ? `公開中・${badge?.kind === 'school_confirmed' ? '学校確認済み' : badge?.kind === 'official_site' ? '公式サイトをもとに掲載' : '最終確認'} ${formatYearMonth(badge?.date ?? null)}・${published.origin === 'school' ? '学校入力' : published.origin === 'ai' ? 'AI取得' : '運営入力'}`
                        : '未公開（ページでは「準備中」）'}
                      {waiting && '・学校の提出あり（確認待ち）'}
                      {rejected && `・差し戻し中（${rejected.reject_reason}）`}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {published && isUnverifiedAiRecord(published) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (await post({ type: 'review', id: published.id, action: 'verify' })) await load();
                        }}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        確認済みにする
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => (editing === campus.key ? setEditing(null) : startEdit(campus.key))}
                      className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
                    >
                      {editing === campus.key ? '閉じる' : published ? '運営が修正' : '運営が入力'}
                    </button>
                    {published && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const reason = prompt('取り下げの理由（内部記録用・任意）') ?? null;
                          if (reason === null) return;
                          if (await post({ type: 'review', id: published.id, action: 'withdraw', reason })) await load();
                        }}
                        className="rounded-lg px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        取り下げ
                      </button>
                    )}
                  </div>
                </div>
                {published && editing !== campus.key && (
                  <div className="mt-2 space-y-2">
                    <CourseList courses={published.courses} />
                    {(published.source_excerpt || published.internal_memo || published.source_urls.length > 0) && (
                      <details className="text-xs" open={isUnverifiedAiRecord(published)}>
                        <summary className="cursor-pointer text-gray-600">根拠・メモ（ページには出ません）</summary>
                        <div className="mt-2 space-y-2 rounded-lg bg-gray-50 p-3">
                          {published.source_urls.map((source) => (
                            <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="block break-all text-blue-600 hover:underline">
                              {source.url}
                            </a>
                          ))}
                          {published.source_excerpt && <p className="whitespace-pre-wrap text-gray-700">{published.source_excerpt}</p>}
                          {published.internal_memo && <p className="whitespace-pre-wrap text-gray-500">{published.internal_memo}</p>}
                        </div>
                      </details>
                    )}
                  </div>
                )}
                {editing === campus.key && draft && (
                  <div className="mt-4 space-y-4 rounded-lg bg-gray-50 p-4">
                    <CampusCourseForm
                      idPrefix={`admin-${campus.key}`}
                      draft={draft}
                      onChange={(next) => {
                        setDraft(next);
                        setCheck(null);
                      }}
                      suggestions={workspace.courseNameSuggestions}
                      disabled={busy}
                    />
                    <div className="grid gap-3 md:grid-cols-[12rem_minmax(0,1fr)]">
                      <label className="block text-xs font-medium text-gray-600">
                        公式サイトと照合した日
                        <input type="date" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" value={verifiedAt} onChange={(event) => setVerifiedAt(event.target.value)} />
                      </label>
                      <label className="block text-xs font-medium text-gray-600">
                        内部メモ（ページには出ません）
                        <input className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" maxLength={1000} value={memo} onChange={(event) => setMemo(event.target.value)} />
                      </label>
                    </div>
                    <label className="block text-xs font-medium text-gray-600">
                      根拠の原文抜粋（ページには出ません・学校からの問い合わせ対応用）
                      <textarea className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" rows={3} maxLength={4000} value={excerpt} onChange={(event) => setExcerpt(event.target.value)} />
                    </label>
                    <AiReviewResult review={check} />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const result = await post({ type: 'check', ...operatorPayload(campus.key) });
                          if (result) setCheck(result.ai_review as EditorialReview);
                        }}
                        className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        {busy ? '確認中…' : 'AI校閲'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !check}
                        title={check ? undefined : '先にAI校閲を実行してください'}
                        onClick={async () => {
                          if (!confirm('この内容で公開しますか？（学校詳細ページに1分ほどで反映されます）')) return;
                          if (await post({ type: 'publish', ...operatorPayload(campus.key) })) {
                            setEditing(null);
                            await load();
                          }
                        }}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        公開する
                      </button>
                    </div>
                    <p className="text-xs text-gray-500">
                      運営が公開した内容は「公式サイトをもとに掲載」と表示されます。学校が管理画面で「内容に相違ありません」を押すと「学校確認済み」に変わります。
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
