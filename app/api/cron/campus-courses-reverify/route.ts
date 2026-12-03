import { NextRequest, NextResponse } from 'next/server';
import { CAMPUS_COURSE_REVERIFY_MONTHS } from '@/lib/campus-courses/model';
import { sendQueuedSchoolNotifications } from '@/lib/partnerships/notifications';
import { requireCronSecret } from '@/lib/seo-loop/config';
import { createAdminSupabaseClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

// 毎日1回、公開中のキャンパス別コースのうち、最後の確認（学校の確認・運営の照合）から11か月を過ぎたものについて、
// 学校担当者へ再確認のお願いを送る。お願いは公開中の版ごとに1回だけ（学校が「相違なし」を押すと新しい版になる）。
// 学校が無反応のまま12か月を過ぎると、公開ページの表示が自動で「最終確認 ◯年◯月」（黄色）に変わる。

const MAX_PER_RUN = 30;

export async function POST(request: NextRequest) {
  if (!requireCronSecret(request.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const db = createAdminSupabaseClient();
  const threshold = new Date();
  threshold.setMonth(threshold.getMonth() - CAMPUS_COURSE_REVERIFY_MONTHS);

  // 学校担当者がいる学校（提携校）の公開中の原稿だけが対象
  const { data: members, error: memberError } = await db.from('school_partner_members').select('user_id, school_id').eq('active', true);
  if (memberError) return NextResponse.json({ error: memberError.message }, { status: 503 });
  const schoolIds = [...new Set((members ?? []).map((member) => member.school_id as string))];
  if (schoolIds.length === 0) return NextResponse.json({ queued: 0, sent: 0 });

  const { data: rows, error } = await db
    .from('school_campus_courses')
    .select('id, school_id, verified_at, school_confirmed_at')
    .eq('status', 'published')
    .in('school_id', schoolIds)
    .limit(2000);
  if (error) return NextResponse.json({ error: error.message }, { status: 503 });

  const due = (rows ?? []).filter((row) => {
    const confirmed = row.school_confirmed_at ? Date.parse(row.school_confirmed_at) : 0;
    const verified = row.verified_at ? Date.parse(`${row.verified_at}T00:00:00+09:00`) : 0;
    return Math.max(confirmed, verified) < threshold.getTime();
  });

  let queued = 0;
  let sent = 0;
  for (const row of due) {
    if (sent >= MAX_PER_RUN) break;
    const recipients = (members ?? []).filter((member) => member.school_id === row.school_id);
    const { data: inserted } = await db
      .from('school_partner_notifications')
      .upsert(
        recipients.map((member) => ({ school_id: row.school_id, member_id: member.user_id, event_kind: 'campus_courses_reverify', event_id: row.id })),
        { onConflict: 'event_kind,event_id,member_id', ignoreDuplicates: true }
      )
      .select('id');
    // すでに送った版（通知行が既にある）は飛ばす。送り損ねたものは提携管理画面の「再送する」から送れる
    if (!inserted?.length) continue;
    queued += inserted.length;
    if (await sendQueuedSchoolNotifications(db, 'campus_courses_reverify', row.id)) sent += 1;
  }
  return NextResponse.json({ due: due.length, queued, sent });
}

export async function GET(request: NextRequest) {
  return POST(request);
}
