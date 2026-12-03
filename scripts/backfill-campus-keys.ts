/**
 * schools.campus_locations の各キャンパスに固定キー（key）を振る。
 * キャンパス別コース（school_campus_courses.campus_key）と公開ページのアンカー（#campus-<key>）に使う。
 * すでにキーがあるキャンパスはそのまま（何度実行しても既存のキーは変わらない）。
 *
 * 使い方:
 *   npx tsx scripts/backfill-campus-keys.ts --dry-run
 *   npx tsx scripts/backfill-campus-keys.ts
 */
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { CAMPUS_KEY_PATTERN, ensureCampusKeys } from '@/lib/schools/campusLocations';
import type { SchoolCampusLocation } from '@/lib/types/schools';

dotenv.config({ path: path.join(process.cwd(), '.env.local') });

const dryRun = process.argv.includes('--dry-run');
const PAGE_SIZE = 500;

function needsKeys(locations: SchoolCampusLocation[]): boolean {
  const seen = new Set<string>();
  return locations.some((location) => {
    const key = location.key ?? '';
    if (!CAMPUS_KEY_PATTERN.test(key) || seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です');
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  let from = 0;
  let scanned = 0;
  let updated = 0;
  let campuses = 0;
  for (;;) {
    const { data, error } = await db
      .from('schools')
      .select('id, name, campus_locations')
      .not('campus_locations', 'is', null)
      .order('id')
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) break;

    for (const school of data) {
      scanned += 1;
      // 元のJSONの要素をそのまま残し、key だけを足す（他の項目は書き換えない）
      const raw = Array.isArray(school.campus_locations) ? (school.campus_locations as SchoolCampusLocation[]) : [];
      const usable = raw.filter((location) => location && typeof location === 'object');
      if (usable.length === 0 || !needsKeys(usable)) continue;

      const next = ensureCampusKeys(usable);
      const added = next.filter((location, index) => location.key !== usable[index].key).length;
      campuses += added;
      updated += 1;
      console.log(`${dryRun ? '[DRY] ' : ''}${school.name}: ${added}拠点にキーを追加 → ${next.map((l) => `${l.prefecture}${l.city}=${l.key}`).join(', ')}`);
      if (dryRun) continue;

      // 管理画面で学校を編集していない時間帯に実行する（読み込みから保存までの間の編集は上書きされる）
      const { error: updateError } = await db.from('schools').update({ campus_locations: next }).eq('id', school.id);
      if (updateError) console.error(`  更新失敗: ${updateError.message}`);
    }
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  console.log(`\n対象 ${scanned}校 / キー追加 ${updated}校・${campuses}拠点${dryRun ? '（dry-run: 保存していません）' : ''}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
