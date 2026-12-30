import type { SupabaseClient } from '@supabase/supabase-js';
import { computeSheetContentHash, importCsvForMonth } from './csv-import';
import { buildCsvExportUrl, detectSheetPeriod } from './sheet-period';

export type SheetSyncStatus =
  | 'updated'
  | 'no_change'
  | 'skipped_disabled'
  | 'skipped_outside_hours'
  | 'skipped_locked'
  | 'skipped_no_url'
  | 'month_mismatch'
  | 'error';

export interface SheetSyncConfigRow {
  url: string | null;
  last_imported_month: string | null;
  last_imported_at: string | null;
  auto_sync_enabled: boolean | null;
  last_content_hash: string | null;
  last_sync_checked_at: string | null;
  last_sync_status: SheetSyncStatus | null;
  last_sync_error: string | null;
  consecutive_failures: number | null;
  sync_lock_until: string | null;
}

export interface AutoSyncResult {
  status: SheetSyncStatus;
  month: string | null;
  assignments?: number;
  branches?: number;
  partners?: number;
  unmatchedWriters?: string[];
  error?: string;
  durationMs: number;
}

export const SYNC_LOCK_TTL_MS = 90_000;
export const SHEET_FETCH_TIMEOUT_MS = 10_000;

/**
 * 한국시간(Asia/Seoul) 기준 09:00 ~ 19:00 (19:00 정각 포함, 19:01부터 제외) 판정
 */
export function isWithinSyncHoursKst(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? NaN);
  const minute = Number(parts.find(p => p.type === 'minute')?.value ?? NaN);
  if (Number.isNaN(hour) || Number.isNaN(minute)) return false;

  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 9 * 60 && totalMinutes <= 19 * 60;
}

export async function acquireSyncLock(
  supabase: SupabaseClient,
  now: Date = new Date(),
  ttlMs: number = SYNC_LOCK_TTL_MS,
): Promise<{ acquired: boolean; error?: string }> {
  const nowIso = now.toISOString();
  const lockUntilIso = new Date(now.getTime() + ttlMs).toISOString();

  const { data, error } = await supabase
    .from('sheet_import_config')
    .update({ sync_lock_until: lockUntilIso })
    .eq('id', 1)
    .or(`sync_lock_until.is.null,sync_lock_until.lt.${nowIso}`)
    .select('id');

  if (error) {
    return { acquired: false, error: error.message };
  }
  return { acquired: Array.isArray(data) && data.length > 0 };
}

export async function releaseSyncLock(supabase: SupabaseClient): Promise<void> {
  await supabase
    .from('sheet_import_config')
    .update({ sync_lock_until: null })
    .eq('id', 1);
}

export async function runAutoSheetSync(
  supabase: SupabaseClient,
  options: {
    now?: Date;
    force?: boolean;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<AutoSyncResult> {
  const startedAt = Date.now();
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const force = options.force === true;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (!force && !isWithinSyncHoursKst(now)) {
    return {
      status: 'skipped_outside_hours',
      month: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const { data: config, error: cfgError } = await supabase
    .from('sheet_import_config')
    .select(
      'url, last_imported_month, last_imported_at, auto_sync_enabled, last_content_hash, last_sync_checked_at, last_sync_status, last_sync_error, consecutive_failures, sync_lock_until',
    )
    .eq('id', 1)
    .maybeSingle<SheetSyncConfigRow>();

  if (cfgError) {
    return {
      status: 'error',
      month: null,
      error: `동기화 설정 조회 실패: ${cfgError.message}`,
      durationMs: Date.now() - startedAt,
    };
  }

  if (!force && config?.auto_sync_enabled === false) {
    await supabase
      .from('sheet_import_config')
      .update({
        last_sync_checked_at: nowIso,
        last_sync_status: 'skipped_disabled',
      })
      .eq('id', 1);
    return {
      status: 'skipped_disabled',
      month: config.last_imported_month ?? null,
      durationMs: Date.now() - startedAt,
    };
  }

  if (!config?.url) {
    await supabase
      .from('sheet_import_config')
      .update({
        last_sync_checked_at: nowIso,
        last_sync_status: 'skipped_no_url',
      })
      .eq('id', 1);
    return {
      status: 'skipped_no_url',
      month: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const lock = await acquireSyncLock(supabase, now);
  if (lock.error) {
    return {
      status: 'error',
      month: config.last_imported_month ?? null,
      error: `동기화 잠금 획득 실패: ${lock.error}`,
      durationMs: Date.now() - startedAt,
    };
  }
  if (!lock.acquired) {
    return {
      status: 'skipped_locked',
      month: config.last_imported_month ?? null,
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    const exportUrl = buildCsvExportUrl(config.url);
    const fetchRes = await fetchImpl(exportUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(SHEET_FETCH_TIMEOUT_MS),
    });
    if (!fetchRes.ok) {
      throw new Error(
        `구글 시트를 가져오지 못했습니다. (HTTP ${fetchRes.status}) 링크 공유 권한을 확인하세요.`,
      );
    }

    const disposition = fetchRes.headers.get('content-disposition');
    const csvText = await fetchRes.text();
    const detected = detectSheetPeriod(csvText, disposition);

    // 월 불일치 차단: 자동 동기화는 기존 월과 다른 탭으로 임의 덮어쓰기하지 않음
    if (config.last_imported_month && config.last_imported_month !== detected.month) {
      const mismatchMsg = `저장된 기준 월(${config.last_imported_month})과 시트 탭 월(${detected.month})이 다릅니다. 월 전환은 /admin/import에서 1회 수동 갱신하세요.`;
      await supabase
        .from('sheet_import_config')
        .update({
          last_sync_checked_at: nowIso,
          last_sync_status: 'month_mismatch',
          last_sync_error: mismatchMsg,
          consecutive_failures: (config.consecutive_failures ?? 0) + 1,
          updated_at: nowIso,
        })
        .eq('id', 1);

      return {
        status: 'month_mismatch',
        month: detected.month,
        error: mismatchMsg,
        durationMs: Date.now() - startedAt,
      };
    }

    // SHA-256 해시 비교: 변경 없으면 DB 배정 쓰기 0회로 즉시 종료
    const contentHash = computeSheetContentHash(csvText);
    if (config.last_content_hash && config.last_content_hash === contentHash) {
      await supabase
        .from('sheet_import_config')
        .update({
          last_sync_checked_at: nowIso,
          last_sync_status: 'no_change',
          last_sync_error: null,
          consecutive_failures: 0,
        })
        .eq('id', 1);

      return {
        status: 'no_change',
        month: detected.month,
        durationMs: Date.now() - startedAt,
      };
    }

    // 변경 감지 → 배정 반영
    const result = await importCsvForMonth(supabase, csvText, detected.month);

    await supabase
      .from('sheet_import_config')
      .update({
        last_content_hash: contentHash,
        last_imported_month: detected.month,
        last_imported_at: nowIso,
        last_sync_checked_at: nowIso,
        last_sync_status: 'updated',
        last_sync_error: null,
        consecutive_failures: 0,
        updated_at: nowIso,
      })
      .eq('id', 1);

    return {
      status: 'updated',
      month: result.month,
      assignments: result.assignments,
      branches: result.branches,
      partners: result.partners,
      unmatchedWriters: result.unmatchedWriters,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase
      .from('sheet_import_config')
      .update({
        last_sync_checked_at: nowIso,
        last_sync_status: 'error',
        last_sync_error: message,
        consecutive_failures: (config.consecutive_failures ?? 0) + 1,
        updated_at: nowIso,
      })
      .eq('id', 1);

    return {
      status: 'error',
      month: config.last_imported_month ?? null,
      error: message,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await releaseSyncLock(supabase);
  }
}
