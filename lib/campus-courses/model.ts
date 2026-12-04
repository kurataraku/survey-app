// キャンパス別の開講コース：型・入力チェック・確認バッジの判定。
// 公開ページ・学校ポータル・管理画面（クライアント含む）で共通に使うので、サーバー専用の処理は置かない。

import { z } from 'zod';
import type { SchoolCampusLocation } from '@/lib/types/schools';

export type CampusCourseStatus = 'pending' | 'published' | 'rejected' | 'superseded' | 'withdrawn';
export type CampusCourseOrigin = 'school' | 'operator' | 'ai';

export interface CampusCourseItem {
  /** コース名（学校の名称のまま。キャンパス間で同じコースは同じ表記にする） */
  name: string;
  /** 通学頻度・学び方（例: 週5日・午前中心） */
  attendance?: string | null;
  /** 備考（例: 2026年度新設） */
  note?: string | null;
}

/** AI校閲の結果（運営画面にだけ出す） */
export interface EditorialFinding {
  severity: 'high' | 'medium' | 'low';
  quote: string;
  reason: string;
  suggestion: string;
}
export interface EditorialReview {
  risk: 'high' | 'medium' | 'low' | 'unknown';
  findings: EditorialFinding[];
  model: string | null;
  failed: boolean;
  checked_at: string;
}

/** 公開ページに渡す形（内部管理の列は含めない） */
export interface PublicCampusCourses {
  campus_key: string;
  courses: CampusCourseItem[];
  public_note: string | null;
  verified_at: string | null;
  school_confirmed_at: string | null;
  /** 作成日時。AIが取得して運営が未確認の行は、これを「公式サイトをもとに掲載」の日付に使う */
  created_at: string;
}

/** 管理画面・学校ポータルで扱う原稿 */
export interface CampusCourseRecord extends PublicCampusCourses {
  id: string;
  school_id: string;
  origin: CampusCourseOrigin;
  status: CampusCourseStatus;
  submitted_scope: 'school' | 'operator';
  source_urls: Array<{ url: string }>;
  reject_reason: string | null;
  reviewed_at: string | null;
}

/** AIが取得して、運営も学校もまだ確認していない行か（管理画面でだけ区別する） */
export function isUnverifiedAiRecord(record: Pick<CampusCourseRecord, 'origin' | 'verified_at' | 'school_confirmed_at'>): boolean {
  return record.origin === 'ai' && !record.verified_at && !record.school_confirmed_at;
}

/** 管理画面専用の列も含む原稿 */
export interface CampusCourseAdminRecord extends CampusCourseRecord {
  source_excerpt: string | null;
  internal_memo: string | null;
  ai_review: EditorialReview | null;
}

const text = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.normalize('NFKC').trim() : value),
    z.string().max(max)
  );
const optionalText = (max: number) =>
  text(max).optional().nullable().transform((value) => (value ? value : null));

export const campusCourseItemSchema = z.object({
  name: text(60).pipe(z.string().min(1, 'コース名を入力してください。')),
  attendance: optionalText(60),
  note: optionalText(120),
});

const httpsUrl = z.string().trim().max(500).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}, 'https:// で始まるURLを入力してください。');

/** 学校・運営が出す原稿の共通部分 */
export const campusCourseInputSchema = z.object({
  campus_key: z.string().regex(/^[a-z0-9][a-z0-9-]{2,59}$/),
  courses: z
    .array(campusCourseItemSchema)
    .min(1, 'コースを1つ以上入力してください。')
    .max(30)
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length, '同じコース名が重複しています。'),
  public_note: optionalText(300),
  source_urls: z.array(z.object({ url: httpsUrl })).max(5).default([]),
});
export type CampusCourseInput = z.infer<typeof campusCourseInputSchema>;

/** 運営だけが入れる項目 */
export const operatorCampusCourseInputSchema = campusCourseInputSchema.extend({
  source_excerpt: optionalText(4000),
  internal_memo: optionalText(1000),
  verified_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});
export type OperatorCampusCourseInput = z.infer<typeof operatorCampusCourseInputSchema>;

export const campusCourseStatusLabels: Record<CampusCourseStatus, string> = {
  pending: '確認待ち',
  published: '公開中',
  rejected: '差し戻し',
  superseded: '過去の版',
  withdrawn: '取り下げ',
};

/** 確認から何か月で「最終確認」（黄色）に切り替えるか */
export const CAMPUS_COURSE_FRESH_MONTHS = 12;
/** 再確認のお願いを学校へ送るタイミング（確認から何か月後） */
export const CAMPUS_COURSE_REVERIFY_MONTHS = 11;

export type CampusCourseBadge =
  | { kind: 'school_confirmed'; date: string }
  | { kind: 'official_site'; date: string }
  | { kind: 'stale'; date: string | null };

function monthsAgo(months: number, now: Date): number {
  const date = new Date(now);
  date.setMonth(date.getMonth() - months);
  return date.getTime();
}

/**
 * 公開バッジの判定。
 * ・学校が確認（提出→承認、または「相違なし」）してから12か月以内 → 学校確認済み
 * ・公式サイトの内容をもとに掲載してから12か月以内 → 公式サイトをもとに掲載
 *   （運営が照合した日。AIが取得して運営が未確認の行は、取得日＝作成日を使う。公開ページでは区別しない）
 * ・どちらも12か月超 → 最終確認（黄色・注意文あり）
 */
export function resolveCampusCourseBadge(
  record: Pick<PublicCampusCourses, 'verified_at' | 'school_confirmed_at'> & { created_at?: string | null },
  now: Date = new Date()
): CampusCourseBadge {
  const threshold = monthsAgo(CAMPUS_COURSE_FRESH_MONTHS, now);
  const school = record.school_confirmed_at ? Date.parse(record.school_confirmed_at) : NaN;
  const sourceDate = record.verified_at ?? record.created_at ?? null;
  const verified = sourceDate
    ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ? `${sourceDate}T00:00:00+09:00` : sourceDate)
    : NaN;
  if (!Number.isNaN(school) && school >= threshold) return { kind: 'school_confirmed', date: record.school_confirmed_at! };
  if (!Number.isNaN(verified) && verified >= threshold) return { kind: 'official_site', date: sourceDate! };
  const latest = Math.max(Number.isNaN(school) ? 0 : school, Number.isNaN(verified) ? 0 : verified);
  return { kind: 'stale', date: latest > 0 ? new Date(latest).toISOString() : null };
}

/** 再確認の起点日時（ミリ秒）。学校の確認・運営の照合・作成日の新しいほう */
export function campusCourseLastCheckedAt(record: { verified_at: string | null; school_confirmed_at: string | null; created_at: string }): number {
  const school = record.school_confirmed_at ? Date.parse(record.school_confirmed_at) : 0;
  const verified = record.verified_at ? Date.parse(`${record.verified_at}T00:00:00+09:00`) : 0;
  return Math.max(school || 0, verified || Date.parse(record.created_at) || 0);
}

/** 「2026年11月」の形（日本時間） */
export function formatYearMonth(value: string | null): string {
  if (!value) return '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+09:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric' }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  return year && month ? `${year}年${month}月` : '';
}

/** キャンパスの表示名（例: 「東京都 新宿区」） */
export function campusLabel(location: Pick<SchoolCampusLocation, 'prefecture' | 'city'>): string {
  return `${location.prefecture} ${location.city}`;
}

export function normalizeCampusCourseItems(value: unknown): CampusCourseItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      name: typeof item.name === 'string' ? item.name : '',
      attendance: typeof item.attendance === 'string' && item.attendance ? item.attendance : null,
      note: typeof item.note === 'string' && item.note ? item.note : null,
    }))
    .filter((item) => item.name);
}
