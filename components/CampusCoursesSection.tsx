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
  CAMPUS_COURSES_OPEN_EVENT,
  type CampusCourseView,
  type CampusCourseViewItem,
} from '@/lib/campus-courses/view';

/*
 * 学校詳細ページ「キャンパス別の開講コース」。
 *
 * クロール対策（静的HTMLで読ませる）:
 * - 全キャンパスの中身を、閉じているものも含めて最初のHTMLに出す。開閉はネイティブの <details> で、
 *   開いたときだけ描画する条件分岐・マウント後だけの描画・クライアントでのデータ取得はしない。
 * - HTMLは「先頭だけ開いた」状態で出し、PCでキャンパスが3つ以下のときだけ表示後に残りを開く。
 * - 絞り込みは hidden で隠すだけで要素は消さない。URLにクエリを付けない（静的生成を壊さないため）。
 */

const DESKTOP_QUERY = '(min-width: 1024px)';
const OPEN_ALL_ON_DESKTOP_MAX = 3;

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

export default function CampusCoursesSection({ view, schoolName, officialUrl }: Props) {
  const firstKey = view.keysWithData[0] ?? null;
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
    setOpen(key, true);
    requestAnimationFrame(() => document.getElementById(`campus-${key}`)?.scrollIntoView({ block: 'start' }));
  }, [view.items, setOpen]);

  useEffect(() => {
    // 所在地チップ・#campus-<key> のリンクから来たら、絞り込みを解除してそのキャンパスを開く
    const fromHash = () => {
      const match = /^#campus-([a-z0-9-]+)$/.exec(window.location.hash);
      if (match) openCampus(match[1]);
    };
    const fromChip = (event: Event) => openCampus(String((event as CustomEvent<string>).detail ?? ''));
    const initial = requestAnimationFrame(fromHash);
    window.addEventListener('hashchange', fromHash);
    window.addEventListener(CAMPUS_COURSES_OPEN_EVENT, fromChip);
    return () => {
      cancelAnimationFrame(initial);
      window.removeEventListener('hashchange', fromHash);
      window.removeEventListener(CAMPUS_COURSES_OPEN_EVENT, fromChip);
    };
  }, [openCampus]);

  const matches = (item: CampusCourseViewItem) =>
    (!area || item.location.prefecture === area) &&
    (!course || Boolean(item.data?.courses.some((entry) => entry.name === course)));
  const shownCount = view.items.filter(matches).length;
  const excluded = course
    ? view.items.filter((item) => (!area || item.location.prefecture === area) && !matches(item))
    : [];
  const filtered = Boolean(area || course);
  const showAreaFilter = view.prefectures.length >= 2;
  const showCourseFilter = view.courseNames.length >= 2;
  const reportHref = `${appPath('/contact')}?${new URLSearchParams({ subject: '掲載内容の誤り（キャンパス別コース）', school: schoolName }).toString()}`;

  const chip = (active: boolean) =>
    `shrink-0 rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition-colors ${
      active ? 'bg-blue-600 text-white ring-blue-600' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50'
    }`;

  return (
    <section id="section-campus-courses" className="bg-white rounded-2xl shadow-md p-6 md:p-8 border border-gray-200 scroll-mt-24">
      <h2 className="text-xl font-bold text-gray-900 mb-2">キャンパス別の開講コース</h2>
      <p className="text-sm text-gray-600 leading-relaxed mb-5">
        {schoolName}は、キャンパスによって開講しているコースが異なります。通いたいキャンパスで希望のコースを選べるか確認しましょう。
      </p>

      {(showAreaFilter || showCourseFilter) && (
        <div className="mb-5 space-y-3 rounded-xl bg-gray-50 p-4">
          {showAreaFilter && (
            <div className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-xs font-bold text-gray-500">エリア</span>
              <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
            </div>
          )}
          {showCourseFilter && (
            <div className="flex items-center gap-3">
              <label htmlFor="campus-course-filter" className="w-16 shrink-0 text-xs font-bold text-gray-500">
                希望のコース
              </label>
              <select
                id="campus-course-filter"
                value={course ?? ''}
                onChange={(event) => setCourse(event.target.value || null)}
                className="min-h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm sm:hidden"
              >
                <option value="">すべてのコース</option>
                {view.courseNames.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
              <div className="hidden flex-wrap gap-2 sm:flex">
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

      <div className="space-y-6">
        {view.groups.map((group) => {
          const groupHidden = group.items.every((item) => !matches(item));
          return (
            <div key={group.prefecture} hidden={groupHidden}>
              <h3 className="mb-2 text-base font-bold text-gray-900">{group.prefecture}</h3>
              <div className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200">
                {group.items.map((item) => {
                  const stations = formatCampusNearestStations(getCampusNearestStations(item.location));
                  const label = typeLabel(item);
                  const heading = (
                    <span className="flex min-w-0 flex-col gap-1 sm:w-56 sm:shrink-0">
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
                      <div key={item.key} id={`campus-${item.key}`} hidden={!matches(item)} className="scroll-mt-28 px-4 py-4 sm:flex sm:items-center sm:gap-5">
                        {heading}
                        <p className="mt-2 text-sm text-gray-600 sm:mt-0">
                          コース情報は準備中です。
                          {officialUrl && (
                            <>
                              最新の開講コースは
                              <a href={officialUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">
                                学校公式サイト
                              </a>
                              でご確認ください。
                            </>
                          )}
                        </p>
                      </div>
                    );
                  }

                  const data = item.data;
                  const badge = badges.get(item.key)!;
                  return (
                    <details
                      key={item.key}
                      id={`campus-${item.key}`}
                      hidden={!matches(item)}
                      open={isOpen(item.key)}
                      onToggle={(event) => {
                        // 表示に合わせて開閉を記録する（利用者の操作・ページ内検索で開いた場合も含む）
                        const opened = event.currentTarget.open;
                        if (opened !== isOpen(item.key)) setOpen(item.key, opened);
                      }}
                      className="group scroll-mt-28"
                    >
                      <summary className="flex cursor-pointer list-none flex-col gap-3 px-4 py-4 hover:bg-gray-50 sm:flex-row sm:items-center sm:gap-5 [&::-webkit-details-marker]:hidden">
                        {heading}
                        <span className="flex flex-1 flex-wrap gap-1.5">
                          {data.courses.map((entry) => (
                            <span
                              key={entry.name}
                              className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                                course === entry.name ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'
                              }`}
                            >
                              {entry.name}
                            </span>
                          ))}
                        </span>
                        <span className="flex items-center justify-between gap-3 sm:justify-end">
                          <Badge badge={badge} />
                          <svg className="h-5 w-5 shrink-0 text-gray-400 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </span>
                      </summary>

                      <div className="border-t border-gray-100 bg-gray-50/60 px-4 py-4">
                        {badge.kind === 'stale' && (
                          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 ring-1 ring-inset ring-amber-200">
                            この情報は{formatYearMonth(badge.date) || '以前'}時点のもので、内容が変わっている可能性があります。最新の開講状況は学校公式サイトでご確認ください。
                          </p>
                        )}
                        {/* 1つの構造で、PCは表の形・スマホは縦積みにする（同じ本文をHTMLに二重に出さない） */}
                        <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)] gap-4 border-b border-gray-200 pb-2 text-xs font-medium text-gray-500 sm:grid" aria-hidden>
                          <span>コース</span>
                          <span>通学頻度・学び方</span>
                          <span>備考</span>
                        </div>
                        <ul className="space-y-2 sm:space-y-0">
                          {data.courses.map((entry) => (
                            <li
                              key={entry.name}
                              className="rounded-lg bg-white p-3 ring-1 ring-inset ring-gray-200 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)] sm:gap-4 sm:rounded-none sm:border-b sm:border-gray-100 sm:bg-transparent sm:px-0 sm:py-2.5 sm:ring-0 sm:last:border-0"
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
                        {data.public_note && <p className="mt-3 text-sm leading-relaxed text-gray-700">{data.public_note}</p>}
                        <div className="mt-3 flex flex-col gap-2 border-t border-gray-200 pt-3 text-xs text-gray-500 sm:flex-row sm:items-center sm:justify-between">
                          <span>{sourceLine(badge)}</span>
                          <span className="flex gap-4">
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
