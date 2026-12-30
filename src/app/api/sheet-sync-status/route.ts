import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth-guard';
import { createServerSupabase } from '@/lib/supabase-server';

/** GET: 로그인된 사용자용 경량 시트 동기화 버전 조회 (폴링 전용, 1행만 읽기) */
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth instanceof NextResponse) return auth;

  const supabase = createServerSupabase();
  const { data, error } = await supabase
    .from('sheet_import_config')
    .select('last_imported_at, last_imported_month, auto_sync_enabled')
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    // 마이그레이션(auto_sync_enabled) 미적용 환경 폴백
    if (error.code === '42703') {
      const { data: fallback } = await supabase
        .from('sheet_import_config')
        .select('last_imported_at, last_imported_month')
        .eq('id', 1)
        .maybeSingle();

      return NextResponse.json(
        {
          last_imported_at: fallback?.last_imported_at ?? null,
          last_imported_month: fallback?.last_imported_month ?? null,
          auto_sync_enabled: false,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    return NextResponse.json(
      {
        last_imported_at: null,
        last_imported_month: null,
        auto_sync_enabled: false,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return NextResponse.json(
    {
      last_imported_at: data?.last_imported_at ?? null,
      last_imported_month: data?.last_imported_month ?? null,
      auto_sync_enabled: data?.auto_sync_enabled ?? true,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
