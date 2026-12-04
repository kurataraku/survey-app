/**
 * AI エージェント: キャンパス別の開講コースを学校公式サイトから取得して公開する CLI
 *
 * 各学校の公式サイトをたどり、キャンパスごとの開講コースをAIで読み取る（lib/campus-courses/extract.ts）。
 * 根拠（本文の原文抜粋）を示せたキャンパスだけを、そのまま公開する（publish_school_campus_courses_by_ai）。
 * 公開ページの表示は「公式サイトをもとに掲載 取得月」。運営は後から管理画面で確認する
 * （/admin/campus-courses → 学校ごとの「キャンパス別コース」タブ →「確認済みにする」）。
 *
 * 人が入れた・確認した公開中の内容と、学校の提出（確認待ち）があるキャンパスは触らない。
 * 上書きするのは、前回AIが入れて誰も確認していない行だけ。
 *
 * 使い方:
 *   npx tsx scripts/agent-campus-courses.ts --pilot --dry-run     # 10校を選んで、保存せずに結果だけ見る
 *   npx tsx scripts/agent-campus-courses.ts --pilot               # 10校を取得して公開する
 *   npx tsx scripts/agent-campus-courses.ts --school-id=<uuid> --dry-run
 *   npx tsx scripts/agent-campus-courses.ts --limit=200           # 対象校すべて（キャンパス数の多い順）
 *
 * オプション:
 *   --pilot            拠点20以上から3校・6〜19拠点から3校・2〜5拠点から4校を選ぶ
 *   --school-id=       1校だけ（カンマ区切りで複数可）
 *   --limit=           最大校数（既定 10）
 *   --order=campuses   キャンパス数の多い順（既定）/ --order=reviews 口コミ数の多い順
 *   --skip-done        すでにAI取得済み（公開中のAI行がある）学校を飛ばす
 *   --dry-run          保存しない
 *   --delay-ms=        ページ取得の間隔（既定 500）
 *   --provider=        キャンパスへの割り当てに使うAI: claude（既定・claude-opus-5-5）/ openai（OPENAI_MODEL）
 *   --model=           モデル名を指定する
 *
 * 取り消し（AIが入れて未確認の公開行をまとめて取り下げる）は supabase-migrations/add-campus-courses-ai-publish.sql の冒頭を参照。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { extractCampusCoursesFromOfficialSite, type AssignmentProvider, type CampusTarget } from '@/lib/campus-courses/extract';
import { normalizeCampusCourseItems } from '@/lib/campus-courses/model';
import { isCampusCourseTarget, normalizeCampusLocations } from '@/lib/schools/campusLocations';

dotenv.config({ path: path.join(process.cwd(), '.env.local') });

interface Args {
  pilot: boolean;
  schoolIds: string[];
  limit: number;
  order: 'campuses' | 'reviews';
  skipDone: boolean;
  dryRun: boolean;
  delayMs: number;
  provider: AssignmentProvider;
  model: string | null;
}

function parseArgs(): Args {
  const args: Args = { pilot: false, schoolIds: [], limit: 10, order: 'campuses', skipDone: false, dryRun: false, delayMs: 500, provider: 'claude', model: null };
  for (const arg of process.argv.slice(2)) {
    if (arg === '--pilot') args.pilot = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--skip-done') args.skipDone = true;
    else if (arg.startsWith('--school-id=')) args.schoolIds = arg.split('=')[1].split(',').map((id) => id.trim()).filter(Boolean);
    else if (arg.startsWith('--limit=')) args.limit = Math.max(1, Number.parseInt(arg.split('=')[1], 10) || 10);
    else if (arg.startsWith('--order=')) args.order = arg.split('=')[1] === 'reviews' ? 'reviews' : 'campuses';
    else if (arg.startsWith('--delay-ms=')) args.delayMs = Math.max(0, Number.parseInt(arg.split('=')[1], 10) || 500);
    else if (arg.startsWith('--provider=')) args.provider = arg.split('=')[1] === 'openai' ? 'openai' : 'claude';
    else if (arg.startsWith('--model=')) args.model = arg.split('=')[1] || null;
    else {
      console.error(`不明なオプション: ${arg}`);
      process.exit(1);
    }
  }
  return args;
}

interface TargetSchool {
  id: string;
  name: string;
  slug: string | null;
  official_url: string;
  review_count: number;
  campuses: CampusTarget[];
}

type Db = ReturnType<typeof createClient>;

async function loadTargets(db: Db, args: Args): Promise<TargetSchool[]> {
  let query = db
    .from('schools')
    .select('id, name, slug, official_url, official_url_verified, campus_locations')
    .eq('status', 'active')
    .eq('is_public', true)
    .not('official_url', 'is', null);
  if (args.schoolIds.length > 0) query = query.in('id', args.schoolIds);
  const { data, error } = await query;
  if (error) throw error;
  const reviewCounts = await loadReviewCounts(db);

  const schools = (data ?? [])
    .filter((row) => args.schoolIds.length > 0 || row.official_url_verified === true)
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      slug: (row.slug as string | null) ?? null,
      official_url: String(row.official_url),
      review_count: reviewCounts.get(String(row.id)) ?? 0,
      campuses: (normalizeCampusLocations(row.campus_locations) ?? [])
        .filter((location) => isCampusCourseTarget(location) && location.key)
        .map((location) => ({ key: location.key!, prefecture: location.prefecture, city: location.city, location_type: location.location_type })),
    }))
    .filter((school) => school.campuses.length >= 2);

  if (args.skipDone) {
    const { data: done } = await db.from('school_campus_courses').select('school_id').eq('origin', 'ai').eq('status', 'published');
    const doneIds = new Set((done ?? []).map((row) => String(row.school_id)));
    return pickOrder(schools.filter((school) => !doneIds.has(school.id)), args);
  }
  if (args.pilot) {
    const byCampuses = [...schools].sort((a, b) => b.campuses.length - a.campuses.length || b.review_count - a.review_count);
    const take = (min: number, max: number, count: number) =>
      byCampuses.filter((school) => school.campuses.length >= min && school.campuses.length <= max)
        // 同じ規模帯の中では口コミの多い学校を優先（ページを見る人が多い）
        .sort((a, b) => b.review_count - a.review_count)
        .slice(0, count);
    return [...take(20, Infinity, 3), ...take(6, 19, 3), ...take(2, 5, 4)];
  }
  return pickOrder(schools, args);
}

/** 学校ごとの公開口コミ数（対象校の並び順に使う） */
async function loadReviewCounts(db: Db): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('survey_responses').select('school_id').eq('is_public', true).not('school_id', 'is', null).range(from, from + 999);
    if (error || !data) break;
    for (const row of data) counts.set(String(row.school_id), (counts.get(String(row.school_id)) ?? 0) + 1);
    if (data.length < 1000) break;
  }
  return counts;
}

function pickOrder(schools: TargetSchool[], args: Args) {
  const sorted = [...schools].sort((a, b) =>
    args.order === 'reviews' ? b.review_count - a.review_count : b.campuses.length - a.campuses.length
  );
  return sorted.slice(0, args.limit);
}

/** 人が入れた・確認した公開中の行、または学校の確認待ちがあるキャンパス（AIは触らない） */
async function loadProtectedKeys(db: Db, schoolId: string): Promise<Set<string>> {
  const { data } = await db
    .from('school_campus_courses')
    .select('campus_key, origin, status, verified_at, school_confirmed_at')
    .eq('school_id', schoolId)
    .in('status', ['published', 'pending']);
  return new Set(
    (data ?? [])
      .filter((row) => row.status === 'pending' || row.origin !== 'ai' || row.verified_at || row.school_confirmed_at)
      .map((row) => String(row.campus_key))
  );
}

async function loadKnownCourseNames(db: Db, schoolId: string): Promise<string[]> {
  const { data } = await db.from('school_course_listings').select('courses').eq('school_id', schoolId).eq('status', 'published').maybeSingle();
  return normalizeCampusCourseItems(data?.courses).map((course) => course.name);
}

async function main() {
  const args = parseArgs();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です');
  if (args.provider === 'openai' && !process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY が未設定です');
  if (args.provider === 'claude' && !process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY が未設定です');
  const db = createClient(url, key, { auth: { persistSession: false } });

  const targets = await loadTargets(db, args);
  console.log(`対象 ${targets.length}校・${targets.reduce((sum, school) => sum + school.campuses.length, 0)}キャンパス${args.dryRun ? '（dry-run: 保存しません）' : ''}\n`);

  const startedAt = Date.now();
  const report: Array<Record<string, unknown>> = [];
  let totalTokens = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let modelUsed = '';
  let totalPublished = 0;
  let totalCampuses = 0;

  for (const [index, school] of targets.entries()) {
    const schoolStarted = Date.now();
    console.log(`[${index + 1}/${targets.length}] ${school.name}（${school.campuses.length}キャンパス） ${school.official_url}`);
    const protectedKeys = await loadProtectedKeys(db, school.id);
    const campuses = school.campuses.filter((campus) => !protectedKeys.has(campus.key));
    if (protectedKeys.size > 0) console.log(`  人の手が入ったキャンパス ${protectedKeys.size}件は飛ばします`);
    totalCampuses += school.campuses.length;
    if (campuses.length === 0) {
      report.push({ school: school.name, id: school.id, skipped: 'すべてのキャンパスに人の手が入っている' });
      continue;
    }

    const extraction = await extractCampusCoursesFromOfficialSite({
      schoolName: school.name,
      officialUrl: school.official_url,
      campuses,
      knownCourseNames: await loadKnownCourseNames(db, school.id),
      delayMs: args.delayMs,
      log: (message) => console.log(message),
      provider: args.provider,
      model: args.model ?? undefined,
    });
    totalTokens += extraction.tokens;
    totalInput += extraction.inputTokens;
    totalOutput += extraction.outputTokens;
    modelUsed = extraction.model;

    const saved: string[] = [];
    const failed: string[] = [];
    for (const result of extraction.results) {
      const campus = campuses.find((item) => item.key === result.campus_key)!;
      const label = `${campus.prefecture}${campus.city}`;
      if (args.dryRun) {
        saved.push(label);
        continue;
      }
      const { error } = await db.rpc('publish_school_campus_courses_by_ai', {
        p_school_id: school.id,
        p_campus_key: result.campus_key,
        p_courses: result.courses,
        p_source_urls: result.source_urls,
        p_source_excerpt: result.source_excerpt,
        p_internal_memo: result.internal_memo,
      });
      if (error) failed.push(`${label}: ${error.message.includes('campus_courses_human_exists') ? '人の手が入ったため飛ばした' : error.message}`);
      else saved.push(label);
    }
    totalPublished += saved.length;

    const seconds = Math.round((Date.now() - schoolStarted) / 1000);
    console.log(`  → ${args.dryRun ? '取得' : '公開'} ${saved.length}/${campuses.length}キャンパス・${extraction.tokens.toLocaleString()} tokens・${seconds}秒`);
    for (const result of extraction.results) {
      const campus = campuses.find((item) => item.key === result.campus_key)!;
      console.log(`    ${campus.prefecture}${campus.city}［${result.basis}］${result.courses.map((course) => course.name).join('／')}`);
    }
    if (extraction.warnings.length > 0) console.log(`  警告 ${extraction.warnings.length}件（レポート参照）`);
    for (const message of failed) console.log(`  保存失敗: ${message}`);

    report.push({
      school: school.name,
      id: school.id,
      slug: school.slug,
      official_url: school.official_url,
      campuses: school.campuses.length,
      targeted: campuses.length,
      published: saved.length,
      seconds,
      tokens: extraction.tokens,
      course_names: extraction.courseNames,
      fetched_pages: extraction.fetchedUrls.length,
      results: extraction.results.map((result) => {
        const campus = campuses.find((item) => item.key === result.campus_key)!;
        return {
          campus: `${campus.prefecture} ${campus.city}`,
          campus_key: result.campus_key,
          basis: result.basis,
          courses: result.courses,
          source_urls: result.source_urls.map((source) => source.url),
          excerpt: result.source_excerpt,
          memo: result.internal_memo,
        };
      }),
      unresolved: extraction.unresolvedKeys.map((key) => {
        const campus = campuses.find((item) => item.key === key)!;
        return `${campus.prefecture} ${campus.city}`;
      }),
      warnings: extraction.warnings,
      save_failed: failed,
    });
  }

  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date()).replace(/-/g, '');
  const reportPath = path.join(process.cwd(), '.seo', `campus-courses-ai-${date}-${args.provider}${args.dryRun ? '-dryrun' : ''}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const cost = estimateCost(modelUsed, totalInput, totalOutput);
  fs.writeFileSync(reportPath, JSON.stringify({ dry_run: args.dryRun, provider: args.provider, model: modelUsed, total_tokens: totalTokens, assignment_input_tokens: totalInput, assignment_output_tokens: totalOutput, estimated_cost_usd: cost, schools: report }, null, 2));

  const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log(`\n完了: ${targets.length}校・${totalCampuses}キャンパス中 ${totalPublished}キャンパスを${args.dryRun ? '取得（未保存）' : '公開'}・${totalTokens.toLocaleString()} tokens・${minutes}分`);
  console.log(`割り当て（${modelUsed}）: 入力 ${totalInput.toLocaleString()} / 出力 ${totalOutput.toLocaleString()} tokens${cost !== null ? `・推定 $${cost.toFixed(2)}` : ''}`);
  console.log(`レポート: ${reportPath}`);
  if (!args.dryRun && totalPublished > 0) console.log('学校ページには60秒以内に反映されます（ISR）。');
}

/** 割り当て部分の推定費用（USD。100万トークンあたりの単価、2026-12 時点） */
function estimateCost(model: string, input: number, output: number): number | null {
  const prices: Record<string, [number, number]> = {
    'claude-opus-5-5': [4, 20],
    'claude-sonnet-5-5': [2, 10],
    'claude-haiku-5-5': [0.1, 0.5],
    'gpt-4o': [2.5, 10],
  };
  const price = prices[model];
  return price ? (input * price[0] + output * price[1]) / 1_000_000 : null;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
