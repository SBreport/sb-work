// 실행: node scripts/check-survey-status.mjs — 외부 DB 없이 실제 PATCH 핸들러를 검증한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

let role, link, answer, writes, saveError;
class Response {
  static json(body, options = {}) { return Object.assign(new Response(), { body, status: options.status ?? 200 }); }
}
const db = { from(table) {
  return {
    select() { return this; },
    eq() { return this; },
    async maybeSingle() { return { data: link, error: null }; },
    async upsert(value) {
      if (saveError) return { error: { message: 'save failed' } };
      writes.push([table, value]);
      answer = { ...answer, ...value };
      return { error: null };
    },
    update(value) {
      return { async eq() {
        writes.push([table, value]);
        link = { ...link, ...value };
        return { error: null };
      } };
    },
  };
} };
const exports = {};
const source = readFileSync(new URL('../src/app/api/surveys/route.ts', import.meta.url), 'utf8');
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
  exports,
  require(name) {
    if (name === 'next/server') return { NextResponse: Response };
    if (name === '@/lib/auth-guard') return {
      requireStaff: async () => ({ userId: 'test' }),
      requireAdminOnly: async () => role === 'admin' ? { userId: 'test' } : Response.json({}, { status: 403 }),
    };
    if (name === '@/lib/supabase-server') return { createServerSupabase: () => db };
    return {};
  },
});
const reset = (status = 'draft') => {
  role = 'admin'; link = { status }; writes = []; saveError = false;
  answer = { answers: { sample: '보존할 답' }, consent_at: 'consent', saved_at: 'saved', submitted_at: null };
};
const patch = status => exports.PATCH({ json: async () => ({ linkId: 'test', action: 'status', status }) });
for (const from of ['none', 'draft', 'submitted']) {
  for (const to of ['none', 'draft', 'submitted']) {
    reset(from);
    assert.equal((await patch(to)).status, 200);
    assert.equal(link.status, to);
    assert.deepEqual(answer.answers, { sample: '보존할 답' });
    assert.equal(answer.consent_at, 'consent');
    assert.equal(answer.saved_at, 'saved');
    if (from === to) assert.equal(writes.length, 0);
    else if (to === 'submitted') assert.ok(Number.isFinite(Date.parse(answer.submitted_at)));
    else assert.equal(answer.submitted_at, null);
  }
}
for (const otherRole of ['editor', 'employee']) {
  reset(); role = otherRole;
  assert.equal((await patch('submitted')).status, 403);
  assert.equal(writes.length, 0);
}
reset();
assert.equal((await patch('invalid')).status, 400);
assert.equal(writes.length, 0);
reset(); link = null;
assert.equal((await patch('submitted')).status, 404);
reset(); saveError = true;
assert.equal((await patch('submitted')).status, 500);
assert.equal(link.status, 'draft');
assert.equal(writes.length, 0);
console.log('survey status check OK: transitions, permissions, answer preservation, validation, save failure');
