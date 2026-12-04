// キャンパス別コースのAI取得（学校公式サイトをたどって、キャンパスごとの開講コースを読み取る）
//
// 方針（lib/courses/extract.ts と同じ考え方）:
// - AIに創作させない。公式ページの本文に書かれているコース名・根拠だけを使う
// - 根拠（本文の原文抜粋）がそのページに実在し、そのキャンパスと結びつくものだけを残す（照合ガード）
// - 根拠を示せなかったキャンパスは結果に含めない（公開ページでは「準備中」のまま）
// - 公式URLと同じホストのページだけを取得する。robots.txt の Disallow は守る
// DBへの保存は呼び出し側（scripts/agent-campus-courses.ts）で行う。

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { extractCoursesFromOfficialSite, fetchPage, fetchWithTimeout, findCourseLinks, type FetchedPage } from '@/lib/courses/extract';
import { htmlToText } from '@/lib/tuition/extract';
import type { CampusLocationType } from '@/lib/types/schools';
import { campusCourseItemSchema, type CampusCourseItem } from './model';

export interface CampusTarget {
  key: string;
  prefecture: string;
  city: string;
  location_type?: CampusLocationType;
}

export type CampusEvidenceBasis = 'campus_page' | 'all_campuses' | 'table';

export interface CampusCourseExtraction {
  campus_key: string;
  courses: CampusCourseItem[];
  basis: CampusEvidenceBasis;
  source_urls: Array<{ url: string }>;
  /** 根拠の原文抜粋（管理画面で確認する用。公開しない） */
  source_excerpt: string;
  /** 警告など（管理画面で確認する用。公開しない） */
  internal_memo: string;
}

export interface SchoolCampusExtractionResult {
  results: CampusCourseExtraction[];
  /** 根拠を示せず結果に含めなかったキャンパス */
  unresolvedKeys: string[];
  courseNames: string[];
  fetchedUrls: string[];
  warnings: string[];
  /** 合計トークン（割り当て＋学校全体のコース名抽出） */
  tokens: number;
  /** キャンパスへの割り当てに使ったAIの入力・出力トークン（費用の比較用） */
  inputTokens: number;
  outputTokens: number;
  provider: AssignmentProvider;
  model: string;
}

/** キャンパスへの割り当てに使うAI */
export type AssignmentProvider = 'claude' | 'openai';
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';

export interface SchoolCampusExtractionOptions {
  schoolName: string;
  officialUrl: string;
  campuses: CampusTarget[];
  /** 学校全体のコース名（school_course_listings の公開済み）。無ければ公式サイトから抽出する */
  knownCourseNames?: string[];
  /** 取得間隔（ミリ秒） */
  delayMs?: number;
  log?: (message: string) => void;
  /** 割り当てに使うAI（既定: claude） */
  provider?: AssignmentProvider;
  /** モデル名（既定: claude は claude-opus-5-5、openai は OPENAI_MODEL） */
  model?: string;
}

const CAMPUS_LINK_KEYWORDS: Array<[string, number]> = [
  ['キャンパス', 3],
  ['校舎', 3],
  ['拠点', 3],
  ['学習センター', 3],
  ['教室', 2],
  ['センター', 1],
  ['アクセス', 2],
  ['所在地', 2],
  ['一覧', 1],
  ['campus', 3],
  ['access', 2],
  ['school', 1],
];
const ALL_CAMPUS_PHRASES = ['全キャンパス', '全校舎', 'すべてのキャンパス', '全てのキャンパス', '全国の', '全拠点', 'どのキャンパス', '各キャンパス'];

const MAX_INDEX_PAGES = 4;
const PAGES_PER_CAMPUS = 2;
const CAMPUSES_PER_CALL = 10;
const SHARED_TEXT_CHARS = 9000;
const CAMPUS_PAGE_CHARS = 3500;
const MAX_PROMPT_CHARS = 60000;

// --- 文字列の正規化・照合 ---

/** 照合用: 全角半角をそろえて空白を除く */
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').replace(/[\s　]+/g, '');
}

/**
 * キャンパスの所在地から、リンク文言や本文で探す手がかり語を作る。
 * 例: 「新宿区」→ 新宿 / 「横浜市中区」→ 横浜 / 「北九州市小倉北区馬借」→ 北九州, 小倉北
 */
export function campusStems(city: string): string[] {
  const value = city.normalize('NFKC').replace(/[✅\s]/g, '');
  const stems = new Set<string>();
  const head = /^(.+?)(市|区|町|村|郡)/.exec(value);
  if (head && head[1].length >= 2) stems.add(head[1]);
  const ward = /市(.+?)区/.exec(value);
  if (ward && ward[1].length >= 2) stems.add(ward[1]);
  if (stems.size === 0 && value.length >= 2) stems.add(value);
  return [...stems];
}

export function prefectureStem(prefecture: string): string {
  return prefecture === '北海道' ? '北海道' : prefecture.replace(/(都|府|県)$/, '');
}

// --- robots.txt ---

async function loadDisallowRules(origin: string): Promise<string[]> {
  try {
    const response = await fetchWithTimeout(`${origin}/robots.txt`);
    if (!response.ok) return [];
    const lines = (await response.text()).split(/\r?\n/);
    const rules: string[] = [];
    let applies = false;
    for (const raw of lines) {
      const line = raw.replace(/#.*/, '').trim();
      const [field, ...rest] = line.split(':');
      const value = rest.join(':').trim();
      if (/^user-agent$/i.test(field)) applies = value === '*';
      else if (applies && /^disallow$/i.test(field) && value) rules.push(value);
    }
    return rules;
  } catch {
    return [];
  }
}

function isAllowed(url: string, rules: string[]): boolean {
  try {
    const path = new URL(url).pathname;
    return !rules.some((rule) => path.startsWith(rule.replace(/\*.*$/, '')));
  } catch {
    return false;
  }
}

// --- リンク抽出 ---

interface Anchor {
  url: string;
  label: string;
}

function extractAnchors(html: string, baseUrl: string): Anchor[] {
  const anchors: Anchor[] = [];
  const seen = new Set<string>();
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return anchors;
  }
  const regex = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const href = match[1].trim();
    if (!href || /^(mailto|tel|javascript):/i.test(href)) continue;
    let resolved: URL;
    try {
      resolved = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(resolved.protocol) || resolved.hostname !== base.hostname) continue;
    resolved.hash = '';
    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    const label = htmlToText(match[2]).replace(/\s+/g, ' ').trim();
    let path = resolved.pathname;
    try {
      path = decodeURIComponent(resolved.pathname);
    } catch {
      // デコードできないパスはそのまま使う
    }
    anchors.push({ url: resolved.href, label: `${label} ${path}`.toLowerCase() });
  }
  return anchors;
}

function scoreCampusIndexLink(anchor: Anchor): number {
  let score = 0;
  for (const [keyword, weight] of CAMPUS_LINK_KEYWORDS) if (anchor.label.includes(keyword)) score += weight;
  return score;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const COURSE_TEXT_KEYWORDS = ['コース', 'スタイル', '学科', '専攻', 'クラス', '通学', '登校'];

/**
 * ページ本文から、コースについて書かれていそうな部分（キーワードの前後）を切り出して、上限文字数に収める。
 * 先頭から切ると、メニューなどで上限に達して肝心のコース欄が入らないため。
 */
export function focusCourseText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const windows: Array<[number, number]> = [];
  for (const keyword of COURSE_TEXT_KEYWORDS) {
    let index = text.indexOf(keyword);
    while (index !== -1) {
      windows.push([Math.max(0, index - 200), Math.min(text.length, index + 500)]);
      index = text.indexOf(keyword, index + keyword.length);
    }
  }
  if (windows.length === 0) return text.slice(0, maxChars);
  windows.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window[0] <= last[1]) last[1] = Math.max(last[1], window[1]);
    else merged.push([...window]);
  }
  let result = '';
  for (const [start, end] of merged) {
    const piece = text.slice(start, end);
    if (result.length + piece.length + 3 > maxChars) {
      result += ` … ${piece.slice(0, Math.max(0, maxChars - result.length - 3))}`;
      break;
    }
    result += result ? ` … ${piece}` : piece;
  }
  return result;
}

// --- AI割り当て ---

interface AssignmentResponse {
  campuses?: Array<{
    campus_key?: unknown;
    basis?: unknown;
    courses?: unknown;
    evidence?: Array<{ url?: unknown; excerpt?: unknown }>;
  }>;
}

function buildAssignmentPrompt(
  schoolName: string,
  campuses: CampusTarget[],
  courseNames: string[],
  pages: FetchedPage[]
): string {
  const campusList = campuses
    .map((campus) => `- campus_key=${campus.key}｜${campus.prefecture} ${campus.city}`)
    .join('\n');
  const pagesText = pages.map((page, index) => `【ページ${index + 1}】URL: ${page.url}\n${page.text}`).join('\n\n---\n\n');
  return `あなたは通信制高校の公式サイトから、キャンパスごとに開講しているコースを正確に転記する担当者です。
以下は「${schoolName}」の公式サイトのページ本文です。下のキャンパス一覧の各キャンパスについて、本文に根拠がある場合だけ、開講しているコースを答えてください。

【キャンパス一覧】
${campusList}

【学校全体のコース名（参考。同じコースを指すと本文から明らかな場合だけ、この表記にそろえる）】
${courseNames.length > 0 ? courseNames.map((name) => `- ${name}`).join('\n') : '（不明。本文の表記どおりに書く）'}

★絶対ルール★
1. 本文に書かれていることだけを使う。推測・補完・一般論で埋めない。根拠が無いキャンパスは出力に含めない
2. basis は次のどれか:
   - campus_page: そのキャンパス専用のページ（またはそのキャンパスの欄）に、開講コースが書かれている
   - table: キャンパスとコースの対応表・一覧に書かれている
   - all_campuses: 「全キャンパス共通」「すべてのキャンパスで受講できる」など、全キャンパスで同じと本文に明記されている
3. evidence.excerpt は、本文の連続した一部を一字一句そのまま引用する（要約・言い換え・離れた箇所のつなぎ合わせは禁止、120字以内）。
   キャンパス名（地名）とコースの記載が離れている場合は、evidence を分けて「キャンパス名が書かれた箇所」と「コースが書かれた箇所」をそれぞれ引用する
4. attendance（通学頻度・学び方）と note（備考）は、本文にそのコースと結びついて明記されている場合だけ入れる。無ければ空文字
5. 学校行事・部活動・進学実績・キャンペーンはコースではない
6. コース名は根拠のページの表記をそのまま書く。「週5・週3コース」のように1つの名前で複数の通学パターンが書かれている場合は、分けずにそのまま1件にする（分けると一部が欠ける）
7. そのキャンパスのページに載っているコースは、すべて漏らさず書く（一部だけを書かない）

【ページ本文】
${pagesText}

出力はJSONのみ:
{
  "campuses": [
    {
      "campus_key": "キャンパス一覧の campus_key",
      "basis": "campus_page" | "table" | "all_campuses",
      "courses": [{ "name": "コース名", "attendance": "通学頻度（無ければ空文字）", "note": "備考（無ければ空文字）" }],
      "evidence": [{ "url": "根拠のページURL", "excerpt": "本文の原文引用" }]
    }
  ]
}`;
}

/**
 * 地名のリンクが、別キャンパスのページに当たることがある（例: 横浜市神奈川区と横浜市中区、
 * 「千葉市美浜区」の手がかり「千葉」が柏キャンパスのページの「千葉県」に当たる）。
 * - 本文にそのキャンパスの「都道府県＋市区町村」がそのまま入っているページがあれば、それだけを残す
 * - 無ければ、同じ学校の別キャンパスの「都道府県＋市区町村」が入っているページ（＝別キャンパスのページ）を外す
 *   （住所の書き方が違うだけで自分のページという場合もあるので、どのキャンパスの住所も無いページは残す）
 */
export function refineCampusPages(
  campuses: CampusTarget[],
  campusPages: Map<string, string[]>,
  textOf: (url: string) => string
): void {
  const fullAddress = (campus: CampusTarget) => normalizeForMatch(`${campus.prefecture}${campus.city}`.replace(/✅/g, ''));
  for (const campus of campuses) {
    const urls = [...new Set(campusPages.get(campus.key) ?? [])];
    if (urls.length === 0) continue;
    const own = fullAddress(campus);
    const exact = urls.filter((url) => normalizeForMatch(textOf(url)).includes(own));
    if (exact.length > 0) {
      campusPages.set(campus.key, exact);
      continue;
    }
    const others = campuses.filter((other) => other.key !== campus.key).map(fullAddress).filter((address) => !own.includes(address));
    campusPages.set(
      campus.key,
      urls.filter((url) => {
        const text = normalizeForMatch(textOf(url));
        return !others.some((address) => text.includes(address));
      })
    );
  }
}

export interface CollectedCampusSite {
  ok: boolean;
  /** 取得したページ（URL → 本文） */
  pages: Map<string, FetchedPage>;
  /** キャンパスキー → そのキャンパス用に取得したページのURL */
  campusPages: Map<string, string[]>;
  /** 学校全体のコース紹介ページのURL */
  coursePageUrls: string[];
  /** 都道府県 → その学校のキャンパス数 */
  prefectureCounts: Map<string, number>;
  warnings: string[];
  /** 同じ取得ルール（同じホスト・robots.txt・ページ上限）で追加のページを取る */
  fetchOnce: (url: string) => Promise<FetchedPage | null>;
}

/**
 * 公式サイトから、トップ・キャンパス一覧・キャンパスごとのページ・コース紹介ページを集める（AIは使わない）。
 */
export async function collectCampusSitePages(options: {
  officialUrl: string;
  campuses: CampusTarget[];
  delayMs?: number;
}): Promise<CollectedCampusSite> {
  const { officialUrl, campuses } = options;
  const delayMs = options.delayMs ?? 500;
  const warnings: string[] = [];

  // 1. トップページ
  const topResponse = await fetchWithTimeout(officialUrl).catch(() => null);
  if (!topResponse?.ok) {
    warnings.push(`公式サイトを取得できませんでした: ${officialUrl}`);
    return { ok: false, pages: new Map(), campusPages: new Map(), coursePageUrls: [], prefectureCounts: new Map(), warnings, fetchOnce: async () => null };
  }
  const topUrl = topResponse.url || officialUrl;
  const topHtml = await topResponse.text();
  const origin = new URL(topUrl).origin;
  const disallow = await loadDisallowRules(origin);
  const pageBudget = Math.min(10 + campuses.length, 150);
  const pages = new Map<string, FetchedPage>();
  const htmlByUrl = new Map<string, string>([[topUrl, topHtml]]);
  const topText = htmlToText(topHtml);
  if (topText) pages.set(topUrl, { url: topUrl, text: topText.slice(0, 12000), isPdf: false });

  const fetchOnce = async (url: string, keepHtml = false): Promise<FetchedPage | null> => {
    if (pages.has(url)) return pages.get(url)!;
    if (pages.size >= pageBudget || !isAllowed(url, disallow)) return null;
    await sleep(delayMs);
    if (keepHtml) {
      const response = await fetchWithTimeout(url).catch(() => null);
      if (!response?.ok || !(response.headers.get('content-type') ?? '').includes('html')) {
        const fallback = await fetchPage(url);
        if (fallback) pages.set(url, fallback);
        return fallback;
      }
      const html = await response.text();
      htmlByUrl.set(url, html);
      const text = htmlToText(html);
      if (!text) return null;
      const page = { url, text: text.slice(0, 12000), isPdf: false };
      pages.set(url, page);
      return page;
    }
    const page = await fetchPage(url);
    if (page) pages.set(url, page);
    return page;
  };

  // 2. キャンパス一覧ページ（キャンパス・校舎・アクセスなどのリンク）
  const topAnchors = extractAnchors(topHtml, topUrl);
  const indexLinks = topAnchors
    .map((anchor) => ({ anchor, score: scoreCampusIndexLink(anchor) }))
    .filter((item) => item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_INDEX_PAGES)
    .map((item) => item.anchor.url);
  const indexPages: FetchedPage[] = [];
  for (const url of indexLinks) {
    const page = await fetchOnce(url, true);
    if (page) indexPages.push(page);
  }

  // 3. キャンパスごとのページ（リンク文言・URLに地名を含むもの）
  const allAnchors = [topAnchors, ...indexPages.map((page) => extractAnchors(htmlByUrl.get(page.url) ?? '', page.url))].flat();
  const prefectureCounts = new Map<string, number>();
  for (const campus of campuses) prefectureCounts.set(campus.prefecture, (prefectureCounts.get(campus.prefecture) ?? 0) + 1);
  const campusPages = new Map<string, string[]>();
  for (const campus of campuses) {
    const stems = campusStems(campus.city).map((stem) => stem.toLowerCase());
    // 同じ都道府県にキャンパスが1つだけなら、「大阪校」のような都道府県名のリンクも手がかりにする
    if (prefectureCounts.get(campus.prefecture) === 1) stems.push(prefectureStem(campus.prefecture).toLowerCase());
    const matched = [
      ...new Set(
        allAnchors
          .filter((anchor) => stems.some((stem) => anchor.label.includes(stem)))
          .map((anchor) => ({ url: anchor.url, score: scoreCampusIndexLink(anchor) }))
          .sort((a, b) => b.score - a.score)
          .map((item) => item.url)
      ),
    ].slice(0, PAGES_PER_CAMPUS);
    const fetched: string[] = [];
    for (const url of matched) {
      const page = await fetchOnce(url);
      if (page && !fetched.includes(page.url)) fetched.push(page.url);
    }
    campusPages.set(campus.key, fetched);
  }
  refineCampusPages(campuses, campusPages, (url) => pages.get(url)?.text ?? '');

  // 4. 学校全体のコース紹介ページ（キャンパスのページにコースが書かれていない学校の手がかり）
  const coursePageUrls: string[] = [];
  for (const url of findCourseLinks(topHtml, topUrl).slice(0, 3)) {
    const page = await fetchOnce(url);
    if (page) coursePageUrls.push(page.url);
  }

  return { ok: true, pages, campusPages, coursePageUrls, prefectureCounts, warnings, fetchOnce: (url: string) => fetchOnce(url) };
}

/**
 * 1校分のキャンパス別コースを公式サイトから取得する。例外は投げず、取得できなかった理由は warnings に入れる。
 */
export async function extractCampusCoursesFromOfficialSite(
  options: SchoolCampusExtractionOptions
): Promise<SchoolCampusExtractionResult> {
  const { schoolName, officialUrl, campuses } = options;
  const delayMs = options.delayMs ?? 500;
  const log = options.log ?? (() => undefined);
  const provider: AssignmentProvider = options.provider ?? 'claude';
  const model = options.model ?? (provider === 'claude' ? DEFAULT_CLAUDE_MODEL : process.env.OPENAI_MODEL || 'gpt-4.1');
  const warnings: string[] = [];
  const empty: SchoolCampusExtractionResult = {
    results: [],
    unresolvedKeys: campuses.map((campus) => campus.key),
    courseNames: [],
    fetchedUrls: [],
    warnings,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    provider,
    model,
  };

  // 1〜3. ページ集め（トップ・キャンパス一覧・キャンパスごとのページ）
  const collected = await collectCampusSitePages({ officialUrl, campuses, delayMs });
  warnings.push(...collected.warnings);
  if (!collected.ok) return empty;
  const { pages, campusPages, prefectureCounts, fetchOnce } = collected;

  // 4. 学校全体のコース名（表記の基準）
  let courseNames = (options.knownCourseNames ?? []).filter(Boolean);
  let tokens = 0;
  if (courseNames.length === 0) {
    try {
      const listing = await extractCoursesFromOfficialSite({ schoolName, officialUrl });
      courseNames = listing.input.courses.map((course) => course.name);
      tokens += listing.tokensUsed.total;
      for (const url of listing.fetchedUrls) if (!pages.has(url)) await fetchOnce(url);
    } catch (error) {
      warnings.push(`学校全体のコース名を取得できませんでした: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  log(`  取得ページ ${pages.size}件（キャンパス別 ${[...campusPages.values()].filter((urls) => urls.length > 0).length}/${campuses.length}）・コース名 ${courseNames.length}件`);

  const keyName = provider === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
  if (!process.env[keyName]) {
    warnings.push(`${keyName} が未設定です`);
    return { ...empty, fetchedUrls: [...pages.keys()], courseNames, tokens };
  }
  let inputTokens = 0;
  let outputTokens = 0;

  // 5. キャンパスを15件ずつ、共通ページ（トップ・一覧・コース）＋そのキャンパスのページと一緒にAIへ渡す
  const campusPageUrls = new Set([...campusPages.values()].flat());
  const sharedPages = [...pages.values()].filter((page) => !campusPageUrls.has(page.url));
  const trimmedShared: FetchedPage[] = [];
  let sharedChars = 0;
  for (const page of sharedPages) {
    if (sharedChars >= SHARED_TEXT_CHARS * 2) break;
    const text = focusCourseText(page.text, SHARED_TEXT_CHARS);
    trimmedShared.push({ ...page, text });
    sharedChars += text.length;
  }

  const normalizedPage = new Map([...pages.values()].map((page) => [page.url, normalizeForMatch(page.text)]));
  const normalizedAll = normalizeForMatch([...pages.values()].map((page) => page.text).join('\n'));
  const results: CampusCourseExtraction[] = [];

  for (let start = 0; start < campuses.length; start += CAMPUSES_PER_CALL) {
    const chunk = campuses.slice(start, start + CAMPUSES_PER_CALL);
    const chunkPages = [...trimmedShared];
    let chars = chunkPages.reduce((sum, page) => sum + page.text.length, 0);
    for (const campus of chunk) {
      for (const url of campusPages.get(campus.key) ?? []) {
        const page = pages.get(url);
        if (!page || chunkPages.some((item) => item.url === url) || chars >= MAX_PROMPT_CHARS) continue;
        const text = focusCourseText(page.text, CAMPUS_PAGE_CHARS);
        chunkPages.push({ ...page, text });
        chars += text.length;
      }
    }

    const answer = await askAssignment(provider, model, buildAssignmentPrompt(schoolName, chunk, courseNames, chunkPages));
    inputTokens += answer.inputTokens;
    outputTokens += answer.outputTokens;
    if (answer.error || !answer.parsed) {
      warnings.push(`AIの割り当てに失敗しました（キャンパス${start + 1}〜${start + chunk.length}）: ${answer.error ?? '回答が空です'}`);
      continue;
    }
    const parsed = answer.parsed;

    for (const item of parsed.campuses ?? []) {
      const campus = chunk.find((candidate) => candidate.key === item.campus_key);
      if (!campus) continue;
      const verdict = verifyCampusAssignment(item, campus, {
        campusPageUrls: campusPages.get(campus.key) ?? [],
        normalizedPage,
        normalizedAll,
        uniqueInPrefecture: prefectureCounts.get(campus.prefecture) === 1,
      });
      if (verdict.rejected) {
        warnings.push(`${campus.prefecture}${campus.city}: ${verdict.rejected}`);
        continue;
      }
      results.push({ ...verdict.result!, internal_memo: [`AI取得（${model}）`, ...verdict.notes].join('\n') });
    }
  }

  const resolved = new Set(results.map((result) => result.campus_key));
  return {
    results,
    unresolvedKeys: campuses.filter((campus) => !resolved.has(campus.key)).map((campus) => campus.key),
    courseNames,
    fetchedUrls: [...pages.keys()],
    warnings,
    tokens: tokens + inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    provider,
    model,
  };
}

// --- AIへの問い合わせ ---

const ASSIGNMENT_SYSTEM = '公式資料の転記担当者として、本文に根拠があることだけをJSONで答えます。推測で埋めません。';

/** Claude の構造化出力に渡すJSONスキーマ（attendance・note は該当なしなら空文字） */
const ASSIGNMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['campuses'],
  properties: {
    campuses: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['campus_key', 'basis', 'courses', 'evidence'],
        properties: {
          campus_key: { type: 'string' },
          basis: { type: 'string', enum: ['campus_page', 'table', 'all_campuses'] },
          courses: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'attendance', 'note'],
              properties: { name: { type: 'string' }, attendance: { type: 'string' }, note: { type: 'string' } },
            },
          },
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['url', 'excerpt'],
              properties: { url: { type: 'string' }, excerpt: { type: 'string' } },
            },
          },
        },
      },
    },
  },
};

let anthropicClient: Anthropic | null = null;
let openaiClient: OpenAI | null = null;

interface AssignmentAnswer {
  parsed: AssignmentResponse | null;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

async function askAssignment(provider: AssignmentProvider, model: string, prompt: string): Promise<AssignmentAnswer> {
  if (provider === 'claude') {
    anthropicClient ??= new Anthropic();
    try {
      // 入力が長く出力もそれなりにあるので、ストリーミングで受けて最後のメッセージだけ使う。
      // 安全上の理由で回答を断られた場合は、同じ呼び出しの中で別モデルに回す（server-side fallback）。
      // fallbacks は導入済みSDK（0.90）の型に無いので、パラメータを広げて渡す。
      const params = {
        model,
        max_tokens: 32000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' as const, format: { type: 'json_schema' as const, schema: ASSIGNMENT_SCHEMA } },
        system: ASSIGNMENT_SYSTEM,
        messages: [{ role: 'user' as const, content: prompt }],
      };
      const message = await anthropicClient.beta.messages
        .stream(params as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming)
        .finalMessage();
      const usage = { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens };
      if (message.stop_reason === 'refusal') return { parsed: null, ...usage, error: 'AIが回答を断りました（refusal）' };
      if (message.stop_reason === 'max_tokens') return { parsed: null, ...usage, error: '回答が長すぎて途中で切れました（max_tokens）' };
      const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      return { parsed: JSON.parse(text) as AssignmentResponse, ...usage };
    } catch (error) {
      return { parsed: null, inputTokens: 0, outputTokens: 0, error: error instanceof Error ? error.message : String(error) };
    }
  }

  openaiClient ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  try {
    const completion = await openaiClient.chat.completions.create({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      max_tokens: 12000,
      messages: [
        { role: 'system', content: ASSIGNMENT_SYSTEM },
        { role: 'user', content: prompt },
      ],
    });
    return {
      parsed: JSON.parse(completion.choices[0]?.message?.content ?? '{}') as AssignmentResponse,
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
    };
  } catch (error) {
    return { parsed: null, inputTokens: 0, outputTokens: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

// --- 照合ガード ---

interface VerifyContext {
  /** このキャンパス用に取得したページ（リンク文言・URLに地名を含んでいたもの） */
  campusPageUrls: string[];
  normalizedPage: Map<string, string>;
  normalizedAll: string;
  /** 同じ都道府県にこの学校のキャンパスが1つだけか（都道府県名も手がかりにしてよい） */
  uniqueInPrefecture: boolean;
}

/**
 * AIの答えを本文と照合する。通らなければ rejected に理由を入れる。
 * - 根拠の抜粋が、そのページ（URL不一致なら取得したどこか）の本文に実在する
 * - キャンパスとの結びつき: 抜粋に地名が入っている / 根拠がそのキャンパス用のページ / 「全キャンパス共通」の明記
 * - コース名が根拠のページ（全キャンパス共通なら取得したどこか）の本文に実在する
 */
export function verifyCampusAssignment(
  item: NonNullable<AssignmentResponse['campuses']>[number],
  campus: CampusTarget,
  context: VerifyContext
): { rejected?: string; result?: Omit<CampusCourseExtraction, 'internal_memo'>; notes: string[] } {
  const notes: string[] = [];
  const basis: CampusEvidenceBasis =
    item.basis === 'campus_page' || item.basis === 'table' || item.basis === 'all_campuses' ? item.basis : 'campus_page';
  const stems = campusStems(campus.city).map(normalizeForMatch);
  if (context.uniqueInPrefecture) stems.push(normalizeForMatch(prefectureStem(campus.prefecture)));

  const evidence = (item.evidence ?? [])
    .map((entry) => ({ url: typeof entry?.url === 'string' ? entry.url : '', excerpt: typeof entry?.excerpt === 'string' ? entry.excerpt.trim() : '' }))
    .filter((entry) => entry.excerpt)
    .map((entry) => {
      const excerpt = normalizeForMatch(entry.excerpt);
      const pageText = context.normalizedPage.get(entry.url);
      const onPage = pageText ? pageText.includes(excerpt) : false;
      const anywhere = onPage || context.normalizedAll.includes(excerpt);
      // URLが取得したページと一致しない場合は、本文に実在するページを探し直す
      const url = onPage
        ? entry.url
        : anywhere
          ? [...context.normalizedPage.entries()].find(([, text]) => text.includes(excerpt))?.[0] ?? entry.url
          : entry.url;
      return { url, excerpt: entry.excerpt, normalized: excerpt, real: anywhere };
    });
  const real = evidence.filter((entry) => entry.real);
  if (real.length === 0) {
    return { rejected: `根拠の抜粋が本文に見つからない（${evidence.map((entry) => `「${entry.excerpt.slice(0, 60)}」${entry.url}`).join(' / ') || '抜粋なし'}）`, notes };
  }
  if (real.length < evidence.length) notes.push('本文に見つからない抜粋を除外しました');

  const linked = real.filter((entry) => {
    if (basis === 'all_campuses') return ALL_CAMPUS_PHRASES.some((phrase) => entry.normalized.includes(normalizeForMatch(phrase)));
    if (stems.some((stem) => entry.normalized.includes(stem))) return true;
    // そのキャンパス用に取得したページで、ページ本文に地名がある
    return context.campusPageUrls.includes(entry.url) && stems.some((stem) => (context.normalizedPage.get(entry.url) ?? '').includes(stem));
  });
  if (linked.length === 0) {
    return { rejected: basis === 'all_campuses' ? '「全キャンパス共通」と読める根拠がない' : 'キャンパス（地名）と結びつく根拠がない', notes };
  }

  // コース名を探す範囲:
  // - 全キャンパス共通: 根拠のページ全体
  // - そのキャンパス専用のページ: そのページ全体
  // - 複数キャンパスが載った一覧・表: 引用した抜粋の中だけ（隣のキャンパスのコースを取り込まないため）
  const evidenceText = linked
    .map((entry) =>
      basis === 'all_campuses' || context.campusPageUrls.includes(entry.url)
        ? context.normalizedPage.get(entry.url) ?? entry.normalized
        : entry.normalized
    )
    .join('\n');
  const rawCourses = Array.isArray(item.courses) ? item.courses : [];
  const courses: CampusCourseItem[] = [];
  for (const raw of rawCourses) {
    const parsed = campusCourseItemSchema.safeParse(raw);
    if (!parsed.success) continue;
    const course = parsed.data;
    if (!evidenceText.includes(normalizeForMatch(course.name))) {
      notes.push(`コース名「${course.name}」が根拠のページに見つからないため除外`);
      continue;
    }
    if (courses.some((existing) => existing.name === course.name)) continue;
    // 通学頻度・備考も本文に無ければ落とす（コース自体は残す）
    const attendance = course.attendance && evidenceText.includes(normalizeForMatch(course.attendance)) ? course.attendance : null;
    const note = course.note && evidenceText.includes(normalizeForMatch(course.note)) ? course.note : null;
    if (course.attendance && !attendance) notes.push(`「${course.name}」の通学頻度「${course.attendance}」は本文に無いため空にしました`);
    if (course.note && !note) notes.push(`「${course.name}」の備考「${course.note}」は本文に無いため空にしました`);
    courses.push({ name: course.name, attendance, note });
    if (courses.length >= 30) break;
  }
  if (courses.length === 0) return { rejected: '本文で確認できるコースが無い', notes };

  return {
    notes: [`根拠: ${basis}`, ...notes],
    result: {
      campus_key: campus.key,
      courses,
      basis,
      source_urls: [...new Set(linked.map((entry) => entry.url))].slice(0, 5).map((url) => ({ url })),
      source_excerpt: linked.map((entry) => `[${entry.url}]\n${entry.excerpt}`).join('\n\n').slice(0, 4000),
    },
  };
}
