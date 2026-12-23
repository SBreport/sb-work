// 병원 사전 설문 점검(v3.1): 문항 수, 조건·반복, 은퇴 문항 보존, 연락처, JSON 복사 모양(sb-survey/1). 가상 병원 자료만 쓴다.
// 실행: node scripts/check-survey.mjs  (Node 23.6+ — .ts를 바로 읽는다)
import assert from 'node:assert/strict';
import {
  SURVEYS, CONTACT_IDS, RETIRED_IDS, visibleItems, missingRequired, pageStates, buildExport, sanitizeAnswers, secretsFilled, accountText, treatmentsOf, consentGiven,
} from '../src/lib/survey.ts';

const ids = kind => SURVEYS[kind].pages.flatMap(p => p.questions.map(q => q.id));
assert.equal(SURVEYS.owner.pages.length, 6);
assert.deepEqual(SURVEYS.owner.pages.map(p => p.title), ['시작', '계정·인계', '병원 정보', '진료와 순위', '자신 있는 진료', '환자와 경쟁']);
assert.equal(ids('owner').length, 32, '원장용: 문항 31(항상 보이는 24 + 조건부 7) + 자료 올리기');
assert.equal(new Set(ids('owner')).size, 32, '원장용 문항 ID 중복');
assert.equal(ids('counsel').length, 12);
assert.equal(new Set([...ids('owner'), ...ids('counsel')]).size, 44, '문항 ID 중복');
for (const gone of [...CONTACT_IDS, ...RETIRED_IDS.filter(id => id !== '7-03')]) assert.ok(!ids('owner').includes(gone), `${gone}은 원장용 화면에 없다`);
assert.deepEqual(CONTACT_IDS, ['2-03', '2-04', '2-06', '2-07', '2-08']);
assert.equal(RETIRED_IDS.length, new Set(RETIRED_IDS).size, '은퇴 문항 ID 중복');
assert.ok(ids('owner').includes('7-03') && RETIRED_IDS.includes('7-03'), '7-03은 현재 문항(3-06 밖 진료)이면서 옛 자신 있는 진료 답도 은퇴로 보존');

// v3 원장용 답(연락처·은퇴 문항 없음)
const owner = {
  '4-01': true,
  '1-05': '필요', '1-06': '블로그',
  '2-01': '기존 운영', '2-02': '2020-01-01', // 조건이 안 맞아 빠져야 한다
  '2-05': '가상과 전문의',
  '2-09': [{ major: '가상과', count: '1', name: '김가상' }, { major: '', count: '', name: '' }],
  '2-10': '없음', '2-10-2': '있음', // 조건이 안 맞아 빠져야 한다
  '2-11': ['대표원장', '김가상', '없는원장'],
  '2-12': '김가상',
  '3-01': ['진료 A', '진료 B', '진료 C', '', ' '],
  '3-01-1': { '진료 A': ['대표원장'], '진료 B': ['지워진 원장', '김가상'] },
  '3-02': { r1: ['진료 A'], r2: ['진료 B', '진료 C'], r3: ['지워진 진료'], unknown: false },
  '3-02-1': true,
  '3-05': { 대표원장: { r1: ['진료 B'], r2: [], r3: [] }, 김가상: { r1: ['진료 A'] } },
  '3-06': ['진료 A'],
  '3-06-1': { '진료 A': '가상 수련' },
  '3-07': { '진료 A': ['전문의 자격', '학회 정회원·임원', '인증받은 장비'], '진료 B': ['수상'] },
  '3-07-1': { '진료 A': '가상 학회', '진료 B': '3-06에 없는 진료라 빠져야 함' },
  '3-08-a': { '진료 A': '가상 방식' },
  '7-03': { '진료 B': '가상 방식 B' },
  '3-11': { '진료 A': '멀어도 찾아오는 분이 많다', '진료 B': '모르겠다', '진료 C': '가까워서 오는 분이 많다' },
  '3-12': [{ name: '가상병원', better: 'b', extra: 'x' }, {}],
  '1-01': { id: 'x', pw: 'y' }, // 계정은 답 JSON에 들어오면 안 된다
};
const clean = sanitizeAnswers('owner', { ...owner, 'hack': 1, '2-03': '작성자가 보낸 연락처는 받지 않는다' });
assert.ok(!('1-01' in clean) && !('hack' in clean) && !('2-03' in clean));

const ctx = { treatments: treatmentsOf(clean) };
assert.deepEqual(ctx.treatments, ['진료 A', '진료 B', '진료 C']);
const filled = secretsFilled({ '1-01': { id: 'a', pw: 'b' }, '1-02': { same: true } });
// 계정 복사: 「블로그와 같음」은 블로그 값, 비밀번호가 빠진 쌍과 빈 칸은 줄을 만들지 않는다
assert.equal(accountText({ '1-01': { id: 'a', pw: 'b' }, '1-02': { same: true }, '1-03': { id: 'only-id' }, '1-04': ' 010-0000-0000 ' }),
  '메인블로그 : a / b\n플레이스 : a / b\n인증 문자 휴대폰 : 010-0000-0000');
assert.equal(accountText({ '1-01': { id: 'a', pw: 'b' }, '1-02': { id: 'p', pw: 'q', same: true }, '1-03': { id: 'i', pw: 'j' } }),
  '메인블로그 : a / b\n플레이스 : p / q\n인스타그램 : i / j');
assert.equal(accountText({}), '');
assert.deepEqual(filled, { '1-01': true, '1-02': true, '1-03': false, '1-04': false });

const items = visibleItems('owner', clean, ctx, filled);
assert.deepEqual(missingRequired(items).map(i => i.q.id), [], '필수가 다 찼는데 빠진 것이 있다(연락처는 필수가 아니다)');
assert.ok(missingRequired(visibleItems('owner', clean, ctx, {})).some(i => i.q.id === '1-01'), '계정 필수 판정');
const instsOf = (list, id) => list.filter(i => i.q.id === id).map(i => i.inst);
assert.deepEqual(instsOf(items, '3-05'), ['대표원장', '김가상'], '원장 둘 이상이면 3-05는 원장마다');
assert.deepEqual(instsOf(items, '3-01-1'), ['진료 A', '진료 B', '진료 C']);
assert.ok(items.some(i => i.q.id === '2-12'));
assert.deepEqual(instsOf(items, '3-07-1'), ['진료 A'], '3-07에서 없음·모름 밖을 고른 자신 있는 진료만');
assert.deepEqual(instsOf(items, '7-03'), ['진료 B', '진료 C'], '7-03은 3-06 밖 진료마다만');
assert.deepEqual(instsOf(items, '3-08-a'), ['진료 A']);
assert.ok(!items.some(i => ['3-05-2', '3-15', '3-10', '3-07-2', '3-08-b', '3-08-c', '3-08-1', '7-02', '2-10-1', '3-15-1'].includes(i.q.id)));
assert.equal(pageStates('owner', items)[0], 'done');
assert.ok(consentGiven('owner', clean) && !consentGiven('counsel', {}));

// 원장이 한 명뿐이면(2-11에서 하나만 고름) 2-12·3-01-1은 숨고 3-05는 한 벌
const one = { ...clean, '2-11': ['대표원장'], '3-05': { r1: ['진료 B'], r2: [], r3: [] } };
const oneItems = visibleItems('owner', one, ctx, filled);
assert.ok(!oneItems.some(i => ['2-12', '3-01-1'].includes(i.q.id)));
assert.deepEqual(instsOf(oneItems, '3-05'), [null]);
assert.deepEqual(missingRequired(oneItems), []);
const bare = visibleItems('owner', { ...clean, '2-09': [], '2-11': undefined }, ctx, filled);
assert.deepEqual(instsOf(bare, '3-05'), [null]);
// 3-07에서 「없음」만 고르면 3-07-1이 안 나온다
assert.deepEqual(instsOf(visibleItems('owner', { ...clean, '3-07': { '진료 A': ['없음'] } }, ctx, filled), '3-07-1'), []);

// 실장용은 자기 5-06 진료 이름으로 답한다 — 원장용이 비어 있어도 혼자 제출할 수 있다
const counsel = {
  '5-00': { name: '가상실장', title: '상담실장', consent: true },
  '5-06': ['진료 A', '진료 B', '', '', ''],
  '3-03': { r1: ['진료 B'], r2: [], r3: [], unknown: false, feel: true },
  '3-04': { unknown: true },
  '3-09': '가까워서',
  '5-02': { '진료 A': '가상병원', '없는 진료': 'x' },
};
const cctx = { treatments: treatmentsOf(counsel, 'counsel') };
assert.deepEqual(cctx.treatments, ['진료 A', '진료 B']);
assert.deepEqual(missingRequired(visibleItems('counsel', counsel, cctx)), [], '실장 단독 제출: 필수가 다 찼다');
assert.ok(missingRequired(visibleItems('counsel', { ...counsel, '5-00': { name: 'a' } }, cctx)).length === 1, '동의 없는 5-00은 미완');
assert.deepEqual(missingRequired(visibleItems('counsel', { ...counsel, '5-06': [] }, { treatments: [] })).map(i => i.q.id), ['5-06'], '5-06이 비면 5-06만 막는다(순위는 모름으로 답함)');
const solo = buildExport({ id: 'b1', name: 'x' }, null, { status: 'submitted', submittedAt: null, answers: counsel });
assert.deepEqual(solo.counsel.answers['5-06'], ['진료 A', '진료 B']);
assert.deepEqual(solo.counsel.answers['3-03'].r1, ['진료 B'], '원장용이 없어도 실장용 순위가 남는다');
assert.deepEqual(solo.owner.answers, {});

const out = buildExport(
  { id: 'b1', name: '가상의원 가상점' },
  { status: 'submitted', submittedAt: '2026-11-27T00:00:00.000Z', answers: clean },
  { status: 'draft', submittedAt: null, answers: counsel },
);
assert.equal(out.schema, 'sb-survey/1');
assert.deepEqual(Object.keys(out), ['schema', 'branch', 'owner', 'counsel']);
assert.equal(out.owner.submittedAt, '2026-11-27T09:00:00+09:00');
assert.equal(out.counsel.status, 'draft');
const oa = out.owner.answers;
assert.deepEqual(oa['3-01'], ['진료 A', '진료 B', '진료 C']);
assert.deepEqual(oa['3-01-1'], { '진료 A': ['대표원장'], '진료 B': ['김가상'] });
assert.deepEqual(oa['3-02'], { r1: ['진료 A'], r2: ['진료 B', '진료 C'], r3: [], unknown: false });
assert.equal(oa['3-02-1'], true);
assert.deepEqual(oa['3-06'], ['진료 A']);
assert.deepEqual(oa['3-07'], { '진료 A': ['전문의 자격', '학회 정회원·임원', '인증받은 장비'] });
assert.deepEqual(oa['3-07-1'], { '진료 A': '가상 학회' });
assert.deepEqual(oa['3-08-a'], { '진료 A': '가상 방식' });
assert.deepEqual(oa['7-03'], { '진료 B': '가상 방식 B' }, '현재 7-03은 3-06 밖 진료만(옛 자신 있는 진료 답은 v2.7 답에만)');
assert.deepEqual(oa['3-11'], owner['3-11']);
assert.deepEqual(oa['3-12'], [{ name: '가상병원', better: 'b' }]);
assert.deepEqual(oa['2-11'], ['대표원장', '김가상']);
assert.equal(oa['2-12'], '김가상');
assert.deepEqual(Object.keys(oa['3-05']), ['대표원장', '김가상']);
for (const gone of ['2-02', '2-10-2', '1-01', '1-02', '1-03', '1-04', ...CONTACT_IDS]) assert.ok(!(gone in oa), `${gone}은 빠져야 한다`);
assert.equal(oa['1-05'], '필요');
assert.deepEqual(out.counsel.answers['5-00'], { name: '가상실장', title: '상담실장', consent: true });
assert.deepEqual(out.counsel.answers['3-03'], { r1: ['진료 B'], r2: [], r3: [], unknown: false, feel: true });
assert.deepEqual(out.counsel.answers['5-06'], ['진료 A', '진료 B']);
assert.deepEqual(out.counsel.answers['5-02'], { '진료 A': '가상병원' });

// ── v2.7 → v3.1 하위 호환: 뺀 문항·연락처의 저장값은 지워지지 않고 JSON에 그대로 나온다 ──
const v27 = {
  ...owner,
  '2-03': '가상원장', '2-04': '010-0000-0000', '2-06': '가상실장', '2-07': '010-0000-0001', '2-08': 'a@example.test',
  '2-10': '있음', '2-10-1': { value: '가상동', unknown: false },
  '3-05-2': '진료 A',
  '7-03': { '진료 B': '가상 방식 B', '진료 A': '자신 있는 진료의 옛 7-03(은퇴 보존)' },
  '3-15': [{ type: '유형1', revenueRank: '1', wantRank: '2' }, {}], '3-15-1': '유형1', '3-10': '가상 환자',
  '3-07-2': { '진료 A': '가상 장비' }, '3-08-b': { '진료 A': '가상 방법' }, '3-08-c': { '진료 A': '빠듯함' }, '3-08-1': '지킴',
  '7-02': { '진료 A': '가상 검사', '진료 B': '가상 검사 B', '없는 진료': '3-01에 없어 빠져야 함' },
  '7-01': { '진료 A': '고민' }, '7-04': { '진료 A': '회복', '진료 C': '자신 있는 진료가 아니라 빠져야 함' },
  '6-02': { 대표원장: '철학' }, '6-05': { 김가상: '꼼꼼' },
  '8-06': { level: '높은 편', reason: '이유' }, '8-07': { r1: ['진료 A'], r2: [], r3: [], unknown: false },
  '9-07': { m3: '10', y3: '50' }, '9-06': '월 300', '9-14': '원장 확인',
  '3-12': [{ name: '가상병원', reason: 'r', better: 'b', worse: 'w', extra: 'x' }, {}],
};
const kept = sanitizeAnswers('owner', v27);
for (const id of ['2-10-1', '3-05-2', '3-15', '3-15-1', '3-10', '3-07-2', '3-08-b', '3-08-c', '3-08-1', '7-02', '7-03', '7-01', '7-04', '6-02', '6-05', '8-06', '8-07', '9-07', '9-06', '9-14']) {
  assert.deepEqual(kept[id], v27[id], `${id}: 이어 쓰며 저장해도 옛 답이 남는다`);
}
assert.ok(!('2-03' in kept) && !('1-01' in kept), '연락처·계정은 작성자 저장에서 받지 않는다');
const v27Items = visibleItems('owner', kept, ctx, filled);
assert.deepEqual(missingRequired(v27Items), [], '은퇴 문항은 필수 검사에 영향 없다');
assert.deepEqual(pageStates('owner', v27Items), pageStates('owner', visibleItems('owner', clean, ctx, filled)), '은퇴 문항은 진행 상태에 영향 없다');
// 은퇴 문항만 있는 답은 어느 페이지도 「쓰는 중」으로 만들지 않는다
const retiredOnly = { '3-01': ['진료 A'], '3-10': 'x', '8-06': { level: '높은 편' }, '9-14': 'y' };
assert.deepEqual(pageStates('owner', visibleItems('owner', retiredOnly, { treatments: ['진료 A'] }, {})).slice(3), ['partial', 'empty', 'empty']);

const exp = buildExport({ id: 'b1', name: 'x' }, { status: 'submitted', submittedAt: null, answers: { ...v27, ...kept, '2-03': v27['2-03'], '2-04': v27['2-04'], '2-06': v27['2-06'], '2-07': v27['2-07'], '2-08': v27['2-08'] } }, null).owner.answers;
for (const k of CONTACT_IDS) assert.equal(exp[k], v27[k], `연락처 ${k}는 owner.answers에 그 키로 나온다`);
assert.deepEqual(exp['2-10-1'], { value: '가상동' });
assert.equal(exp['3-05-2'], '진료 A');
assert.deepEqual(exp['3-15'], [{ type: '유형1', revenueRank: '1', wantRank: '2' }]);
assert.deepEqual(exp['3-07-2'], { '진료 A': '가상 장비' });
assert.deepEqual(exp['7-02'], { '진료 A': '가상 검사', '진료 B': '가상 검사 B' }, '7-02는 3-01 진료만');
assert.deepEqual(exp['7-04'], { '진료 A': '회복' });
assert.deepEqual(exp['7-03'], { '진료 B': '가상 방식 B', '진료 A': '자신 있는 진료의 옛 7-03(은퇴 보존)' }, '7-03: 현재(3-06 밖) + 옛 자신 있는 진료 답');
assert.deepEqual(exp['6-02'], { 대표원장: '철학' });
assert.deepEqual(exp['8-06'], { level: '높은 편', reason: '이유' });
assert.deepEqual(exp['8-07'], { r1: ['진료 A'], r2: [], r3: [], unknown: false });
assert.deepEqual(exp['9-07'], { m3: '10', y3: '50' });
assert.equal(exp['9-14'], '원장 확인');
assert.deepEqual(exp['3-12'], [{ name: '가상병원', reason: 'r', better: 'b', worse: 'w' }], '3-12의 옛 두 칸(reason·worse)도 남는다');
assert.ok(!('1-01' in exp) && !('2-12' in buildExport({ id: 'b', name: 'x' }, { status: 'draft', submittedAt: null, answers: one }, null).owner.answers), '계정은 JSON에 없고, 원장 한 명이면 2-12도 없다');

const solo305 = { '2-09': [{ major: '가상과', count: '1', name: '김가상' }], '2-11': ['대표원장'], '3-01': ['진료 A', '진료 B'],
  '3-05': { 대표원장: { r1: ['진료 A'], r2: ['진료 B'], r3: [], unknown: false } } };
assert.deepEqual(buildExport({ id: 'b2', name: 'x' }, { status: 'submitted', submittedAt: null, answers: sanitizeAnswers('owner', solo305) }, null).owner.answers['3-05'],
  { r1: ['진료 A'], r2: ['진료 B'], r3: [], unknown: false }, 'v2.7에서 원장 한 명인데 원장별로 저장한 3-05도 한 벌로 나온다');

const none = buildExport({ id: 'b1', name: 'x' }, null, null);
assert.equal(none.counsel.status, 'none');
console.log('survey check OK');
