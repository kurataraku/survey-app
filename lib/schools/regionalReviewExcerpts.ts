import { unstable_cache } from 'next/cache';
import { createSupabaseClientWithLargeHeaders } from '@/lib/supabase/large-headers';
import { normalizeAreaName, type NormalizedArea } from '@/lib/regions/area-normalize';
import type { ReviewReasonGroupKey } from '@/lib/reviews/reason-groups';
import { resolveReviewCampusArea, resolveReviewCampusPlace } from '@/lib/schools/campusLocations';
import {
  matchReviewReasonGroupKeys,
  type RegionalRespondentRole,
} from '@/lib/schools/regionalReviews';
import type { SchoolCampusLocation } from '@/lib/types/schools';
import { REGIONAL_REVIEWS_CACHE_TAG } from '@/lib/schools/revalidateRegionalReviews';

/** 地域LPに載せる口コミ抜粋。回答者が申告したキャンパス所在地で絞り込んだもの */
export type RegionalReviewExcerpt = {
  id: string;
  schoolId: string;
  schoolName: string;
  schoolSlug: string | null;
  respondentRole: RegionalRespondentRole | null;
  enrollmentType: string | null;
  reasonGroupKeys: ReviewReasonGroupKey[];
  overall: number | null;
  attendance: string | null;
  /** municipality 指定時、回答者が市区町村まで申告しそれが一致した場合のみ true */
  isCityCampus: boolean;
  /** 回答された市区町村の正規化値（例: 「大阪市北区」）。公開できない回答は null */
  campusArea: NormalizedArea | null;
  campusPrefecture?: string | null;
  good: string | null;
  bad: string | null;
};

export type ExcerptSourceSchool = {
  id: string;
  name: string;
  slug: string | null;
  /** 県内キャンパスの口コミ件数。0件の学校は取得対象から外す */
  localReviewCount: number;
  /** 区名だけの市区町村回答を親市へ帰属させる判断に使う */
  campusLocations?: SchoolCampusLocation[] | null;
};

const LIMIT = 12;
const GOOD_LENGTH = 120;
const BAD_LENGTH = 90;

export type RegionalReviewExcerptSource = {
  id: string;
  school_id: string;
  respondent_role?: unknown;
  overall_satisfaction?: unknown;
  good_comment?: string | null;
  bad_comment?: string | null;
  created_at?: string | null;
  answers?: Record<string, unknown> | string | null;
};

function truncate(text: string | null | undefined, max: number): string | null {
  const trimmed = text?.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function parseAnswers(value: RegionalReviewExcerptSource['answers']): Record<string, unknown> {
  if (!value) return {};
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function optionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || null;
}

function toOverall(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const overall = Number(value);
  return Number.isFinite(overall) && overall >= 1 && overall <= 5 ? overall : null;
}

type RankedExcerpt = {
  excerpt: RegionalReviewExcerpt;
  /** 都市LPなど同じ地域の別ページで使っている口コミ。ほかに候補がない学校でだけ選ぶ */
  excluded: boolean;
  completeness: number;
  specificity: number;
  createdAt: string;
};

function isBetterExcerpt(candidate: RankedExcerpt, current: RankedExcerpt): boolean {
  // 都市LPでは、その市のキャンパスだと回答した口コミを県内のほかの口コミより先に選ぶ。
  // 県LPは isCityCampus が常に false なので、この比較は順位に影響しない。
  if (candidate.excerpt.isCityCampus !== current.excerpt.isCityCampus) {
    return candidate.excerpt.isCityCampus;
  }
  if (candidate.excluded !== current.excluded) return !candidate.excluded;
  if (candidate.completeness !== current.completeness) {
    return candidate.completeness > current.completeness;
  }
  if (candidate.specificity !== current.specificity) {
    return candidate.specificity > current.specificity;
  }
  return candidate.createdAt > current.createdAt;
}

function rankExcerpt(
  review: RegionalReviewExcerptSource,
  school: ExcerptSourceSchool,
  municipality?: string
): RankedExcerpt | null {
  const fullGood = optionalText(review.good_comment);
  const fullBad = optionalText(review.bad_comment);
  if (!fullGood && !fullBad) return null;

  const answers = parseAnswers(review.answers);
  const combinedLength = (fullGood?.length ?? 0) + (fullBad?.length ?? 0);
  const hasBoth = Boolean(fullGood && fullBad);
  // 両面が書かれ、十分な情報量がある口コミを優先する。評価値や回答者属性の値は順位に使わない。
  const completeness = hasBoth ? (combinedLength >= 120 ? 3 : 2) : combinedLength >= 80 ? 1 : 0;
  const campusCity = municipality
    ? resolveReviewCampusArea(answers.campus_city, answers.campus_prefecture, school.campusLocations)
    : null;
  const campusPlace = resolveReviewCampusPlace(answers.campus_prefecture, answers.campus_city, school.campusLocations);
  const respondentRole =
    review.respondent_role === '本人' || review.respondent_role === '保護者'
      ? review.respondent_role
      : null;

  return {
    excerpt: {
      id: review.id,
      schoolId: school.id,
      schoolName: school.name,
      schoolSlug: school.slug,
      respondentRole,
      enrollmentType: optionalText(answers.enrollment_type),
      reasonGroupKeys: matchReviewReasonGroupKeys(answers.reason_for_choosing),
      overall: toOverall(review.overall_satisfaction),
      attendance: optionalText(answers.attendance_frequency),
      isCityCampus: Boolean(municipality) && campusCity?.municipality === municipality,
      campusArea: campusPlace?.area ?? null,
      campusPrefecture: campusPlace?.prefecture ?? null,
      good: truncate(fullGood, GOOD_LENGTH),
      bad: truncate(fullBad, BAD_LENGTH),
    },
    excluded: false,
    completeness,
    // 原文の情報量を具体性の再現可能な代理指標にする。長文だけが過度に有利にならないよう上限を設ける。
    specificity: Math.min(combinedLength, 400),
    createdAt: review.created_at ?? '',
  };
}

/**
 * 地域口コミから学校ごとの代表1件を選ぶ純粋関数。
 * 完全性、具体性、新しさの順で比較し、回答者属性・理由・入学区分・評価の値は順位に使わない。
 * excludeReviewIds の口コミは、同じ学校にほかの候補がない場合にだけ選ぶ。
 */
/** 一覧の並びと件数上限から、カードに載せる口コミIDだけを取り出す */
export function collectFeaturedExcerptIds(
  excerpts: RegionalReviewExcerpt[],
  schoolOrder: Array<{ id: string; localReviewCount: number }>,
  limit: number
): string[] {
  const excerptBySchool = new Map(excerpts.map((excerpt) => [excerpt.schoolId, excerpt]));
  const ids: string[] = [];
  for (const school of schoolOrder) {
    if (school.localReviewCount <= 0) continue;
    const excerpt = excerptBySchool.get(school.id);
    if (!excerpt) continue;
    ids.push(excerpt.id);
    if (ids.length >= limit) break;
  }
  return ids;
}

/**
 * 新しい都市LPが後回しにする口コミ。県LPと既存都市LP（名古屋）は変えない。
 * 同じ県の新しい都市LPは登録順で、先のページが使った口コミを後回しにする。
 */
export function reservedExcerptIdsForNewCityLanding(input: {
  selfSlug: string;
  siblings: Array<{
    slug: string;
    publishWave: 'existing' | 'phase1_station' | 'phase2_ward' | 'phase3_low_review';
    featuredExcerptIds: string[];
  }>;
  prefectureFeaturedExcerptIds: string[];
}): string[] {
  const selfIndex = input.siblings.findIndex((city) => city.slug === input.selfSlug);
  const reserved = new Set(input.prefectureFeaturedExcerptIds);
  for (const [index, city] of input.siblings.entries()) {
    if (city.slug === input.selfSlug) continue;
    if (city.publishWave === 'existing' || (selfIndex >= 0 && index < selfIndex)) {
      for (const id of city.featuredExcerptIds) reserved.add(id);
    }
  }
  return [...reserved];
}

export function selectRepresentativeRegionalReviewExcerpts(input: {
  schools: ExcerptSourceSchool[];
  reviews: RegionalReviewExcerptSource[];
  municipality?: string;
  limit?: number;
  excludeReviewIds?: Iterable<string>;
}): RegionalReviewExcerpt[] {
  const excludeReviewIds = new Set(input.excludeReviewIds ?? []);
  const requestedLimit = input.limit ?? LIMIT;
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(0, Math.floor(requestedLimit))
    : LIMIT;
  if (limit === 0) return [];

  const targets = input.schools
    .filter((school) => school.localReviewCount > 0)
    .sort((a, b) => b.localReviewCount - a.localReviewCount || a.name.localeCompare(b.name, 'ja'));
  const schoolById = new Map(targets.map((school) => [school.id, school]));
  const bestBySchool = new Map<string, RankedExcerpt>();
  const municipality = input.municipality
    ? normalizeAreaName(input.municipality)?.municipality ?? input.municipality
    : undefined;

  for (const review of input.reviews) {
    const school = schoolById.get(review.school_id);
    if (!school) continue;
    const candidate = rankExcerpt(review, school, municipality);
    if (!candidate) continue;
    candidate.excluded = excludeReviewIds.has(review.id);
    const current = bestBySchool.get(school.id);
    if (!current || isBetterExcerpt(candidate, current)) {
      bestBySchool.set(school.id, candidate);
    }
  }

  const result: RegionalReviewExcerpt[] = [];
  for (const school of targets) {
    const selected = bestBySchool.get(school.id);
    if (selected) result.push(selected.excerpt);
    if (result.length >= limit) break;
  }
  return result;
}

const REVIEW_PAGE_SIZE = 250;

const getPublicReviewPage = unstable_cache(async (after: string | null) => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return [];
  const supabase = createSupabaseClientWithLargeHeaders(url, key);
  let query = supabase
    .from('survey_responses')
    .select(
      'id,school_id,respondent_role,overall_satisfaction,good_comment,bad_comment,created_at,campus_prefecture:answers->campus_prefecture,campus_city:answers->>campus_city,attendance_frequency:answers->>attendance_frequency,enrollment_type:answers->>enrollment_type,reason_for_choosing:answers->reason_for_choosing'
    )
    .eq('is_public', true)
    .not('school_id', 'is', null)
    .order('id')
    .limit(REVIEW_PAGE_SIZE);
  if (after) query = query.gt('id', after);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(({ campus_prefecture, campus_city, attendance_frequency, enrollment_type, reason_for_choosing, ...row }) => ({
    ...row,
    answers: { campus_prefecture, campus_city, attendance_frequency, enrollment_type, reason_for_choosing },
  })) as RegionalReviewExcerptSource[];
}, ['regional-public-review-page-v1'], { revalidate: 3600, tags: [REGIONAL_REVIEWS_CACHE_TAG] });

export async function getPublicRegionalReviewSources(): Promise<RegionalReviewExcerptSource[]> {
  const reviews: RegionalReviewExcerptSource[] = [];
  let after: string | null = null;
  for (;;) {
    const batch = await getPublicReviewPage(after);
    reviews.push(...batch);
    if (batch.length < REVIEW_PAGE_SIZE) return reviews;
    after = batch[batch.length - 1].id;
  }
}

export function selectRegionalSchoolReviews(input: {
  schools: ExcerptSourceSchool[];
  reviews: RegionalReviewExcerptSource[];
  prefecture: string;
  municipality?: string;
  preferredIds?: readonly string[];
}): Map<string, RegionalReviewExcerpt> {
  const schools = new Map(input.schools.map((school) => [school.id, school]));
  const preferredIds = new Set(input.preferredIds);
  const bestBySchool = new Map<string, RankedExcerpt>();
  for (const review of input.reviews) {
    const school = schools.get(review.school_id);
    if (!school) continue;
    const candidate = rankExcerpt(review, school, input.municipality);
    if (!candidate) continue;
    candidate.excluded = !preferredIds.has(review.id);
    const current = bestBySchool.get(school.id);
    const local = candidate.excerpt.campusPrefecture === input.prefecture;
    if (!local) candidate.excerpt.isCityCampus = false;
    const currentLocal = current?.excerpt.campusPrefecture === input.prefecture;
    const choose = !current || (candidate.excluded !== current.excluded
      ? !candidate.excluded
      : local === currentLocal ? isBetterExcerpt(candidate, current) : local);
    if (choose) {
      bestBySchool.set(school.id, candidate);
    }
  }
  return new Map([...bestBySchool].map(([id, entry]) => [id, entry.excerpt]));
}

export function describeRegionalReview(excerpt: RegionalReviewExcerpt): string[] {
  const place = [excerpt.campusPrefecture, excerpt.campusArea?.city].filter(Boolean).join(' ');
  const labels = [place ? `${place}の体験` : '通学先の地域は未確認'];
  if (excerpt.respondentRole) labels.push(excerpt.respondentRole);
  if (excerpt.attendance) {
    const attendance = /^週[0-9０-９〜～-]+$/.test(excerpt.attendance) ? `${excerpt.attendance}日` : excerpt.attendance;
    labels.push(`通学頻度 ${attendance.replace('ほぼオンライン/自宅', 'ほぼ自宅・オンライン')}`);
  }
  return labels;
}

export function getRegionalReviewExcerpt(
  source: RegionalReviewExcerptSource, school: ExcerptSourceSchool, municipality?: string
): RegionalReviewExcerpt | null {
  return rankExcerpt(source, school, municipality)?.excerpt ?? null;
}
