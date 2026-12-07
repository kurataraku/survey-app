// 学校詳細ページ「キャンパス別の開講コース」の表示データを組み立てる（サーバー・クライアント共通の純粋関数）

import { getPrefectureSlug } from '@/lib/prefectures';
import { isCampusCourseTarget } from '@/lib/schools/campusLocations';
import type { SchoolCampusLocation } from '@/lib/types/schools';
import type { PublicCampusCourses } from './model';

export interface CampusCourseViewItem {
  key: string;
  location: SchoolCampusLocation;
  /** 公開中のコース情報。無ければ「準備中」 */
  data: PublicCampusCourses | null;
}

export interface CampusCourseView {
  /** セクションを出すか（対象キャンパス2つ以上・公開中のコース情報1件以上） */
  visible: boolean;
  /** 都道府県ごと（campus_locations の並び順で最初に出てきた順）。各都道府県の中は、コース情報があるキャンパスが先 */
  groups: Array<{ prefecture: string; items: CampusCourseViewItem[] }>;
  items: CampusCourseViewItem[];
  /** 公開中のコース情報があるキャンパスのキー（所在地チップのリンク先） */
  keysWithData: string[];
  /** 絞り込み用のコース名（出てきた順・重複なし） */
  courseNames: string[];
  prefectures: string[];
  /** 一覧に含めない拠点（スクーリング会場など）。注記に出す */
  excludedLocations: SchoolCampusLocation[];
}

export function buildCampusCourseView(
  locations: SchoolCampusLocation[] | null | undefined,
  campusCourses: PublicCampusCourses[] | null | undefined
): CampusCourseView {
  const byKey = new Map((campusCourses ?? []).map((item) => [item.campus_key, item]));
  const all = locations ?? [];
  const items: CampusCourseViewItem[] = all
    .filter((location) => isCampusCourseTarget(location) && location.key)
    .map((location) => ({ key: location.key!, location, data: byKey.get(location.key!) ?? null }));

  const groups: CampusCourseView['groups'] = [];
  for (const item of items) {
    const group = groups.find((candidate) => candidate.prefecture === item.location.prefecture);
    if (group) group.items.push(item);
    else groups.push({ prefecture: item.location.prefecture, items: [item] });
  }
  // 同じ都道府県の中では、コース情報があるキャンパスを先に出す（並べ替えは安定なので、それぞれの中は元の順）
  for (const group of groups) group.items.sort((a, b) => Number(Boolean(b.data)) - Number(Boolean(a.data)));

  const keysWithData = items.filter((item) => item.data).map((item) => item.key);
  const courseNames = [...new Set(items.flatMap((item) => item.data?.courses.map((course) => course.name) ?? []))];
  return {
    visible: items.length >= 2 && keysWithData.length >= 1,
    groups,
    items,
    keysWithData,
    courseNames,
    prefectures: groups.map((group) => group.prefecture),
    excludedLocations: all.filter((location) => !isCampusCourseTarget(location) && location.location_type !== 'event_only'),
  };
}

/** 所在地チップから「このキャンパスを開いて」と伝えるイベント名 */
export const CAMPUS_COURSES_OPEN_EVENT = 'campus-courses:open';

/** 上部の都道府県チップから「この県の見出しへ」と伝えるイベント名。detail は都道府県名 */
export const CAMPUS_COURSES_OPEN_AREA_EVENT = 'campus-courses:open-area';

/** 都道府県グループのアンカー。#campus-<key> と重ならないよう campus-area- を付ける */
export function campusAreaAnchorId(prefecture: string): string {
  return `campus-area-${getPrefectureSlug(prefecture)}`;
}
