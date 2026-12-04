import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth/admin';
import { campusLabel, operatorCampusCourseInputSchema } from '@/lib/campus-courses/model';
import { findTargetCampus, loadCampusCourseWorkspace } from '@/lib/campus-courses/server';
import { campusCoursesToText, reviewEditorialText } from '@/lib/editorial/ai-review';
import { sendQueuedSchoolNotifications } from '@/lib/partnerships/notifications';
import { refreshSchool } from '@/lib/partnerships/server';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

// 管理画面「キャンパス別コース」タブ。運営の入力・公開、学校の提出の承認・差し戻し、公開中の取り下げ。

export const maxDuration = 60;

const uuid = z.string().uuid();
const actionSchema = z.discriminatedUnion('type', [
  // 公開せずにAI校閲だけ行う（公開前の確認用）
  operatorCampusCourseInputSchema.extend({ type: z.literal('check') }),
  operatorCampusCourseInputSchema.extend({ type: z.literal('publish') }),
  z.object({
    type: z.literal('review'),
    id: uuid,
    action: z.enum(['approve', 'reject', 'withdraw', 'verify']),
    reason: z.string().trim().max(600).optional(),
  }),
  // AIが取得して未確認の公開行を、この学校の分まとめて確認済みにする
  z.object({ type: z.literal('verify_all_ai') }),
]);

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  if (!uuid.safeParse(id).success) return NextResponse.json({ error: '学校が見つかりません' }, { status: 404 });

  const workspace = await loadCampusCourseWorkspace(createAdminSupabaseClient(), id, 'admin');
  if (!workspace) {
    return NextResponse.json(
      { error: 'キャンパス別コースを取得できませんでした（supabase-migrations/create-school-campus-courses.sql の適用を確認してください）' },
      { status: 503 }
    );
  }
  return NextResponse.json(workspace);
}

export async function POST(request: NextRequest, { params }: Params) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  const { id: schoolId } = await params;
  if (!uuid.safeParse(schoolId).success) return NextResponse.json({ error: '学校が見つかりません' }, { status: 404 });

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '入力内容を確認してください' }, { status: 400 });
  }
  const action = parsed.data;
  const db = createAdminSupabaseClient();

  if (action.type === 'check' || action.type === 'publish') {
    const target = await findTargetCampus(db, schoolId, action.campus_key);
    if (!target) return NextResponse.json({ error: 'キャンパスが見つかりません。学校情報を保存し直してください' }, { status: 404 });
    const aiReview = await reviewEditorialText({
      kind: 'campus_courses',
      schoolName: target.schoolName,
      body: campusCoursesToText(campusLabel(target.campus), action.courses, action.public_note),
      officialUrl: action.source_urls[0]?.url ?? target.officialUrl,
    });
    if (action.type === 'check') return NextResponse.json({ ai_review: aiReview });

    const { data, error } = await db.rpc('publish_school_campus_courses_by_operator', {
      p_school_id: schoolId,
      p_actor_id: auth.user.id,
      p_campus_key: action.campus_key,
      p_courses: action.courses,
      p_public_note: action.public_note,
      p_source_urls: action.source_urls,
      p_source_excerpt: action.source_excerpt,
      p_internal_memo: action.internal_memo,
      p_verified_at: action.verified_at ?? null,
      p_ai_review: aiReview,
    });
    if (error) {
      console.error('[campus-courses] 公開エラー:', error);
      return NextResponse.json({ error: '公開できませんでした。画面を再読み込みしてください' }, { status: 409 });
    }
    await refreshSchool(schoolId);
    return NextResponse.json({ id: data, ai_review: aiReview }, { status: 201 });
  }

  if (action.type === 'verify_all_ai') {
    const { data: rows, error: listError } = await db
      .from('school_campus_courses')
      .select('id')
      .eq('school_id', schoolId)
      .eq('status', 'published')
      .eq('origin', 'ai')
      .is('verified_at', null)
      .is('school_confirmed_at', null);
    if (listError) return NextResponse.json({ error: '確認対象を取得できませんでした' }, { status: 503 });
    let verified = 0;
    for (const row of rows ?? []) {
      const { error } = await db.rpc('review_school_campus_courses', { p_id: row.id, p_action: 'verify', p_actor_id: auth.user.id, p_reason: null });
      if (!error) verified += 1;
    }
    return NextResponse.json({ ok: true, verified });
  }

  if (action.action === 'reject' && !action.reason) {
    return NextResponse.json({ error: '差し戻しの理由を入力してください（学校へのメールに載ります）' }, { status: 400 });
  }
  const { data: row } = await db.from('school_campus_courses').select('school_id').eq('id', action.id).maybeSingle();
  if (!row || row.school_id !== schoolId) return NextResponse.json({ error: '原稿が見つかりません' }, { status: 404 });
  const { error } = await db.rpc('review_school_campus_courses', {
    p_id: action.id,
    p_action: action.action,
    p_actor_id: auth.user.id,
    p_reason: action.reason ?? null,
  });
  if (error) return NextResponse.json({ error: '原稿の状態が変わっています。画面を再読み込みしてください' }, { status: 409 });
  // 確認済みにするだけなら公開ページの見た目は変わらないので、再生成も通知も不要
  if (action.action === 'verify') return NextResponse.json({ ok: true });
  if (action.action !== 'reject') await refreshSchool(schoolId);
  const notified = action.action === 'withdraw' ? true : await sendQueuedSchoolNotifications(db, 'campus_courses_reviewed', action.id);
  return NextResponse.json({ ok: true, notified });
}
