import { NextRequest, NextResponse, after } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { revalidateRegionalReviews } from '@/lib/schools/revalidateRegionalReviews';
import { requireAdmin } from '@/lib/auth/admin';
import { duplicateGiftUrlMessage, findGrantWithSameGiftUrl } from '@/lib/campaign/giftUrlDuplicate';
import { sendApprovedEmail } from '@/lib/email/sender';
import { publicReviewUrl, submitIndexNowUrls } from '@/lib/indexnow/submitIndexNow';
import { resolveSchoolIdFromSchoolName } from '@/lib/reviews/schoolReviewLinkage';
import { syncRagForReviewIds, syncRagForSchoolIds } from '@/lib/rag/sync';
import { createGrantsOnApproval, type ReferrerGrantResult } from '@/lib/referral/grants';
import { getReferralShareInfo } from '@/lib/referral/server';
import type { ReferralShareInfo } from '@/lib/referral/shared';

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAdmin(request);
  if (authResult instanceof NextResponse) return authResult;

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const giftUrl: string | undefined = typeof body.gift_url === 'string' && body.gift_url.trim()
    ? body.gift_url.trim()
    : undefined;

  const supabase = getSupabase();

  // 承認・メール送信の後では取り消せないため、同じギフトURLの使い回しは承認前に止める
  if (giftUrl) {
    const duplicate = await findGrantWithSameGiftUrl(supabase, giftUrl);
    if (duplicate.error) {
      return NextResponse.json({ error: duplicate.error }, { status: 500 });
    }
    if (duplicate.grant) {
      return NextResponse.json(
        { error: duplicateGiftUrlMessage(duplicate.grant.email), duplicate_grant_id: duplicate.grant.id },
        { status: 409 }
      );
    }
  }

  const { data: before, error: beforeErr } = await supabase
    .from('survey_responses')
    .select('school_id, school_name')
    .eq('id', id)
    .single();

  if (beforeErr || !before) {
    return NextResponse.json({ error: '承認に失敗しました' }, { status: 500 });
  }

  let schoolIdToSet = before.school_id as string | null;
  if (!schoolIdToSet) {
    schoolIdToSet = await resolveSchoolIdFromSchoolName(supabase, before.school_name);
  }

  const updatePayload: {
    moderation_status: string;
    is_public: boolean;
    school_id?: string;
  } = { moderation_status: 'approved', is_public: true };
  if (schoolIdToSet) {
    updatePayload.school_id = schoolIdToSet;
  }

  const { data: review, error } = await supabase
    .from('survey_responses')
    .update(updatePayload)
    .eq('id', id)
    .select('id, email, school_name, is_duplicate_email, referral_code_id, ip_hash')
    .single();

  if (error || !review) {
    return NextResponse.json({ error: '承認に失敗しました' }, { status: 500 });
  }

  revalidateRegionalReviews(id);

  console.log('[approve] email:', review.email, 'is_duplicate:', review.is_duplicate_email);

  let referrerGrant: ReferrerGrantResult | null = null;

  if (review.email && !review.is_duplicate_email) {
    const { data: campaign } = await supabase
      .from('campaigns')
      .select('id, reward_amount, referral_enabled, referral_reward_amount, referral_max_per_referrer')
      .eq('is_active', true)
      .lte('starts_at', new Date().toISOString())
      .gte('ends_at', new Date().toISOString())
      .limit(1)
      .single();

    console.log('[approve] campaign:', campaign ? campaign.id : 'none');

    if (campaign) {
      // gift_url が渡された場合は即 sent、なければ pending（未配布タブに残す）
      const result = await createGrantsOnApproval({ supabase, review, campaign, giftUrl });
      referrerGrant = result.referrer;
    }

    let referral: ReferralShareInfo | null = null;
    if (campaign?.referral_enabled) {
      try {
        referral = await getReferralShareInfo(supabase, review.email, id, { forEmail: true });
      } catch (e) {
        console.error('[approve] 紹介URL取得エラー:', e);
      }
    }

    await sendApprovedEmail({
      to: review.email,
      schoolName: review.school_name,
      surveyResponseId: id,
      giftUrl,
      referral,
      supabase,
    });
  }

  await submitIndexNowUrls([publicReviewUrl(id)]);

  after(async () => {
    try {
      await syncRagForReviewIds([id]);
      if (schoolIdToSet) {
        await syncRagForSchoolIds([schoolIdToSet]);
      }
    } catch (syncError) {
      console.error('[approve] RAG同期エラー:', syncError);
    }
  });

  return NextResponse.json({ success: true, referrer_grant: referrerGrant });
}
