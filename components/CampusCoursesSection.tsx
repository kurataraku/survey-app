'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { appPath } from '@/lib/base-path';
import {
  CAMPUS_LOCATION_TYPE_LABELS,
  formatCampusNearestStations,
  getCampusNearestStations,
} from '@/lib/schools/campusLocations';
import {
  formatYearMonth,
  resolveCampusCourseBadge,
  type CampusCourseBadge,
} from '@/lib/campus-courses/model';
import {
  CAMPUS_COURSES_OPEN_AREA_EVENT,
  CAMPUS_COURSES_OPEN_EVENT,
  campusAreaAnchorId,
  type CampusCourseView,
  type CampusCourseViewItem,
} from '@/lib/campus-courses/view';
import { getPrefectureBySlug } from '@/lib/prefectures';

/*
 * 学校詳細ページ「キャンパス別の開講コース」。
 *
 * クロール対策（静的HTMLで読ませる）:
 * - 全キャンパスの中身を、閉じているもの・一覧の折りたたみで隠れているものも含めて最初のHTMLに出す。開閉はネイティブの <details> で、
 *   開いたときだけ描画する条件分岐・マウント後だけの描画・クライアントでのデータ取得はしない。
 * - HTMLは「先頭だけ開いた」状態で出し、PCでキャンパスが3つ以下のときだけ表示後に残りを開く。
 * - 絞り込み・一覧の折りたたみは hidden で隠すだけで要素は消さない。URLにクエリを付けない（静的生成を壊さないため）。
 *
 * 横にはみ出さない:
 * - 横スクロールの並びは使わない。エリアやコースが多い学校は選択式、少ない学校は折り返すボタンにする。
 * - キャンパスが多い学校は、コース情報のあるキャンパスを先頭から数件だけ見せ、残りは「すべてのキャンパスを見る」で出す。
 *   絞り込み中・所在地チップやリンクから来たときは全件を対象にする。
 */

const DESKTOP_QUERY = '(min-width: 1024px)';
const OPEN_ALL_ON_DESKTOP_MAX = 3;
/** キャンパスがこれより多い学校は、一覧を折りたたんで先頭だけ見せる */
const COLLAPSE_ABOVE = 8;
/** 折りたたみ時に見せる、コース情報があるキャンパスの数 */
const PREVIEW_COUNT = 5;
/** エリア・コースがこれより多いときは、ボタンでなく選択式にする */
const AREA_CHIPS_MAX = 6;
const COURSE_CHIPS_MAX = 8;
/** 閉じた行に並べるコース名の数（残りは「ほか◯コース」。全コースは開いた中身に出る） */
const SUMMARY_COURSES_MAX = 3;

interface Props {
  view: CampusCourseView;
  schoolName: string;
  officialUrl: string | null;
}

function Badge({ badge }: { badge: CampusCourseBadge }) {
  const month = formatYearMonth(badge.date);
  if (badge.kind === 'school_confirmed') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800 ring-1 ring-inset ring-emerald-200">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-emerald-700">
          <path d="M5 12l5 5 9-10" />
        </svg>
        学校確認済み {month}
      </span>
    );
  }
  if (badge.kind === 'official_site') {
    return (
      <span className="inline-flex whitespace-nowrap rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-200">
        公式サイトをもとに掲載 {month}
      </span>
    );
  }
  return (
    <span className="inline-flex whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200">
      最終確認 {month || '不明'}
    </span>
  );
}

// 画面幅（PCか）。サーバーと最初の描画では false（＝スマホの規則で先頭だけ開く）にし、表示後に実際の幅へ切り替える
function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const isDesktopNow = () => window.matchMedia(DESKTOP_QUERY).matches;
const isDesktopOnServer = () => false;

function sourceLine(badge: CampusCourseBadge): string {
  const month = formatYearMonth(badge.date);
  if (badge.kind === 'school_confirmed') return `出典：学校からの提供情報（${month}確認）`;
  if (badge.kind === 'official_site') return `出典：学校公式サイト（${month}確認）`;
  return `出典：学校公式サイト・学校からの提供情報（${month || '確認日不明'}時点）`;
}

function placeName(item: CampusCourseViewItem) {
  return item.location.city;
}

function typeLabel(item: CampusCourseViewItem) {
  return item.location.location_type ? CAMPUS_LOCATION_TYPE_LABELS[item.location.location_type] : null;
}

function Chevron({ open }: { open?: boolean }) {
  return (
    <svg
      className={`h-5 w-5 shrink-0 text-gray-400 transition-transform ${open === undefined ? 'group-open:rotate-180' : open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
    </svg>
  );
}

export default function CampusCoursesSection({ view, schoolName, officialUrl }: Props) {
  // 画面に出る順（都道府県ごと・コース情報があるキャンパスが先）
  const ordered = useMemo(() => view.groups.flatMap((group) => group.items), [view.groups]);
  const firstKey = ordered.find((item) => item.data)?.key ?? null;
  const previewKeys = useMemo(
    () => new Set(ordered.filter((item) => item.data).slice(0, PREVIEW_COUNT).map((item) => item.key)),
    [ordered]
  );
  const collapsible = view.items.length > COLLAPSE_ABOVE;
  const [expanded, setExpanded] = useState(false);
  const isDesktop = useSyncExternalStore(subscribeDesktop, isDesktopNow, isDesktopOnServer);
  // 初期の開閉: HTML（サーバー）は先頭だけ開く。PCでキャンパスが3つ以下なら表示後に全部開く
  const openAllByDefault = isDesktop && view.keysWithData.length <= OPEN_ALL_ON_DESKTOP_MAX;
  // 利用者が開閉したキャンパス（初期の開閉より優先する）
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const isOpen = (key: string) => toggled.get(key) ?? (openAllByDefault || key === firstKey);
  const [area, setArea] = useState<string | null>(null);
  const [course, setCourse] = useState<string | null>(null);
  const badges = useMemo(
    () => new Map(view.items.filter((item) => item.data).map((item) => [item.key, resolveCampusCourseBadge(item.data!)])),
    [view.items]
  );

  const setOpen = useCallback((key: string, open: boolean) => {
    setToggled((current) => {
      if (current.get(key) === open) return current;
      const next = new Map(current);
      next.set(key, open);
      return next;
    });
  }, []);

  const openCampus = useCallback((key: string) => {
    if (!view.items.some((item) => item.key === key)) return;
    setArea(null);
    setCourse(null);
    setExpanded(true);
    setOpen(key, true);
    requestAnimationFrame(() => document.getElementById(`campus-${key}`)?.scrollIntoView({ block: 'start' }));
  }, [view.items, setOpen]);

  const [areaScrollId, setAreaScrollId] = useState<string | null>(null);

  const openArea = useCallback((prefecture: string) => {
    if (!view.groups.some((group) => group.prefecture === prefecture)) return;
    setArea(null);
    setCourse(null);
    setExpanded(true);
    setAreaScrollId(campusAreaAnchorId(prefecture));
  }, [view.groups]);

  useEffect(() => {
    if (!areaScrollId) return;
    const id = areaScrollId;
    let frame = 0;
    let attempts = 0;
    const tick = () => {
      const node = document.getElementById(id);
      if (node && !node.hidden) {
        node.scrollIntoView({ block: 'start' });
        setAreaScrollId(null);
        return;
      }
      attempts += 1;
      if (attempts < 4) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [areaScrollId, expanded, area, course]);

  useEffect(() => {
    // 所在地チップ・#campus-<key> のリンクから来たら、絞り込みと折りたたみを解除してそのキャンパスを開く。
    // #campus-area-<slug> は県見出しへ。先に判定しないと #campus-<key> の正規表現に吸われる。
    const fromHash = () => {
      const areaMatch = /^#campus-area-([a-z0-9-]+)$/.exec(window.location.hash);
      if (areaMatch) {
        const prefecture = getPrefectureBySlug(areaMatch[1]);
        if (prefecture) openArea(prefecture);
        return;
      }
      const match = /^#campus-([a-z0-9-]+)$/.exec(window.location.hash);
      if (match) openCampus(match[1]);
    };
    const fromChip = (event: Event) => openCampus(String((event as CustomEvent<string>).detail ?? ''));
    const fromAreaChip = (event: Event) => openArea(String((event as CustomEvent<string>).detail ?? ''));
    const initial = requestAnimationFrame(fromHash);
    window.addEventListener('hashchange', fromHash);
    window.addEventListener(CAMPUS_COURSES_OPEN_EVENT, fromChip);
    window.addEventListener(CAMPUS_COURSES_OPEN_AREA_EVENT, fromAreaChip);
    return () => {
      cancelAnimationFrame(initial);
      window.removeEventListener('hashchange', fromHash);
      window.removeEventListener(CAMPUS_COURSES_OPEN_EVENT, fromChip);
      window.removeEventListener(CAMPUS_COURSES_OPEN_AREA_EVENT, fromAreaChip);
    };
  }, [openCampus, openArea]);

  const matches = (item: CampusCourseViewItem) =>
    (!area || item.location.prefecture === area) &&
    (!course || Boolean(item.data?.courses.some((entry) => entry.name === course)));
  const filtered = Boolean(area || course);
  // 折りたたみ中は、先頭のコース情報ありキャンパスだけ見せる（絞り込み中は全件を対象にする）
  const collapsed = collapsible && !expanded && !filtered;
  const isShown = (item: CampusCourseViewItem) => matches(item) && (!collapsed || previewKeys.has(item.key));
  const shownCount = view.items.filter(matches).length;
  const excluded = course
    ? view.items.filter((item) => (!area || item.location.prefecture === area) && !matches(item))
    : [];
  const showAreaFilter = view.prefectures.length >= 2;
  const showCourseFilter = view.courseNames.length >= 2;
  const areaAsSelect = view.prefectures.length > AREA_CHIPS_MAX;
  const courseAsSelect = view.courseNames.length > COURSE_CHIPS_MAX;
  const reportHref = `${appPath('/contact')}?${new URLSearchParams({ subject: '掲載内容の誤り（キャンパス別コース）', school: schoolName }).toString()}`;

  const chip = (active: boolean) =>
    `rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition-colors ${
      active ? 'bg-blue-600 text-white ring-blue-600' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50'
    }`;
  const filterRow = 'flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3';
  const filterLabel = 'shrink-0 text-xs font-bold text-gray-500 sm:w-20';
  const selectClass = 'min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm sm:max-w-xs';

  return (
    <section id="section-campus-courses" className="min-w-0 bg-white rounded-2xl shadow-md p-6 md:p-8 border border-gray-200 scroll-mt-24">
      <h2 className="text-xl font-bold text-gray-900 mb-2">キャンパス別の開講コース</h2>
      <p className="text-sm text-gray-600 leading-relaxed mb-5">
        {schoolName}は、キャンパスによって開講しているコースが異なります。通いたいキャンパスで希望のコースを選べるか確認しましょう。
      </p>

      {(showAreaFilter || showCourseFilter) && (
        <div className="mb-5 space-y-3 rounded-xl bg-gray-50 p-4">
          {showAreaFilter && (
            <div className={filterRow}>
              {areaAsSelect ? (
                <>
                  <label htmlFor="campus-area-filter" className={filterLabel}>
                    エリア
                  </label>
                  <select
                    id="campus-area-filter"
                    value={area ?? ''}
                    onChange={(event) => setArea(event.target.value || null)}
                    className={selectClass}
                  >
                    <option value="">すべてのエリア（{view.items.length}）</option>
                    {view.groups.map((group) => (
                      <option key={group.prefecture} value={group.prefecture}>
                        {group.prefecture}（{group.items.length}）
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <span id="campus-area-label" className={filterLabel}>
                    エリア
                  </span>
                  <div role="group" aria-labelledby="campus-area-label" className="flex min-w-0 flex-wrap gap-2">
                    <button type="button" className={chip(!area)} aria-pressed={!area} onClick={() => setArea(null)}>
                      すべて {view.items.length}
                    </button>
                    {view.groups.map((group) => (
                      <button
                        key={group.prefecture}
                        type="button"
                        className={chip(area === group.prefecture)}
                        aria-pressed={area === group.prefecture}
                        onClick={() => setArea(area === group.prefecture ? null : group.prefecture)}
                      >
                        {group.prefecture} {group.items.length}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          {showCourseFilter && (
            <div className={filterRow}>
              <label htmlFor="campus-course-filter" className={filterLabel}>
                希望のコース
              </label>
              <select
                id="campus-course-filter"
                value={course ?? ''}
                onChange={(event) => setCourse(event.target.value || null)}
                className={`${selectClass} ${courseAsSelect ? '' : 'sm:hidden'}`}
              >
                <option value="">すべてのコース</option>
                {view.courseNames.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
              {!courseAsSelect && (
                <div className="hidden min-w-0 flex-wrap gap-2 sm:flex">
                  <button type="button" className={chip(!course)} aria-pressed={!course} onClick={() => setCourse(null)}>
                    すべて
                  </button>
                  {view.courseNames.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={chip(course === name)}
                      aria-pressed={course === name}
                      onClick={() => setCourse(course === name ? null : name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {filtered && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-3">
              <p className="text-sm text-gray-700" aria-live="polite">
                {[area, course].filter(Boolean).join('・')}で <span className="font-bold">{shownCount}</span> キャンパス
              </p>
              <button
                type="button"
                className="text-sm font-medium text-blue-600 hover:text-blue-800"
                onClick={() => {
                  setArea(null);
                  setCourse(null);
                }}
              >
                絞り込みを解除
              </button>
            </div>
          )}
        </div>
      )}

      <div id="campus-course-list" className="space-y-6">
        {view.groups.map((group) => {
          const groupHidden = group.items.every((item) => !isShown(item));
          return (
            <div
              key={group.prefecture}
              id={campusAreaAnchorId(group.prefecture)}
              hidden={groupHidden}
              className="scroll-mt-28"
            >
              <h3 className="mb-2 text-base font-bold text-gray-900">{group.prefecture}</h3>
              {/* 区切り線は「見えている行どうしの間」だけに引く（hidden の行があっても線が二重にならない） */}
              <div className="overflow-hidden rounded-xl border border-gray-200 [&>:not([hidden])~:not([hidden])]:border-t">
                {group.items.map((item) => {
                  const stations = formatCampusNearestStations(getCampusNearestStations(item.location));
                  const label = typeLabel(item);
                  const heading = (
                    <span className="flex min-w-0 flex-col gap-1 sm:w-48 sm:shrink-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-bold text-gray-900">{placeName(item)}</span>
                        {label && (
                          <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600">{label}</span>
                        )}
                      </span>
                      {stations && <span className="text-xs text-gray-500">最寄り駅：{stations}</span>}
                    </span>
                  );

                  if (!item.data) {
                    return (
                      <div
                        key={item.key}
                        id={`campus-${item.key}`}
                        hidden={!isShown(item)}
                        className="flex scroll-mt-28 flex-col gap-1 border-gray-200 px-4 py-3 sm:flex-row sm:items-center sm:gap-5"
                      >
                        {heading}
                        <p className="text-xs text-gray-500 sm:text-sm">
                          コース情報は準備中です。
                          {officialUrl && (
                            <a href={officialUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">
                              公式サイトで確認
                            </a>
                          )}
                        </p>
                      </div>
                    );
                  }

                  const data = item.data;
                  const badge = badges.get(item.key)!;
                  // 閉じた行のコース名: 絞り込み中のコースを先頭に、先頭から数件だけ
                  const summaryCourses = course
                    ? [...data.courses.filter((entry) => entry.name === course), ...data.courses.filter((entry) => entry.name !== course)]
                    : data.courses;
                  const moreCourses = summaryCourses.length - SUMMARY_COURSES_MAX;
                  return (
                    <details
                      key={item.key}
                      id={`campus-${item.key}`}
                      hidden={!isShown(item)}
                      open={isOpen(item.key)}
                      onToggle={(event) => {
                        // 表示に合わせて開閉を記録する（利用者の操作・ページ内検索で開いた場合も含む）
                        const opened = event.currentTarget.open;
                        if (opened !== isOpen(item.key)) setOpen(item.key, opened);
                      }}
                      className="group scroll-mt-28 border-gray-200"
                    >
                      {/* スマホ: 1行目に地名と開閉の印、2行目にコース名。PC: 地名・コース名・表示の根拠を横に並べる。
                          開いたらコース名の並びは隠す（下に全コースが出るため） */}
                      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3.5 hover:bg-gray-50 sm:items-center [&::-webkit-details-marker]:hidden">
                        <span className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-5">
                          {heading}
                          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 group-open:hidden">
                            {summaryCourses.slice(0, SUMMARY_COURSES_MAX).map((entry) => (
                              <span
                                key={entry.name}
                                className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                                  course === entry.name ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'
                                }`}
                              >
                                {entry.name}
                              </span>
                            ))}
                            {moreCourses > 0 && <span className="text-xs text-gray-500">ほか{moreCourses}コース</span>}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-3">
                          <span className="hidden lg:inline-flex">
                            <Badge badge={badge} />
                          </span>
                          <Chevron />
                        </span>
                      </summary>

                      <div className="border-t border-gray-100 bg-gray-50/60 px-4 py-4">
                        {badge.kind === 'stale' && (
                          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 ring-1 ring-inset ring-amber-200">
                            この情報は{formatYearMonth(badge.date) || '以前'}時点のもので、内容が変わっている可能性があります。最新の開講状況は学校公式サイトでご確認ください。
                          </p>
                        )}
                        {!data.courses.some((entry) => entry.attendance || entry.note) ? (
                          // 通学頻度・備考がどのコースにも無いときは、空欄だらけの表にせずコース名だけを並べる
                          <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                            {data.courses.map((entry) => (
                              <li key={entry.name} className="flex gap-2 text-sm font-bold text-gray-900">
                                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" aria-hidden />
                                <span className="min-w-0">{entry.name}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <>
                            {/* 1つの構造で、PCは表の形・スマホは縦積みにする（同じ本文をHTMLに二重に出さない） */}
                            <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)] gap-4 border-b border-gray-200 pb-2 text-xs font-medium text-gray-500 sm:grid" aria-hidden>
                              <span>コース</span>
                              <span>通学頻度・学び方</span>
                              <span>備考</span>
                            </div>
                            {/* スマホは行の区切り線だけの詰めた一覧（コースが10件を超える学校でも縦に長くなりすぎないように） */}
                            <ul>
                              {data.courses.map((entry) => (
                                <li
                                  key={entry.name}
                                  className="border-b border-gray-200 py-2.5 last:border-0 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)] sm:gap-4 sm:border-gray-100"
                                >
                                  <p className="text-sm font-bold text-gray-900">{entry.name}</p>
                                  {entry.attendance ? (
                                    <p className="mt-1 text-sm text-gray-700 sm:mt-0">
                                      <span className="sr-only">通学頻度・学び方：</span>
                                      {entry.attendance}
                                    </p>
                                  ) : (
                                    <p className="hidden text-sm text-gray-400 sm:block" aria-hidden>—</p>
                                  )}
                                  {entry.note ? (
                                    <p className="mt-1 text-xs text-gray-500 sm:mt-0 sm:text-sm sm:text-gray-600">
                                      <span className="sr-only">備考：</span>
                                      {entry.note}
                                    </p>
                                  ) : (
                                    <p className="hidden text-sm text-gray-400 sm:block" aria-hidden>—</p>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        {data.public_note && <p className="mt-3 text-sm leading-relaxed text-gray-700">{data.public_note}</p>}
                        <div className="mt-3 flex flex-col gap-2 border-t border-gray-200 pt-3 text-xs text-gray-500 sm:flex-row sm:items-center sm:justify-between">
                          <span>{sourceLine(badge)}</span>
                          <span className="flex flex-wrap gap-x-4 gap-y-1">
                            {officialUrl && (
                              <a href={officialUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">
                                学校公式サイト
                              </a>
                            )}
                            <a href={reportHref} rel="nofollow" className="font-medium text-gray-600 hover:underline">
                              掲載内容の誤りを報告
                            </a>
                          </span>
                        </div>
                      </div>
                    </details>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {collapsible && !filtered && (
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls="campus-course-list"
          onClick={() => {
            if (collapsed) {
              setExpanded(true);
              return;
            }
            setExpanded(false);
            // 閉じたら一覧の先頭へ戻す（長い一覧の途中に取り残されないように）
            requestAnimationFrame(() => document.getElementById('section-campus-courses')?.scrollIntoView({ block: 'start' }));
          }}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-3 text-sm font-bold text-blue-700 hover:bg-blue-50"
        >
          {collapsed ? `すべてのキャンパスを見る（全${view.items.length}件）` : 'キャンパス一覧を閉じる'}
          <Chevron open={!collapsed} />
        </button>
      )}

      {excluded.length > 0 && (
        <div className="mt-5 rounded-xl border border-dashed border-gray-300 px-4 py-3">
          <p className="text-sm font-bold text-gray-700">{course}を開講していない・情報がないキャンパス</p>
          <p className="mt-1 text-sm leading-relaxed text-gray-600">
            {excluded
              .map((item) => {
                const place = `${item.location.prefecture} ${item.location.city}`;
                if (!item.data) return `${place}（コース情報 準備中）`;
                const badge = badges.get(item.key)!;
                return badge.kind === 'stale' ? `${place}（開講なし・${formatYearMonth(badge.date)}時点）` : `${place}（開講なし）`;
              })
              .join('　')}
          </p>
        </div>
      )}

      {view.excludedLocations.length > 0 && (
        <p className="mt-4 text-xs leading-relaxed text-gray-500">
          ※スクーリング会場・試験会場（{view.excludedLocations.map((location) => `${location.prefecture} ${location.city}`).join('、')}
          ）は日常的に通うキャンパスではないため、この一覧には含めていません。
        </p>
      )}
    </section>
  );
}
