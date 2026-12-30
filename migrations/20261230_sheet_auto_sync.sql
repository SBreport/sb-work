-- 2026-12-30: 구글 시트 10분 자동 갱신(KST 09:00~19:00)용 상태·해시·잠금 컬럼 추가
BEGIN;

ALTER TABLE public.sheet_import_config
  ADD COLUMN IF NOT EXISTS auto_sync_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_content_hash TEXT,
  ADD COLUMN IF NOT EXISTS last_sync_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_sync_status TEXT,
  ADD COLUMN IF NOT EXISTS last_sync_error TEXT,
  ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sync_lock_until TIMESTAMPTZ;

ALTER TABLE public.sheet_import_config
  DROP CONSTRAINT IF EXISTS sheet_import_config_last_sync_status_check;

ALTER TABLE public.sheet_import_config
  ADD CONSTRAINT sheet_import_config_last_sync_status_check
  CHECK (
    last_sync_status IS NULL
    OR last_sync_status IN (
      'updated',
      'no_change',
      'skipped_disabled',
      'skipped_outside_hours',
      'skipped_locked',
      'skipped_no_url',
      'month_mismatch',
      'error'
    )
  );

INSERT INTO public.sheet_import_config (id) VALUES (1) ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
