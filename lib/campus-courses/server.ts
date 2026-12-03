// キャンパス別の開講コース：サーバー側のデータ取得（service role で読む）

import type { SupabaseClient } from '@supabase/supabase-js';
import { isCampusCourseTarget, normalizeCampusLocations } from '@/lib/schools/campusLocations';
import type { SchoolCampusLocation } from '@/lib/types/schools';
import {
  normalizeCampusCourseItems,
  type CampusCourseAdminRecord,
  type CampusCourseRecord,
  type EditorialReview,
  type PublicCampusCourses,
} from './model';

/** 公開側に出す列だけ（原文抜粋・内部メモ・AI校閲結果は含めない） */
const PUBLIC_SELECT = 'campus_key, courses, public_note, verified_at, school_confirmed_at';
const PORTAL_SELECT = `id, school_id, ${PUBLIC_SELECT}, origin, status, submitted_scope, source_urls, reject_reason, reviewed_at, created_at`;
const ADMIN_SELECT = `${PORTAL_SELECT}, source_excerpt, internal_memo, ai_review`;

function toPublic(row: Record<string, unknown>): PublicCampusCourses {
  return {
    campus_key: String(row.campus_key),
    courses: normalizeCampusCourseItems(row.courses),
    public_note: typeof row.public_note === 'string' ? row.public_note : null,
    verified_at: typeof row.verified_at === 'string' ? row.verified_at : null,
    school_confirmed_at: typeof row.school_confirmed_at === 'string' ? row.school_confirmed_at : null,
  };
}

function toRecord(row: Record<string, unknown>): CampusCourseRecord {
  return {
    ...toPublic(row),
    id: String(row.id),
    school_id: String(row.school_id),
    origin: row.origin as CampusCourseRecord['origin'],
    status: row.status as CampusCourseRecord['status'],
    submitted_scope: row.submitted_scope as CampusCourseRecord['submitted_scope'],
    source_urls: Array.isArray(row.source_urls)
      ? (row.source_urls as Array<Record<string, unknown>>).filter((item) => typeof item?.url === 'string').map((item) => ({ url: String(item.url) }))
      : [],
    reject_reason: typeof row.reject_reason === 'string' ? row.reject_reason : null,
    reviewed_at: typeof row.reviewed_at === 'string' ? row.reviewed_at : null,
    created_at: String(row.created_at),
  };
}

function toAdminRecord(row: Record<string, unknown>): CampusCourseAdminRecord {
  return {
    ...toRecord(row),
    source_excerpt: typeof row.source_excerpt === 'string' ? row.source_excerpt : null,
    internal_memo: typeof row.internal_memo === 'string' ? row.internal_memo : null,
    ai_review: row.ai_review && typeof row.ai_review === 'object' ? (row.ai_review as EditorialReview) : null,
  };
}

/**
 * 学校詳細ページ用: 公開中のキャンパス別コース。テーブルが未作成（マイグレーション前）なら空を返す。
 */
export async function fetchPublicCampusCourses(supabase: SupabaseClient, schoolId: string): Promise<PublicCampusCourses[]> {
  const { data, error } = await supabase
    .from('school_campus_courses')
    .select(PUBLIC_SELECT)
    .eq('school_id', schoolId)
    .eq('status', 'published');
  if (error || !data) return [];
  return (data as Record<string, unknown>[]).map(toPublic).filter((item) => item.courses.length > 0);
}

export type CampusWorkspaceCampus = SchoolCampusLocation & { key: string };

export interface CampusCourseWorkspace<R extends CampusCourseRecord = CampusCourseRecord> {
  /** 入力対象のキャンパス（本校・通学キャンパス・サポート校で、キーが振られているもの） */
  campuses: CampusWorkspaceCampus[];
  /** キーがまだ振られていない対象キャンパスの数（運営が学校情報を保存し直すと振られる） */
  campusesWithoutKey: number;
  /** キャンパスごとの公開中・確認待ち・直近の差し戻し */
  records: R[];
  /** コース名の候補（学校全体のコース一覧と、他キャンパスで使っている名前） */
  courseNameSuggestions: string[];
  officialUrl: string | null;
  schoolName: string;
}

/**
 * 学校ポータル・管理画面の入力画面用。scope='admin' のときだけ内部管理の列も返す。
 * 返り値 null はテーブル未作成など取得に失敗したとき。
 */
export async function loadCampusCourseWorkspace(
  db: SupabaseClient,
  schoolId: string,
  scope: 'school' | 'admin'
): Promise<CampusCourseWorkspace<CampusCourseRecord | CampusCourseAdminRecord> | null> {
  const [school, rows, listing] = await Promise.all([
    db.from('schools').select('name, campus_locations, official_url').eq('id', schoolId).maybeSingle(),
    db
      .from('school_campus_courses')
      .select(scope === 'admin' ? ADMIN_SELECT : PORTAL_SELECT)
      .eq('school_id', schoolId)
      .in('status', ['pending', 'published', 'rejected'])
      .order('created_at', { ascending: false })
      .limit(500),
    db.from('school_course_listings').select('courses').eq('school_id', schoolId).eq('status', 'published').maybeSingle(),
  ]);
  if (school.error || !school.data || rows.error) return null;

  const targets = (normalizeCampusLocations(school.data.campus_locations) ?? []).filter(isCampusCourseTarget);
  const campuses = targets.filter((location): location is CampusWorkspaceCampus => Boolean(location.key));
  const keys = new Set(campuses.map((campus) => campus.key));

  // 差し戻しは、そのキャンパスで一番新しい原稿のときだけ見せる（後から出し直していれば不要）
  const all = (rows.data as unknown as Record<string, unknown>[]).map(scope === 'admin' ? toAdminRecord : toRecord);
  const latestByCampus = new Map<string, string>();
  for (const record of all) if (!latestByCampus.has(record.campus_key)) latestByCampus.set(record.campus_key, record.id);
  const records = all.filter(
    (record) => keys.has(record.campus_key) && (record.status !== 'rejected' || latestByCampus.get(record.campus_key) === record.id)
  );

  const names = new Set<string>();
  for (const course of normalizeCampusCourseItems(listing.data?.courses)) names.add(course.name);
  for (const record of records) for (const course of record.courses) names.add(course.name);

  return {
    campuses,
    campusesWithoutKey: targets.length - campuses.length,
    records,
    courseNameSuggestions: [...names],
    officialUrl: typeof school.data.official_url === 'string' ? school.data.official_url : null,
    schoolName: String(school.data.name ?? ''),
  };
}

/** 提出・公開の前に、キャンパスキーがその学校の入力対象キャンパスか確かめる */
export async function findTargetCampus(db: SupabaseClient, schoolId: string, campusKey: string) {
  const { data } = await db.from('schools').select('name, campus_locations, official_url').eq('id', schoolId).maybeSingle();
  const campus = (normalizeCampusLocations(data?.campus_locations) ?? []).find(
    (location) => location.key === campusKey && isCampusCourseTarget(location)
  );
  return campus && data
    ? { campus, schoolName: String(data.name ?? ''), officialUrl: typeof data.official_url === 'string' ? data.official_url : null }
    : null;
}
