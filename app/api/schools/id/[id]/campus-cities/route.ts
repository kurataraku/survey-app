import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getCampusCityOptions } from '@/lib/regions/campus-city-options';
import { normalizeCampusLocations } from '@/lib/schools/campusLocations';
import { prefectures } from '@/lib/prefectures';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const prefecture = request.nextUrl.searchParams.get('prefecture') ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || !prefectures.includes(prefecture)) {
    return NextResponse.json({ cities: [] }, { status: 400 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ cities: [] }, { status: 503 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await db.from('schools').select('campus_locations')
    .eq('id', id).eq('is_public', true).eq('status', 'active').maybeSingle();
  if (error) return NextResponse.json({ cities: [] }, { status: 503 });
  return NextResponse.json({ cities: getCampusCityOptions(normalizeCampusLocations(data?.campus_locations), prefecture) }, {
    headers: { 'Cache-Control': 'public, max-age=300' },
  });
}
