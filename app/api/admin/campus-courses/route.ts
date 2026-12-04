import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

// キャンパス別コースの確認状況（学校ごと）。管理画面 /admin/campus-courses 用。
// AIが取得して未確認のもの・学校の提出（確認待ち）が残っている学校を、件数の多い順に返す。

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  const db = createAdminSupabaseClient();

  const rows: Array<{ school_id: string; origin: string; status: string; verified_at: string | null; school_confirmed_at: string | null; submitted_scope: string }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('school_campus_courses')
      .select('school_id, origin, status, verified_at, school_confirmed_at, submitted_scope')
      .in('status', ['published', 'pending'])
      .range(from, from + 999);
    if (error) return NextResponse.json({ error: 'キャンパス別コースを取得できませんでした' }, { status: 503 });
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  const bySchool = new Map<string, { published: number; unverifiedAi: number; pendingSchool: number }>();
  for (const row of rows) {
    const entry = bySchool.get(row.school_id) ?? { published: 0, unverifiedAi: 0, pendingSchool: 0 };
    if (row.status === 'published') {
      entry.published += 1;
      if (row.origin === 'ai' && !row.verified_at && !row.school_confirmed_at) entry.unverifiedAi += 1;
    } else if (row.submitted_scope === 'school') {
      entry.pendingSchool += 1;
    }
    bySchool.set(row.school_id, entry);
  }

  const ids = [...bySchool.keys()];
  const names = new Map<string, { name: string; slug: string | null }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('schools').select('id, name, slug').in('id', ids.slice(i, i + 200));
    for (const school of data ?? []) names.set(String(school.id), { name: String(school.name), slug: (school.slug as string | null) ?? null });
  }

  const schools = ids
    .map((id) => ({ id, ...(names.get(id) ?? { name: '（不明）', slug: null }), ...bySchool.get(id)! }))
    .sort((a, b) => b.pendingSchool - a.pendingSchool || b.unverifiedAi - a.unverifiedAi || a.name.localeCompare(b.name, 'ja'));
  return NextResponse.json({
    schools,
    totals: {
      schools: schools.length,
      published: schools.reduce((sum, school) => sum + school.published, 0),
      unverifiedAi: schools.reduce((sum, school) => sum + school.unverifiedAi, 0),
      pendingSchool: schools.reduce((sum, school) => sum + school.pendingSchool, 0),
    },
  });
}
