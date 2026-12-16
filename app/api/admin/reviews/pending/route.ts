import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { CAMPAIGN_ADMIN_VISIBLE_FROM_UTC } from '@/lib/campaign/grantDisplayCutoff';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { searchParams } = new URL(request.url);
  const page = parseInt(searchParams.get('page') ?? '1');
  const limit = 20;
  const offset = (page - 1) * limit;

  const { data: reviews, error, count } = await supabase
    .from('survey_responses')
    .select(`
      id,
      school_name,
      school_id,
      respondent_role,
      status,
      graduation_path,
      graduation_path_other,
      overall_satisfaction,
      good_comment,
      bad_comment,
      answers,
      email,
      entry_source,
      affiliate_source,
      is_duplicate_email,
      moderation_status,
      created_at,
      contest_entries (
        author_type,
        pen_name,
        title,
        effort_summary,
        before_enrollment,
        after_enrollment,
        learning_and_change,
        future_goal,
        current_life,
        wants_feedback,
        publication_consent
      ),
      referral_code_id,
      referral_codes!survey_responses_referral_code_id_fkey (
        code,
        referrer_email
      ),
      review_moderation_results (
        danger_score,
        flags,
        reason,
        similar_response_ids,
        created_at
      )
    `, { count: 'exact' })
    .eq('moderation_status', 'pending')
    .gte('created_at', CAMPAIGN_ADMIN_VISIBLE_FROM_UTC)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { reviews: reviews ?? [], total: count ?? 0, page, limit },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
