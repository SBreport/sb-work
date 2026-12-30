interface Env {
  TARGET_URL: string;
  CRON_SECRET: string;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    if (!env.TARGET_URL || !env.CRON_SECRET) {
      console.error('[sheet-sync-cron] TARGET_URL 또는 CRON_SECRET이 설정되지 않았습니다.');
      return;
    }

    const baseUrl = env.TARGET_URL.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/api/cron/sync-sheet`;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.CRON_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(25_000),
      });

      const body = await res.json().catch(() => ({})) as {
        status?: string;
        month?: string | null;
        assignments?: number;
        durationMs?: number;
        error?: string;
      };

      console.log(
        JSON.stringify({
          cron: controller.cron,
          httpStatus: res.status,
          status: body.status ?? 'unknown',
          month: body.month ?? null,
          assignments: body.assignments ?? null,
          durationMs: body.durationMs ?? null,
          ...(body.error ? { error: body.error } : {}),
        }),
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          cron: controller.cron,
          status: 'fetch_error',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  },
};
