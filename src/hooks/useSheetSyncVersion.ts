'use client';

import { useEffect, useRef, useState } from 'react';
import { authFetch } from '@/lib/api-client';

export interface SheetSyncVersionInfo {
  lastImportedAt: string | null;
  lastImportedMonth: string | null;
  autoSyncEnabled: boolean;
}

interface UseSheetSyncVersionOptions {
  onNewVersion?: (info: SheetSyncVersionInfo) => void;
  enabled?: boolean;
  intervalMs?: number;
}

export function formatSyncTimeShort(isoStr: string | null): string | null {
  if (!isoStr) return null;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function useSheetSyncVersion({
  onNewVersion,
  enabled = true,
  intervalMs = 60_000,
}: UseSheetSyncVersionOptions = {}): SheetSyncVersionInfo {
  const [info, setInfo] = useState<SheetSyncVersionInfo>({
    lastImportedAt: null,
    lastImportedMonth: null,
    autoSyncEnabled: false,
  });

  const onNewVersionRef = useRef(onNewVersion);
  const baselineRef = useRef<string | null | undefined>(undefined);
  const lastCheckedAtRef = useRef<number>(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    onNewVersionRef.current = onNewVersion;
  }, [onNewVersion]);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;

    const checkVersion = async () => {
      if (cancelled || inFlightRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

      inFlightRef.current = true;
      lastCheckedAtRef.current = Date.now();
      try {
        const res = await authFetch('/api/sheet-sync-status', { cache: 'no-store' });
        if (!res.ok || cancelled) return;

        const data = await res.json() as {
          last_imported_at?: string | null;
          last_imported_month?: string | null;
          auto_sync_enabled?: boolean;
        };

        if (cancelled) return;

        const nextInfo: SheetSyncVersionInfo = {
          lastImportedAt: data.last_imported_at ?? null,
          lastImportedMonth: data.last_imported_month ?? null,
          autoSyncEnabled: Boolean(data.auto_sync_enabled),
        };
        setInfo(nextInfo);

        const prevBaseline = baselineRef.current;
        if (prevBaseline === undefined) {
          baselineRef.current = nextInfo.lastImportedAt;
          return;
        }

        if (nextInfo.lastImportedAt) {
          const prevMs = prevBaseline ? Date.parse(prevBaseline) : -Infinity;
          const nextMs = Date.parse(nextInfo.lastImportedAt);
          if (!Number.isNaN(nextMs) && nextMs > prevMs) {
            baselineRef.current = nextInfo.lastImportedAt;
            onNewVersionRef.current?.(nextInfo);
          }
        }
      } catch {
        // 일시적 네트워크 오류는 다음 주기에 재시도
      } finally {
        inFlightRef.current = false;
      }
    };

    checkVersion();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkVersion();
      }
    }, intervalMs);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheckedAtRef.current >= intervalMs) {
        checkVersion();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, intervalMs]);

  return info;
}
