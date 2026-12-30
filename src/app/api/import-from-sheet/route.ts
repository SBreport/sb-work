import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase-server';
import { requireAdminOnly } from '@/lib/auth-guard';
import { computeSheetContentHash, importCsvForMonth } from '@/lib/csv-import';
import { buildCsvExportUrl, detectSheetPeriod } from '@/lib/sheet-period';
import { acquireSyncLock, releaseSyncLock, SHEET_FETCH_TIMEOUT_MS } from '@/lib/sheet-sync';

/** GET: 저장된 시트 설정 및 자동 동기화 상태 반환 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOnly(request);
  if (auth instanceof NextResponse) return auth;

  const supabase = createServerSupabase();
  const { data, error } = await supabase
    .from('sheet_import_config')
    .select(
      'url, last_imported_month, last_imported_at, auto_sync_enabled, last_sync_checked_at, last_sync_status, last_sync_error, consecutive_failures',
    )
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    if (error.code === '42703') {
      const { data: legacy } = await supabase
        .from('sheet_import_config')
        .select('url, last_imported_month, last_imported_at')
        .eq('id', 1)
        .maybeSingle();

      return NextResponse.json({
        url: legacy?.url ?? null,
        lastImportedMonth: legacy?.last_imported_month ?? null,
        lastImportedAt: legacy?.last_imported_at ?? null,
        autoSyncEnabled: false,
        lastSyncCheckedAt: null,
        lastSyncStatus: null,
        lastSyncError: null,
        consecutiveFailures: 0,
        migrationNeeded: true,
      });
    }

    const hint = error.code === '42P01'
      ? ' (sheet_import_config 테이블이 없습니다. migrations/20260522_sheet_import_config.sql을 Supabase에서 실행하세요.)'
      : '';
    return NextResponse.json({
      url: null,
      lastImportedMonth: null,
      lastImportedAt: null,
      autoSyncEnabled: false,
      lastSyncCheckedAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      consecutiveFailures: 0,
      error: `저장된 URL 조회 실패: ${error.message}${hint}`,
    });
  }

  return NextResponse.json({
    url: data?.url ?? null,
    lastImportedMonth: data?.last_imported_month ?? null,
    lastImportedAt: data?.last_imported_at ?? null,
    autoSyncEnabled: data?.auto_sync_enabled ?? true,
    lastSyncCheckedAt: data?.last_sync_checked_at ?? null,
    lastSyncStatus: data?.last_sync_status ?? null,
    lastSyncError: data?.last_sync_error ?? null,
    consecutiveFailures: data?.consecutive_failures ?? 0,
  });
}

/** POST: { url, mode: 'detect' | 'import', expectedMonth?: string } */
export async function POST(request: NextRequest) {
  const auth = await requireAdminOnly(request);
  if (auth instanceof NextResponse) return auth;

  const body = await request.json() as { url?: string; mode?: string; expectedMonth?: string };
  const { url, mode } = body;

  if (!url || typeof url !== 'string') {
    return NextResponse.json({ error: 'URL이 없습니다.' }, { status: 400 });
  }

  if (mode !== 'detect' && mode !== 'import') {
    return NextResponse.json({ error: 'mode는 detect 또는 import여야 합니다.' }, { status: 400 });
  }
  let exportUrl: string;
  try { exportUrl = buildCsvExportUrl(url); }
  catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '시트 링크를 확인해주세요.' }, { status: 400 });
  }

  // CSV fetch
  let csvText: string;
  let disposition: string | null;
  try {
    const fetchRes = await fetch(exportUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(SHEET_FETCH_TIMEOUT_MS),
    });
    if (!fetchRes.ok) {
      return NextResponse.json(
        { error: `구글 시트를 가져오지 못했습니다. (HTTP ${fetchRes.status}) 시트가 "링크 있는 사용자 - 뷰어" 권한인지 확인하세요.` },
        { status: 502 },
      );
    }
    disposition = fetchRes.headers.get('content-disposition');
    csvText = await fetchRes.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `네트워크 오류: ${msg}` }, { status: 502 });
  }

  let detected: ReturnType<typeof detectSheetPeriod>;
  try { detected = detectSheetPeriod(csvText, disposition); }
  catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '시트의 연월을 확인하지 못했습니다.' }, { status: 400 });
  }

  if (mode === 'detect') {
    return NextResponse.json(detected);
  }
  if (body.expectedMonth !== detected.month) {
    return NextResponse.json({ error: '확인한 연월과 현재 시트의 연월이 다릅니다. 페이지를 새로고침한 뒤 다시 갱신해주세요.' }, { status: 409 });
  }

  if (mode === 'import') {
    const supabase = createServerSupabase();
    const now = new Date();
    const nowIso = now.toISOString();

    // 자동 동기화와 동시 실행 충돌 방지 (마이그레이션 미적용 컬럼 오류는 무시하고 진행)
    let lockAcquired = false;
    const lock = await acquireSyncLock(supabase, now);
    if (!lock.error) {
      if (!lock.acquired) {
        return NextResponse.json(
          { error: '자동 동기화가 진행 중입니다. 잠시 후 다시 시도해주세요.' },
          { status: 409 },
        );
      }
      lockAcquired = true;
    }

    let result;
    try {
      result = await importCsvForMonth(supabase, csvText, detected.month);
    } catch (err) {
      const message = err instanceof Error ? err.message : '가져오기 실패';
      return NextResponse.json({ error: message }, { status: 500 });
    } finally {
      if (lockAcquired) {
        await releaseSyncLock(supabase);
      }
    }

    const contentHash = computeSheetContentHash(csvText);

    // sheet_import_config 갱신 (직후 크론 중복 실행 방지를 위해 해시/상태 함께 저장)
    let { error: cfgError } = await supabase.from('sheet_import_config').upsert({
      id: 1,
      url,
      last_imported_month: detected.month,
      last_imported_at: nowIso,
      last_content_hash: contentHash,
      last_sync_checked_at: nowIso,
      last_sync_status: 'updated',
      last_sync_error: null,
      consecutive_failures: 0,
      updated_at: nowIso,
    });

    if (cfgError?.code === '42703') {
      const fallback = await supabase.from('sheet_import_config').upsert({
        id: 1,
        url,
        last_imported_month: detected.month,
        last_imported_at: nowIso,
        updated_at: nowIso,
      });
      cfgError = fallback.error;
    }

    const warning = cfgError
      ? `URL 저장 실패(다음번 자동 불러오기 안 됨): ${cfgError.message}${cfgError.code === '42P01' ? ' — migrations/20260522_sheet_import_config.sql을 Supabase에서 실행하세요.' : ''}`
      : undefined;

    return NextResponse.json({
      success: true,
      ...result,
      lastImportedAt: nowIso,
      lastSyncCheckedAt: nowIso,
      lastSyncStatus: 'updated',
      ...(warning && { warning }),
    });
  }

  return NextResponse.json({ error: 'mode는 detect 또는 import여야 합니다.' }, { status: 400 });
}

/** PATCH: 자동 동기화 ON/OFF 토글 */
export async function PATCH(request: NextRequest) {
  const auth = await requireAdminOnly(request);
  if (auth instanceof NextResponse) return auth;

  const body = await request.json() as { autoSyncEnabled?: unknown };
  if (typeof body.autoSyncEnabled !== 'boolean') {
    return NextResponse.json({ error: 'autoSyncEnabled는 boolean이어야 합니다.' }, { status: 400 });
  }

  const supabase = createServerSupabase();
  const { error } = await supabase
    .from('sheet_import_config')
    .upsert({
      id: 1,
      auto_sync_enabled: body.autoSyncEnabled,
      updated_at: new Date().toISOString(),
    });

  if (error) {
    const hint = error.code === '42703'
      ? ' (migrations/20261230_sheet_auto_sync.sql을 Supabase에서 먼저 실행하세요.)'
      : '';
    return NextResponse.json(
      { error: `자동 동기화 설정 저장 실패: ${error.message}${hint}` },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, autoSyncEnabled: body.autoSyncEnabled });
}

/** DELETE: 저장된 URL 초기화 */
export async function DELETE(request: NextRequest) {
  const auth = await requireAdminOnly(request);
  if (auth instanceof NextResponse) return auth;

  const supabase = createServerSupabase();
  const { error } = await supabase
    .from('sheet_import_config')
    .update({
      url: null,
      last_imported_month: null,
      last_imported_at: null,
      last_content_hash: null,
      last_sync_checked_at: null,
      last_sync_status: null,
      last_sync_error: null,
      consecutive_failures: 0,
      sync_lock_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1);

  if (error?.code === '42703') {
    await supabase
      .from('sheet_import_config')
      .update({
        url: null,
        last_imported_month: null,
        last_imported_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', 1);
  }

  return NextResponse.json({ success: true });
}
