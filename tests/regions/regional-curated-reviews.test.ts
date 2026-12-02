import { describe, expect, it } from 'vitest';
import {
  describeRegionalReview, selectRegionalSchoolReviews, type RegionalReviewExcerptSource,
} from '@/lib/schools/regionalReviewExcerpts';
import { buildRegionalReviewThemes, suggestRegionalReviewSelections } from '@/lib/schools/regionalReviewThemes';

const schools = [
  { id: 'a', name: '通信制高校A', slug: 'school-a', localReviewCount: 3 },
  { id: 'b', name: '通信制高校B', slug: 'school-b', localReviewCount: 0 },
  { id: 'c', name: '通信制高校C', slug: 'school-c', localReviewCount: 0 },
];
const sample = (
  id: string, school_id: string, prefecture: string, city: string | null, good_comment: string
): RegionalReviewExcerptSource => ({
  id, school_id, good_comment, respondent_role: '本人',
  answers: { campus_prefecture: prefecture, campus_city: city, attendance_frequency: '週1〜2' },
});
const sources = [
  sample('city', 'a', '神奈川県', '横浜市', '最初は週1日から通い、無理なく慣れることができました。'),
  sample('prefecture', 'a', '神奈川県', '川崎市', '先生がレポートの質問に返信してくださり、自宅でも課題に取り組めました。'),
  sample('fallback', 'b', '東京都', null, '自分のペースで学習を進めることができました。'),
  sample('unlisted', 'unlisted-school', '神奈川県', '横浜市', '欠席した日は授業の録画で振り返ることができました。'),
];

describe('地域ページの一覧とテーマ別口コミ', () => {
  const base = { schools, prefecture: '神奈川県', municipality: '横浜市' };
  const representatives = selectRegionalSchoolReviews({ ...base, reviews: sources });

  it('市内の体験を優先し、他県の体験は回答地域を明示する', () => {
    expect([...representatives.values()].map(({ id }) => id)).toEqual(['city', 'fallback']);
    expect(describeRegionalReview(representatives.get('b')!)).toEqual(['東京都の体験', '本人', '通学頻度 週1〜2日']);
  });

  it('採用済みの代表は新着で入れ替わらず、非公開時は公開済みの候補に戻る', () => {
    const preferredIds = ['prefecture'];
    expect(selectRegionalSchoolReviews({ ...base, reviews: sources, preferredIds }).get('a')?.id).toBe('prefecture');
    const remaining = sources.filter(({ id }) => id !== 'prefecture');
    expect(selectRegionalSchoolReviews({ ...base, reviews: remaining, preferredIds }).get('a')?.id).toBe('city');
  });

  it('一覧掲載済みと地域外の体験をテーマ欄に重複掲載しない', () => {
    const input = { ...base, sources, representatives };
    const suggestions = suggestRegionalReviewSelections(input);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ id: 'prefecture', theme: 'home' });
    const themes = buildRegionalReviewThemes(input, [...suggestions, ...suggestions]);
    expect(themes.flatMap(({ reviews }) => reviews).map(({ review }) => review.id)).toEqual(['prefecture']);
  });

  it('非公開になった回答と編集で原文が変わった抜粋を表示しない', () => {
    const input = { ...base, sources, representatives };
    const suggestions = suggestRegionalReviewSelections(input);
    const noLongerPublic = sources.filter(({ id }) => id !== 'prefecture');
    expect(buildRegionalReviewThemes({ ...input, sources: noLongerPublic }, suggestions)).toEqual([]);
    const edited = sources.map((source) => source.id === 'prefecture' ? { ...source, good_comment: '編集済みの回答です。' } : source);
    expect(buildRegionalReviewThemes({ ...input, sources: edited }, suggestions)).toEqual([]);
  });
});
