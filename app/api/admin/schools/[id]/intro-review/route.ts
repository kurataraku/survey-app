import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth/admin';
import { reviewEditorialText } from '@/lib/editorial/ai-review';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

// 学校紹介文（schools.intro）の AI校閲と変更履歴。
// POST: 編集中の本文をAIで校閲する（保存はしない。指摘は助言で、保存は止めない）
// GET: 直近の変更履歴（school_intro_revisions）

export const maxDuration = 60;

const uuid = z.string().uuid();
const bodySchema = z.object({ intro: z.string().max(8000) });
type Params = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Params) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  if (!uuid.safeParse(id).success) return NextResponse.json({ error: '学校が見つかりません' }, { status: 404 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !parsed.data.intro.trim()) {
    return NextResponse.json({ error: '紹介文を入力してください' }, { status: 400 });
  }

  const { data: school } = await createAdminSupabaseClient().from('schools').select('name, official_url').eq('id', id).maybeSingle();
  if (!school) return NextResponse.json({ error: '学校が見つかりません' }, { status: 404 });
  const review = await reviewEditorialText({
    kind: 'intro',
    schoolName: school.name,
    body: parsed.data.intro,
    officialUrl: school.official_url,
  });
  return NextResponse.json({ ai_review: review });
}

export async function GET(request: NextRequest, { params }: Params) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  if (!uuid.safeParse(id).success) return NextResponse.json({ error: '学校が見つかりません' }, { status: 404 });
  const { data, error } = await createAdminSupabaseClient()
    .from('school_intro_revisions')
    .select('id, before_text, after_text, change_reason, requested_by, created_at')
    .eq('school_id', id)
    .order('created_at', { ascending: false })
    .limit(5);
  // テーブル未作成（マイグレーション前）なら履歴なしとして返す
  return NextResponse.json({ revisions: error ? [] : (data ?? []), available: !error });
}
