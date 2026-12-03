'use client';

import type { CampusCourseItem } from '@/lib/campus-courses/model';

// キャンパス1つ分のコース入力欄。学校ポータルと管理画面で共通に使う。

export interface CampusCourseDraft {
  courses: Array<{ name: string; attendance: string; note: string }>;
  public_note: string;
  source_url: string;
}

export function emptyDraft(): CampusCourseDraft {
  return { courses: [{ name: '', attendance: '', note: '' }], public_note: '', source_url: '' };
}

export function draftFrom(record: { courses: CampusCourseItem[]; public_note: string | null; source_urls?: Array<{ url: string }> } | null): CampusCourseDraft {
  if (!record || record.courses.length === 0) return emptyDraft();
  return {
    courses: record.courses.map((course) => ({ name: course.name, attendance: course.attendance ?? '', note: course.note ?? '' })),
    public_note: record.public_note ?? '',
    source_url: record.source_urls?.[0]?.url ?? '',
  };
}

/** APIに送る形（空行は落とす） */
export function draftToPayload(campusKey: string, draft: CampusCourseDraft) {
  return {
    campus_key: campusKey,
    courses: draft.courses
      .filter((course) => course.name.trim())
      .map((course) => ({ name: course.name.trim(), attendance: course.attendance.trim() || null, note: course.note.trim() || null })),
    public_note: draft.public_note.trim() || null,
    source_urls: draft.source_url.trim() ? [{ url: draft.source_url.trim() }] : [],
  };
}

const input = 'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';

export default function CampusCourseForm({
  idPrefix,
  draft,
  onChange,
  suggestions,
  disabled = false,
}: {
  idPrefix: string;
  draft: CampusCourseDraft;
  onChange: (draft: CampusCourseDraft) => void;
  /** コース名の候補（キャンパス間で表記を揃えるため） */
  suggestions: string[];
  disabled?: boolean;
}) {
  const update = (index: number, field: 'name' | 'attendance' | 'note', value: string) => {
    const courses = draft.courses.map((course, i) => (i === index ? { ...course, [field]: value } : course));
    onChange({ ...draft, courses });
  };
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= draft.courses.length) return;
    const courses = [...draft.courses];
    [courses[index], courses[target]] = [courses[target], courses[index]];
    onChange({ ...draft, courses });
  };

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <datalist id={`${idPrefix}-names`}>
        {suggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="space-y-3">
        <p className="text-xs text-gray-500">
          このキャンパスで開講しているコースだけを入力してください。同じコースは、ほかのキャンパスと同じ名前にそろえてください（候補から選べます）。
        </p>
        {draft.courses.map((course, index) => (
          <div key={index} className="rounded-lg border border-gray-200 bg-white p-3">
            <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
              <label className="block text-xs font-medium text-gray-600">
                コース名（必須）
                <input
                  className={`${input} mt-1`}
                  list={`${idPrefix}-names`}
                  maxLength={60}
                  value={course.name}
                  onChange={(event) => update(index, 'name', event.target.value)}
                  placeholder="例: 週5日通学コース"
                />
              </label>
              <label className="block text-xs font-medium text-gray-600">
                通学頻度・学び方
                <input
                  className={`${input} mt-1`}
                  maxLength={60}
                  value={course.attendance}
                  onChange={(event) => update(index, 'attendance', event.target.value)}
                  placeholder="例: 週5日・9:30〜15:00"
                />
              </label>
              <label className="block text-xs font-medium text-gray-600">
                備考
                <input
                  className={`${input} mt-1`}
                  maxLength={120}
                  value={course.note}
                  onChange={(event) => update(index, 'note', event.target.value)}
                  placeholder="例: 2026年度新設"
                />
              </label>
            </div>
            <div className="mt-2 flex justify-end gap-3 text-xs">
              <button type="button" onClick={() => move(index, -1)} disabled={index === 0} className="text-gray-600 hover:text-gray-900 disabled:opacity-30">
                ↑ 上へ
              </button>
              <button type="button" onClick={() => move(index, 1)} disabled={index === draft.courses.length - 1} className="text-gray-600 hover:text-gray-900 disabled:opacity-30">
                ↓ 下へ
              </button>
              <button
                type="button"
                onClick={() => onChange({ ...draft, courses: draft.courses.filter((_, i) => i !== index) })}
                disabled={draft.courses.length === 1}
                className="text-red-600 hover:text-red-800 disabled:opacity-30"
              >
                削除
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange({ ...draft, courses: [...draft.courses, { name: '', attendance: '', note: '' }] })}
          disabled={draft.courses.length >= 30}
          className="rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
        >
          ＋ コースを追加
        </button>
      </div>
      <label className="block text-xs font-medium text-gray-600">
        注記（任意・ページに表示されます）
        <textarea
          className={`${input} mt-1`}
          rows={2}
          maxLength={300}
          value={draft.public_note}
          onChange={(event) => onChange({ ...draft, public_note: event.target.value })}
          placeholder="例: 通学コースは定員に達し次第、募集を締め切ります。"
        />
      </label>
      <label className="block text-xs font-medium text-gray-600">
        根拠となる公式サイトのページ（任意・https://）
        <input
          className={`${input} mt-1`}
          type="url"
          maxLength={500}
          value={draft.source_url}
          onChange={(event) => onChange({ ...draft, source_url: event.target.value })}
          placeholder="https://example.ac.jp/campus/shinjuku/"
        />
      </label>
    </fieldset>
  );
}

/** 公開中と提出内容のコース名の差分（追加・削除） */
export function diffCourseNames(before: CampusCourseItem[], after: CampusCourseItem[]) {
  const beforeNames = new Set(before.map((course) => course.name));
  const afterNames = new Set(after.map((course) => course.name));
  return {
    added: after.filter((course) => !beforeNames.has(course.name)).map((course) => course.name),
    removed: before.filter((course) => !afterNames.has(course.name)).map((course) => course.name),
    changed: after
      .filter((course) => {
        const previous = before.find((item) => item.name === course.name);
        return previous && ((previous.attendance ?? '') !== (course.attendance ?? '') || (previous.note ?? '') !== (course.note ?? ''));
      })
      .map((course) => course.name),
  };
}
