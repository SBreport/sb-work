import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const dir = mkdtempSync(join(tmpdir(), 'sb-sheet-sync-'));
try {
  for (const name of ['csv-import', 'sheet-period', 'sheet-sync']) {
    const source = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8')
      .replaceAll("'./csv-import'", "'./csv-import.cjs'")
      .replaceAll("'./sheet-period'", "'./sheet-period.cjs'");
    writeFileSync(
      join(dir, `${name}.cjs`),
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      }).outputText,
    );
  }

  const require = createRequire(import.meta.url);
  const { computeSheetContentHash, normalizeCsvForHash } = require(join(dir, 'csv-import.cjs'));
  const { isWithinSyncHoursKst, runAutoSheetSync } = require(join(dir, 'sheet-sync.cjs'));

  // 1. KST 09:00 ~ 19:00 경계값 검증 (19:00 정각 포함, 19:01부터 제외)
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T08:59:59+09:00')), false);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T09:00:00+09:00')), true);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T12:30:00+09:00')), true);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T18:59:59+09:00')), true);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T19:00:00+09:00')), true);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T19:00:59+09:00')), true);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T19:01:00+09:00')), false);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T00:00:00+09:00')), false);
  assert.equal(isWithinSyncHoursKst(new Date('2026-12-30T23:59:59+09:00')), false);
  console.log('PASS: KST 09:00~19:00 boundary checks');

  // 2. SHA-256 정규화 해시 일치/불일치 검증
  const header = ['갱신월','갱신일','과목/병원명','지점명','네이버 블로그','비고','블로그 총 수량',
    'SEO 컨텐츠','비고','수량','최적배포','수량','인블','구분','연결','진행여부','패키지'];
  const rowA = ['12월','1일','피부과','테스트지점','김작가','메모',8,'이작가','',5,'박작가',10,0,'직','','','브랜딩'];
  const rowB = ['12월','1일','피부과','테스트지점','김작가','메모',10,'이작가','',5,'박작가',10,0,'직','','','브랜딩'];
  const toCsv = (rows, eol = '\n') => rows.map(r => r.map(v => `"${String(v ?? '')}"`).join(',')).join(eol);

  const csvLf = toCsv([header, rowA], '\n');
  const csvCrlfBomTrailing = `\uFEFF${toCsv([header, rowA], '\r\n')}\r\n\r\n`;
  const csvChanged = toCsv([header, rowB], '\n');

  assert.equal(normalizeCsvForHash(csvLf), normalizeCsvForHash(csvCrlfBomTrailing));
  assert.equal(computeSheetContentHash(csvLf), computeSheetContentHash(csvCrlfBomTrailing));
  assert.notEqual(computeSheetContentHash(csvLf), computeSheetContentHash(csvChanged));
  console.log('PASS: CSV normalization and SHA-256 content hash checks');

  // 3. runAutoSheetSync 상태/잠금/오류격리/월불일치/해시스킵 검증용 인메모리 DB
  const createMockSupabase = (initialConfig) => {
    const state = {
      config: {
        url: 'https://docs.google.com/spreadsheets/d/test-sheet/edit?gid=123',
        last_imported_month: '2026-12',
        last_imported_at: '2026-12-30T00:00:00.000Z',
        auto_sync_enabled: true,
        last_content_hash: null,
        last_sync_checked_at: null,
        last_sync_status: null,
        last_sync_error: null,
        consecutive_failures: 0,
        sync_lock_until: null,
        ...initialConfig,
      },
      rpcCalls: 0,
      branchSelectCalls: 0,
      profileSelectCalls: 0,
    };

    const db = {
      state,
      from(table) {
        let op = 'select';
        let updatePayload = null;
        let orCond = null;
        let inValues = null;

        const builder = {
          select() {
            if (table === 'branches' && op === 'select') state.branchSelectCalls++;
            if (table === 'profiles' && op === 'select') state.profileSelectCalls++;
            return builder;
          },
          update(payload) {
            op = 'update';
            updatePayload = payload;
            return builder;
          },
          insert(payload) {
            op = 'insert';
            updatePayload = payload;
            return builder;
          },
          eq() { return builder; },
          in(_col, vals) { inValues = vals; return builder; },
          or(cond) { orCond = cond; return builder; },
          limit() { return Promise.resolve({ error: null }); },
          maybeSingle() {
            if (table === 'sheet_import_config') {
              return Promise.resolve({ data: { ...state.config }, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
          then(resolve) {
            if (table === 'sheet_import_config' && op === 'update') {
              if (orCond && orCond.includes('sync_lock_until.lt.')) {
                const nowIso = orCond.split('sync_lock_until.lt.')[1];
                const locked = state.config.sync_lock_until && state.config.sync_lock_until >= nowIso;
                if (locked) {
                  resolve({ data: [], error: null });
                  return;
                }
                Object.assign(state.config, updatePayload);
                resolve({ data: [{ id: 1 }], error: null });
                return;
              }
              Object.assign(state.config, updatePayload);
              resolve({ data: [{ id: 1 }], error: null });
              return;
            }
            if (table === 'branches' && op === 'select') {
              const rows = (inValues || []).map(name => ({
                id: `branch-${name}`,
                name,
                category: '피부과',
                product_type: '',
              }));
              resolve({ data: rows, error: null });
              return;
            }
            if (table === 'profiles' && op === 'select') {
              const rows = (inValues || []).map(name => ({ id: `profile-${name}`, name }));
              resolve({ data: rows, error: null });
              return;
            }
            resolve({ data: [], error: null });
          },
        };
        return builder;
      },
      rpc(name) {
        assert.equal(name, 'replace_month_assignments');
        state.rpcCalls++;
        return Promise.resolve({ error: null });
      },
    };
    return db;
  };

  const workTime = new Date('2026-12-30T10:10:00+09:00');
  const offTime = new Date('2026-12-30T19:10:00+09:00');
  const okFetch = (csvText, tabName = '2026.12') => async () => ({
    ok: true,
    status: 200,
    headers: new Headers({
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`업무배정 - ${tabName}.csv`)}`,
    }),
    text: async () => csvText,
  });

  // 3a. 업무시간 외 차단
  {
    const db = createMockSupabase();
    let fetched = false;
    const res = await runAutoSheetSync(db, {
      now: offTime,
      fetchImpl: async () => { fetched = true; throw new Error('should not fetch'); },
    });
    assert.equal(res.status, 'skipped_outside_hours');
    assert.equal(fetched, false);
    assert.equal(db.state.rpcCalls, 0);
  }

  // 3b. 자동 동기화 비활성 시 스킵
  {
    const db = createMockSupabase({ auto_sync_enabled: false });
    const res = await runAutoSheetSync(db, { now: workTime, fetchImpl: okFetch(csvLf) });
    assert.equal(res.status, 'skipped_disabled');
    assert.equal(db.state.config.last_sync_status, 'skipped_disabled');
    assert.equal(db.state.rpcCalls, 0);
  }

  // 3c. 동시 실행 잠금 충돌 시 skipped_locked
  {
    const db = createMockSupabase({ sync_lock_until: '2026-12-30T10:11:00+09:00' });
    const res = await runAutoSheetSync(db, { now: workTime, fetchImpl: okFetch(csvLf) });
    assert.equal(res.status, 'skipped_locked');
    assert.equal(db.state.rpcCalls, 0);
  }

  // 3d. 해시 일치 시 DB 배정 쓰기 0회 (no_change)
  {
    const hash = computeSheetContentHash(csvLf);
    const db = createMockSupabase({ last_content_hash: hash, consecutive_failures: 2, last_sync_error: 'prev err' });
    const res = await runAutoSheetSync(db, { now: workTime, fetchImpl: okFetch(csvCrlfBomTrailing) });
    assert.equal(res.status, 'no_change');
    assert.equal(db.state.rpcCalls, 0);
    assert.equal(db.state.branchSelectCalls, 0);
    assert.equal(db.state.config.consecutive_failures, 0);
    assert.equal(db.state.config.last_sync_error, null);
    assert.equal(db.state.config.sync_lock_until, null);
  }

  // 3e. 해시 불일치 시 배치 조회 + 반영 + 해시 갱신
  {
    const db = createMockSupabase({ last_content_hash: computeSheetContentHash(csvLf) });
    const res = await runAutoSheetSync(db, { now: workTime, fetchImpl: okFetch(csvChanged) });
    assert.equal(res.status, 'updated');
    assert.equal(res.assignments, 1);
    assert.equal(db.state.rpcCalls, 1);
    assert.equal(db.state.branchSelectCalls, 1);
    assert.equal(db.state.profileSelectCalls, 1);
    assert.equal(db.state.config.last_content_hash, computeSheetContentHash(csvChanged));
    assert.equal(db.state.config.sync_lock_until, null);
  }

  // 3f. 월 불일치 시 DB 배정 미변경 + month_mismatch 기록
  {
    const janRow = [...rowA];
    janRow[0] = '1월';
    const db = createMockSupabase({ last_imported_month: '2026-12' });
    const res = await runAutoSheetSync(db, {
      now: workTime,
      fetchImpl: okFetch(toCsv([header, janRow]), '2027.01'),
    });
    assert.equal(res.status, 'month_mismatch');
    assert.equal(db.state.rpcCalls, 0);
    assert.equal(db.state.config.last_sync_status, 'month_mismatch');
    assert.equal(db.state.config.consecutive_failures, 1);
    assert.equal(db.state.config.sync_lock_until, null);
  }

  // 3g. 네트워크/HTTP 오류 시 DB 배정 미변경 + 오류 격리 + 잠금 해제
  {
    const db = createMockSupabase({ consecutive_failures: 1 });
    const res = await runAutoSheetSync(db, {
      now: workTime,
      fetchImpl: async () => ({ ok: false, status: 503, headers: new Headers(), text: async () => '' }),
    });
    assert.equal(res.status, 'error');
    assert.equal(db.state.rpcCalls, 0);
    assert.equal(db.state.config.last_sync_status, 'error');
    assert.equal(db.state.config.consecutive_failures, 2);
    assert.equal(db.state.config.sync_lock_until, null);
  }

  console.log('PASS: auto sync lock, hash skip, batch update, month mismatch guard, and error isolation');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
