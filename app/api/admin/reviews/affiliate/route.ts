import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireAdmin } from '@/lib/auth/admin';
import { AFFITOWN_SOURCE_VALUE } from '@/lib/affitown/shared';

export const dynamic = 'force-dynamic';

const LIST_SELECT = `
  id,
  school_name,
  email,
  moderation_status,
  rejection_reason,
  affiliate_source,
  created_at,
  entry_source
`;

export async function GET(request: NextRequest) {
  const authResult = await requireAdmin(request);
  if (authResult instanceof NextResponse) return authResult;

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id')?.trim() ?? '';
  const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const limit = 20;
  const offset = (page - 1) * limit;

  // 口コミID検索: 経由フラグの有無に関係なくステータスを返す（アフィタウン突合用）
  if (id) {
    const { data: review, error } = await supabase
      .from('survey_responses')
      .select(LIST_SELECT)
      .eq('id', id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      {
        reviews: review ? [review] : [],
        total: review ? 1 : 0,
        page: 1,
        limit: 1,
        lookup: true,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { data: reviews, error, count } = await supabase
    .from('survey_responses')
    .select(LIST_SELECT, { count: 'exact' })
    .eq('affiliate_source', AFFITOWN_SOURCE_VALUE)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json(
    { reviews: reviews ?? [], total: count ?? 0, page, limit, lookup: false },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
