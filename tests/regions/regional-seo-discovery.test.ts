import { describe, expect, it } from 'vitest';
import { getReviewListSeo, reviewPageNumber } from '@/lib/seo/review-list-seo';
import { buildReviewSitemapEntries, type SitemapReview } from '@/lib/seo/review-sitemap';
import { buildReviewRegionLinks, buildSchoolRegionLinks } from '@/lib/regions/regional-links';
import { getCampusCityOptions } from '@/lib/regions/campus-city-options';
import { isDefaultSchoolReviewsIndex } from '@/lib/schools/school-reviews-seo';
import type { SchoolCampusLocation } from '@/lib/types/schools';

const base = 'https://careeressence.jp/tsushin-kuchikomi';

describe('口コミの発見経路', () => {
  it('学校詳細を正規URLとする対象は、学校別口コミ一覧の既定表示', () => {
    expect(isDefaultSchoolReviewsIndex({})).toBe(true);
    expect(isDefaultSchoolReviewsIndex({ page: '1', sort: 'newest' })).toBe(true);
    expect(isDefaultSchoolReviewsIndex({ page: '2' })).toBe(false);
    expect(isDefaultSchoolReviewsIndex({ role: '保護者' })).toBe(false);
  });
  it('通常のページ送りを索引対象にし、条件付きの一覧は本文を取得しても索引に追加させない', () => {
    expect(getReviewListSeo(`${base}/reviews`, { page: '2' }).robots).toEqual({ index: true, follow: true });
    for (const params of [{ prefecture: '東京都' }, { sort: 'rating_desc' }, { campus_prefecture: '神奈川県', page: '2' }]) {
      const seo = getReviewListSeo(`${base}/reviews`, params);
      expect(seo.robots).toEqual({ index: false, follow: true });
      expect(seo.canonical).not.toBe(`${base}/reviews`);
    }
  });
  it('計測パラメータは正規URLに含めず、ページ番号の異常値を1にそろえる', () => {
    expect(getReviewListSeo(`${base}/reviews`, { page: ['2', '3'], utm_source: 'test', _rsc: '123' }).canonical)
      .toBe(`${base}/reviews?page=2`);
    for (const page of ['-1', '0', 'NaN', '2abc', 'Infinity', '9007199254740992']) expect(reviewPageNumber({ page })).toBe(1);
  });
  it('本文がある公開口コミでも、非公開校・統合済み校・曖昧な名前のURLはサイトマップに入れない', () => {
    const review: SitemapReview = { id: 'a', school_id: 'active', school_name: '現役校', created_at: '2026-10-28T00:00:00Z', good_comment: '実体験', bad_comment: '' };
    const entries = buildReviewSitemapEntries(base, [{ id: 'active', name: '現役校' }], [
      review, { ...review, id: 'hidden', school_id: 'hidden' },
      { ...review, id: 'empty', good_comment: '  ' },
      { ...review, id: 'legacy', school_id: null },
      { ...review, id: 'unknown', school_id: null, school_name: '未確認校' },
    ]);
    expect(entries.map(entry => entry.url)).toEqual([`${base}/reviews/a`, `${base}/reviews/legacy`]);
    expect(entries[0].lastModified).toEqual(new Date(review.created_at!));
    expect(buildReviewSitemapEntries(base, [{ id: 'a', name: '重複' }, { id: 'b', name: '重複' }], [{ ...review, school_id: null, school_name: '重複' }])).toEqual([]);
  });
});

describe('地域へのリンクと回答候補', () => {
  const locations: SchoolCampusLocation[] = [
    { prefecture: '沖縄県', city: 'うるま市', location_type: 'headquarters' },
    { prefecture: '神奈川県', city: '横浜市神奈川区', location_type: 'commute_campus' },
    { prefecture: '神奈川県', city: '横浜市西区', location_type: 'commute_campus' },
    { prefecture: '東京都', city: '町田市', location_type: 'commute_campus' },
    { prefecture: '大阪府', city: '大阪市北区', location_type: 'event_only' },
  ];
  it('口コミの所在地が市まで分かるときだけ、公開済みの市ページにリンクする', () => {
    expect(buildReviewRegionLinks('神奈川県', '横浜市').map(link => link.href)).toEqual([
      '/tsushin-kuchikomi/schools/prefecture/kanagawa/yokohama', '/tsushin-kuchikomi/schools/prefecture/kanagawa',
    ]);
    expect(buildReviewRegionLinks('東京都').map(link => link.href)).toEqual(['/tsushin-kuchikomi/schools/prefecture/tokyo']);
    expect(buildReviewRegionLinks('架空県', '横浜市')).toEqual([]);
    expect(buildReviewRegionLinks('東京都', '未公開市')).toHaveLength(1);
  });
  it('全国校でも本校以外の地域へリンクし、同じ市の重複や説明会会場は除く', () => {
    const links = buildSchoolRegionLinks(locations);
    expect(links.filter(link => link.href.endsWith('/yokohama'))).toHaveLength(1);
    expect(links.some(link => link.href.endsWith('/machida'))).toBe(true);
    expect(links.some(link => link.href.includes('osaka'))).toBe(false);
  });
  it('投稿フォームは選択した県の常設拠点だけを候補にし、番地を含めない', () => {
    expect(getCampusCityOptions([...locations, { prefecture: '東京都', city: '町田市森野1-1', location_type: 'commute_campus' }], '東京都')).toEqual(['町田市']);
    expect(getCampusCityOptions(locations, '神奈川県')).toEqual(['横浜市神奈川区', '横浜市西区']);
    expect(getCampusCityOptions(locations, '大阪府')).toEqual([]);
  });
});
