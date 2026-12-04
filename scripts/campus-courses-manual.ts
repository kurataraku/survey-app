/**
 * キャンパス別コースを、人（または会話中のClaude）が公式サイトを読んで決めるための補助CLI。
 * AIのAPIは使わない。ページ集めと、根拠の照合・保存だけを機械的に行う。
 *
 *   collect  公式サイトのページを集めて保存する（.seo/campus-courses-manual/<学校ID>/）
 *   show     1キャンパス分のページのうち、コースについて書かれていそうな部分を表示する
 *   sections 全キャンパスのページから、指定した見出しの間を切り出し、同じ内容ごとにまとめて表示する
 *   check    decisions.json（読んで決めた結果）を本文と照合する（保存しない）
 *   apply    照合を通ったものを公開する（publish_school_campus_courses_by_ai。人が入れた行は上書きしない）
 *
 * decisions.json の形（学校ごと）:
 *   [{ "campus_keys": ["tokyo-xxxxxx", ...], "basis": "campus_page" | "table" | "all_campuses",
 *      "courses": [{ "name": "...", "attendance": "...", "note": "..." }],
 *      "excerpts": ["本文の連続した一部をそのまま", ...] }]
 *   抜粋は、各キャンパス用のページ（無ければ取得した全ページ）から実在する箇所を探して根拠URLにする。
 *
 * 使い方:
 *   npx tsx scripts/campus-courses-manual.ts collect --school-id=<id,id,...>
 *   npx tsx scripts/campus-courses-manual.ts show --school-id=<id> --campus=<番号 or key>
 *   npx tsx scripts/campus-courses-manual.ts sections --school-id=<id> --start="キャンパスへの通学頻度" --end="あなたにぴったり"
 *   npx tsx scripts/campus-courses-manual.ts check --school-id=<id>
 *   npx tsx scripts/campus-courses-manual.ts apply --school-id=<id>
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  collectCampusSitePages,
  focusCourseText,
  normalizeForMatch,
  prefectureStem,
  refineCampusPages,
  verifyCampusAssignment,
  type CampusTarget,
} from '@/lib/campus-courses/extract';
import { isCampusCourseTarget, normalizeCampusLocations } from '@/lib/schools/campusLocations';

dotenv.config({ path: path.join(process.cwd(), '.env.local'), quiet: true });

const ROOT = path.join(process.cwd(), '.seo', 'campus-courses-manual');

interface Meta {
  school_id: string;
  name: string;
  slug: string | null;
  official_url: string;
  campuses: CampusTarget[];
  campus_pages: Record<string, string[]>;
  course_page_urls: string[];
  unique_in_prefecture: Record<string, boolean>;
  warnings: string[];
  collected_at: string;
}

interface Decision {
  campus_keys: string[];
  basis: 'campus_page' | 'table' | 'all_campuses';
  courses: Array<{ name: string; attendance?: string; note?: string }>;
  excerpts: string[];
  /**
   * 読んで確かめた、このキャンパスのページ（任意）。自動の照合で結びつかなかったときに指定する。
   * そのページの本文にキャンパスの住所（都道府県＋市区町村）があるか、
   * その都道府県にこの学校のキャンパスが1つだけで都道府県名があるときだけ受け付ける。
   */
  page_url?: string;
}

function arg(name: string): string | null {
  const found = process.argv.find((value) => value.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : null;
}

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
}

const dirOf = (schoolId: string) => path.join(ROOT, schoolId);
const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

function load(schoolId: string) {
  const dir = dirOf(schoolId);
  const meta = readJson<Meta>(path.join(dir, 'meta.json'));
  const pages = readJson<Record<string, string>>(path.join(dir, 'pages.json'));
  // 保存済みのデータにも、同じ市の別キャンパスのページを外す絞り込みと重複除去をかける
  const campusPages = new Map(Object.entries(meta.campus_pages).map(([key, urls]) => [key, [...new Set(urls)]]));
  refineCampusPages(meta.campuses, campusPages, (url) => pages[url] ?? '');
  meta.campus_pages = Object.fromEntries(campusPages);
  return { dir, meta, pages };
}

async function collect(ids: string[]) {
  const client = db();
  const { data, error } = await client.from('schools').select('id, name, slug, official_url, campus_locations').in('id', ids);
  if (error) throw error;
  for (const row of data ?? []) {
    const campuses = (normalizeCampusLocations(row.campus_locations) ?? [])
      .filter((location) => isCampusCourseTarget(location) && location.key)
      .map((location) => ({ key: location.key!, prefecture: location.prefecture, city: location.city, location_type: location.location_type }));
    process.stdout.write(`${row.name}（${campuses.length}キャンパス）… `);
    const collected = await collectCampusSitePages({ officialUrl: String(row.official_url), campuses, delayMs: 400 });
    const dir = dirOf(String(row.id));
    fs.mkdirSync(dir, { recursive: true });
    const pages: Record<string, string> = {};
    for (const [url, page] of collected.pages) pages[url] = page.text;
    const meta: Meta = {
      school_id: String(row.id),
      name: String(row.name),
      slug: (row.slug as string | null) ?? null,
      official_url: String(row.official_url),
      campuses,
      campus_pages: Object.fromEntries(collected.campusPages),
      course_page_urls: collected.coursePageUrls,
      unique_in_prefecture: Object.fromEntries(campuses.map((campus) => [campus.key, collected.prefectureCounts.get(campus.prefecture) === 1])),
      warnings: collected.warnings,
      collected_at: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify(pages));
    const withPage = campuses.filter((campus) => (meta.campus_pages[campus.key] ?? []).length > 0).length;
    console.log(`${collected.ok ? '' : '取得失敗・'}ページ${collected.pages.size}件・キャンパス別ページあり ${withPage}/${campuses.length}${collected.warnings.length ? `・${collected.warnings.join(' / ')}` : ''}`);
  }
}

function show(schoolId: string, campusArg: string, chars: number) {
  const { meta, pages } = load(schoolId);
  const campus = /^\d+$/.test(campusArg) ? meta.campuses[Number(campusArg)] : meta.campuses.find((item) => item.key === campusArg);
  if (!campus) throw new Error('キャンパスが見つかりません');
  console.log(`# ${meta.name} / ${campus.prefecture} ${campus.city}（${campus.key}）`);
  const urls = meta.campus_pages[campus.key] ?? [];
  if (urls.length === 0) console.log('（このキャンパス用のページは見つかっていません）');
  for (const url of urls) {
    console.log(`\n## ${url}\n${focusCourseText(pages[url] ?? '', chars)}`);
  }
}

function sections(schoolId: string, start: string, end: string | null) {
  const { meta, pages } = load(schoolId);
  const groups = new Map<string, string[]>();
  const missing: string[] = [];
  for (const campus of meta.campuses) {
    const urls = meta.campus_pages[campus.key] ?? [];
    let section: string | null = null;
    for (const url of urls) {
      const text = pages[url] ?? '';
      const from = text.indexOf(start);
      if (from === -1) continue;
      const to = end ? text.indexOf(end, from + start.length) : -1;
      section = text.slice(from, to === -1 ? from + 800 : to).replace(/[ \t]+/g, ' ').replace(/\n\s*/g, '\n').trim();
      break;
    }
    const label = `${campus.prefecture}${campus.city}[${campus.key}]`;
    if (!section) {
      missing.push(`${label}${urls.length ? '' : '（ページなし）'}`);
      continue;
    }
    groups.set(section, [...(groups.get(section) ?? []), label]);
  }
  let index = 1;
  for (const [section, labels] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`\n=== パターン${index++}（${labels.length}キャンパス）\n${labels.join(' ')}\n---\n${section}`);
  }
  console.log(`\n=== 見出しが見つからない（${missing.length}キャンパス）\n${missing.join(' ')}`);
}

function evaluate(schoolId: string) {
  const { dir, meta, pages } = load(schoolId);
  const decisions = readJson<Decision[]>(path.join(dir, 'decisions.json'));
  const normalizedPage = new Map(Object.entries(pages).map(([url, text]) => [url, normalizeForMatch(text)]));
  const normalizedAll = normalizeForMatch(Object.values(pages).join('\n'));
  const accepted: Array<{ campus: CampusTarget; result: NonNullable<ReturnType<typeof verifyCampusAssignment>['result']>; notes: string[] }> = [];
  const rejected: string[] = [];
  const seen = new Set<string>();

  for (const decision of decisions) {
    for (const key of decision.campus_keys) {
      const campus = meta.campuses.find((item) => item.key === key);
      if (!campus) {
        rejected.push(`${key}: 対象のキャンパスにありません`);
        continue;
      }
      if (seen.has(key)) rejected.push(`${key}: decisions.json に重複（後のものは無視）`);
      if (seen.has(key)) continue;
      seen.add(key);
      const own = [...(meta.campus_pages[key] ?? [])];
      if (decision.page_url && !own.includes(decision.page_url)) {
        const text = normalizeForMatch(pages[decision.page_url] ?? '');
        const byAddress = text.includes(normalizeForMatch(`${campus.prefecture}${campus.city}`));
        const byPrefecture = (meta.unique_in_prefecture[key] ?? false) && text.includes(normalizeForMatch(prefectureStem(campus.prefecture)));
        if (byAddress || byPrefecture) own.push(decision.page_url);
        else rejected.push(`${campus.prefecture}${campus.city}: 指定したページ（${decision.page_url}）にキャンパスの住所が無い`);
      }
      // 抜粋ごとに根拠URLを決める: そのキャンパス用のページ → 取得した全ページの順に探す
      const evidence = decision.excerpts.map((excerpt) => {
        const normalized = normalizeForMatch(excerpt);
        const url = [...own, ...Object.keys(pages)].find((candidate) => (normalizedPage.get(candidate) ?? '').includes(normalized)) ?? own[0] ?? '';
        return { url, excerpt };
      });
      const verdict = verifyCampusAssignment(
        { campus_key: key, basis: decision.basis, courses: decision.courses, evidence },
        campus,
        { campusPageUrls: own, normalizedPage, normalizedAll, uniqueInPrefecture: meta.unique_in_prefecture[key] ?? false }
      );
      if (verdict.rejected) rejected.push(`${campus.prefecture}${campus.city}: ${verdict.rejected}`);
      else accepted.push({ campus, result: verdict.result!, notes: verdict.notes });
    }
  }
  return { meta, accepted, rejected };
}

function check(schoolId: string) {
  const { meta, accepted, rejected } = evaluate(schoolId);
  console.log(`# ${meta.name}: 採用 ${accepted.length} / 対象 ${meta.campuses.length}キャンパス・却下 ${rejected.length}`);
  for (const item of accepted) {
    const dropped = item.notes.filter((note) => note.includes('除外') || note.includes('空にしました'));
    console.log(`  ✓ ${item.campus.prefecture}${item.campus.city}［${item.result.basis}］${item.result.courses.map((course) => course.name).join('／')}${dropped.length ? `  ※${dropped.join(' / ')}` : ''}`);
  }
  for (const message of rejected) console.log(`  × ${message}`);
}

async function apply(schoolId: string) {
  const { meta, accepted, rejected } = evaluate(schoolId);
  const client = db();
  let saved = 0;
  for (const item of accepted) {
    const { error } = await client.rpc('publish_school_campus_courses_by_ai', {
      p_school_id: meta.school_id,
      p_campus_key: item.result.campus_key,
      p_courses: item.result.courses,
      p_source_urls: item.result.source_urls,
      p_source_excerpt: item.result.source_excerpt,
      p_internal_memo: ['Claude（会話内で公式サイトを確認）', ...item.notes].join('\n'),
    });
    if (error) console.log(`  保存失敗 ${item.campus.prefecture}${item.campus.city}: ${error.message.includes('campus_courses_human_exists') ? '人の手が入っているため飛ばした' : error.message}`);
    else saved += 1;
  }
  console.log(`# ${meta.name}: 公開 ${saved} / 採用 ${accepted.length}・却下 ${rejected.length}`);
}

async function main() {
  const command = process.argv[2];
  const ids = (arg('school-id') ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error('--school-id を指定してください');
  if (command === 'collect') await collect(ids);
  else if (command === 'show') show(ids[0], arg('campus') ?? '0', Number(arg('chars') ?? 2500));
  else if (command === 'sections') sections(ids[0], arg('start') ?? '', arg('end'));
  else if (command === 'check') for (const id of ids) check(id);
  else if (command === 'apply') for (const id of ids) await apply(id);
  else throw new Error(`不明なコマンド: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
