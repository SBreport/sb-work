import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase-server';
import { runAutoSheetSync } from '@/lib/sheet-sync';

function isValidBearerSecret(authHeader: string | null, secret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice('Bearer '.length);
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** POST: 외부 크론(Cloudflare Workers 등)에서 호출하는 구글 시트 자동 동기화 엔드포인트 */
export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json(
      { error: 'CRON_SECRET 환경변수가 설정되지 않았습니다.' },
      { status: 500 },
    );
  }

  if (!isValidBearerSecret(request.headers.get('authorization'), cronSecret)) {
    return NextResponse.json({ error: '인증에 실패했습니다.' }, { status: 401 });
  }

  let force = false;
  try {
    const text = await request.text();
    if (text.trim()) {
      const body = JSON.parse(text) as { force?: unknown };
      force = body.force === true;
    }
  } catch {
    return NextResponse.json({ error: '요청 JSON 형식이 올바르지 않습니다.' }, { status: 400 });
  }

  const supabase = createServerSupabase();
  const result = await runAutoSheetSync(supabase, { force });

  const payload = {
    status: result.status,
    month: result.month,
    ...(result.assignments !== undefined && { assignments: result.assignments }),
    ...(result.branches !== undefined && { branches: result.branches }),
    ...(result.partners !== undefined && { partners: result.partners }),
    durationMs: result.durationMs,
    ...(result.error && { error: result.error }),
  };

  return NextResponse.json(payload, {
    status: result.status === 'error' ? 500 : 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
