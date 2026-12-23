'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy, ExternalLink } from 'lucide-react';
import { authFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import Spinner from '@/components/Spinner';
import { CONTACTS, SURVEYS, accountText, formatValue, treatmentsOf, valueOf, visibleItems, type Answers, type Kind } from '@/lib/survey';

// 병원 사전 설문 — 직원 화면(admin·editor·employee). 링크 생성·복사, 병원 단위 목록, 응답 열람, JSON 복사.
// 사이드바 공통 메뉴 「설문」. 프리랜서·협력사는 공지사항으로 돌려보낸다(API도 requireStaff로 막는다).

interface Link {
  id: string; branch_id: string; kind: Kind; token: string; nas_url: string | null;
  expires_at: string; status: 'none' | 'draft' | 'submitted';
}
interface ListData {
  branches: { id: string; name: string; status: string }[];
  links: Link[];
  times: { link_id: string; saved_at: string | null; submitted_at: string | null }[];
}
interface Side { link: Link; status: Link['status']; submittedAt: string | null; savedAt: string | null; consentAt: string | null; answers: Answers }
interface Detail { branch: { id: string; name: string }; owner: Side | null; counsel: Side | null; export: unknown }

const KIND_LABEL: Record<Kind, string> = { owner: '원장용', counsel: '실장용' };
const STATUS_LABEL = { none: '작성 전', draft: '임시 저장', submitted: '완료' } as const;
const STATUS_STYLE = { none: 'bg-gray-100 text-gray-600', draft: 'bg-amber-50 text-amber-700', submitted: 'bg-green-50 text-green-700' } as const;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ko-KR') : '');
const expired = (l: Link) => new Date(l.expires_at).getTime() < Date.now();
const BTN = 'rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-40';
const INPUT = 'rounded-lg border border-gray-300 px-3 py-2 text-sm';

/** 연락처 5칸(원장용 링크에 저장). 원장용 화면에는 없고 관리자만 적는다 — key가 바뀌면(저장 뒤 새로 불러오면) 칸도 새로 채운다 */
function ContactsEditor({ answers, onSave }: { answers: Answers; onSave: (c: Record<string, string>) => Promise<boolean> }) {
  const saved = Object.fromEntries(CONTACTS.map(c => [c.id, typeof answers[c.id] === 'string' ? (answers[c.id] as string) : '']));
  const [draft, setDraft] = useState<Record<string, string>>(saved);
  const changed = CONTACTS.some(c => draft[c.id] !== saved[c.id]);
  return (
    <section className="rounded-lg border border-gray-200 p-3">
      <h3 className="mb-2 text-sm font-semibold text-gray-700">연락처 (관리자 입력)</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        {CONTACTS.map(c => (
          <label key={c.id} className="text-xs text-gray-500">
            {c.id} · {c.label}
            <input className={`${INPUT} mt-1 w-full`} type={c.type === 'tel' ? 'tel' : c.type === 'email' ? 'email' : 'text'} autoComplete="off"
              value={draft[c.id]} onChange={e => setDraft({ ...draft, [c.id]: e.target.value })} />
          </label>
        ))}
      </div>
      <button type="button" className={`${BTN} mt-2`} disabled={!changed} onClick={() => { void onSave(draft); }}>연락처 저장</button>
    </section>
  );
}

export default function AdminSurveysPage() {
  const { profile, loading } = useAuth();
  const router = useRouter();
  const isStaff = !!profile && ['admin', 'editor', 'employee'].includes(profile.role);
  useEffect(() => { if (!loading && profile && !isStaff) router.replace('/notices'); }, [loading, profile, isStaff, router]);
  const [list, setList] = useState<ListData | null>(null);
  const [branchId, setBranchId] = useState('');
  const [branchQuery, setBranchQuery] = useState('');
  const [nasUrl, setNasUrl] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [secrets, setSecrets] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState('');
  const [opening, setOpening] = useState(''); // 응답 보기를 누른 병원 이름 — 답이 오기 전에 창부터 띄운다
  const [nasEdit, setNasEdit] = useState<{ id: string; value: string } | null>(null); // 지금 NAS 주소를 고치는 원장용 링크
  const [listQuery, setListQuery] = useState(''); // 이미 링크를 만든 지점을 목록에서 찾는 검색어
  const [picked, setPicked] = useState<string[]>([]); // 목록에서 고른 병원(삭제용, admin만)
  const [changingStatus, setChangingStatus] = useState(false);
  const [copyingBranch, setCopyingBranch] = useState('');

  const call = useCallback(async (url: string, init?: RequestInit) => {
    const res = await authFetch(url, init?.body ? { ...init, headers: { 'Content-Type': 'application/json' } } : init);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setMessage(json.error || '요청이 실패했습니다.'); return null; }
    return json;
  }, []);

  const loadList = useCallback(async () => {
    const json = await call('/api/surveys');
    if (json) setList(json);
  }, [call]);

  const openDetail = useCallback(async (id: string, name = '') => {
    setSecrets(null);
    setOpening(name);
    const json = await call(`/api/surveys?branch=${id}`);
    setOpening('');
    if (json) setDetail(json);
  }, [call]);

  useEffect(() => {
    authFetch('/api/surveys')
      .then(async res => (res.ok ? setList(await res.json()) : setMessage((await res.json().catch(() => ({}))).error || '목록을 불러오지 못했습니다.')))
      .catch(() => setMessage('목록을 불러오지 못했습니다.'));
  }, []);

  const detailOpen = !!detail;
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(() => {
    if (!detailOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetail(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailOpen]);

  const copy = async (text: string, what: string) => {
    setMessage(''); // 실패했는데 이전 「복사했습니다」가 남으면 다른 링크를 붙여 보내게 된다
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`${what} 복사했습니다.`);
    } catch {
      setMessage(`${what} 복사하지 못했습니다. 이 창을 한 번 누른 뒤 다시 시도해 주세요.`);
    }
  };

  const create = async () => {
    setMessage('');
    if (await call('/api/surveys', { method: 'POST', body: JSON.stringify({ branchId, nasUrl }) })) {
      setMessage('원장용·실장용 링크를 만들었습니다. 아래 목록에서 복사하세요.');
      setNasUrl('');
      setBranchId('');
      setBranchQuery('');
      await loadList();
    }
  };

  const patch = async (body: object) => {
    setMessage('');
    if (!await call('/api/surveys', { method: 'PATCH', body: JSON.stringify(body) })) return false;
    await Promise.all([loadList(), detail ? openDetail(detail.branch.id) : null]);
    return true;
  };

  const changeStatus = async (link: Link, status: Link['status']) => {
    setChangingStatus(true);
    try {
      if (await patch({ linkId: link.id, action: 'status', status })) setMessage('단계를 변경했습니다.');
    } catch {
      setMessage('단계를 변경하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setChangingStatus(false);
    }
  };

  const copyAnswers = async (id: string) => {
    setCopyingBranch(id);
    setMessage('');
    try {
      const json: Detail | null = await call(`/api/surveys?branch=${id}`);
      if (!json) return;
      if (json.owner?.status !== 'submitted' || json.counsel?.status !== 'submitted') {
        setMessage('원장용·실장용 답변이 모두 완료되면 복사할 수 있습니다.');
        await loadList();
        return;
      }
      await copy(JSON.stringify(json.export, null, 2), '답변 JSON을');
    } catch {
      setMessage('답변을 불러오지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setCopyingBranch('');
    }
  };

  // NAS 주소는 누른 자리에서 바로 고친다(목록 줄·응답 보기 양쪽에서 쓴다). 비우고 저장하면 주소가 지워진다
  const nasEditor = (l: Link) => {
    if (nasEdit?.id !== l.id) {
      return (
        <button type="button" className={BTN} onClick={() => setNasEdit({ id: l.id, value: l.nas_url ?? '' })}>
          NAS 링크 {l.nas_url ? '수정' : '삽입'}
        </button>
      );
    }
    const save = async () => { if (await patch({ linkId: l.id, action: 'nas', nasUrl: nasEdit.value })) setNasEdit(null); };
    return (
      <span className="inline-flex items-center gap-1 align-middle">
        <input className={`${INPUT} w-64 py-1.5`} type="url" placeholder="https:// (비우면 지움)" aria-label="NAS 업로드 주소" autoFocus
          value={nasEdit.value} onChange={e => setNasEdit({ id: l.id, value: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') { e.stopPropagation(); setNasEdit(null); } }} />
        <button type="button" className={BTN} onClick={save}>저장</button>
        <button type="button" className={BTN} onClick={() => setNasEdit(null)}>취소</button>
      </span>
    );
  };

  const remove = async () => {
    if (!detail || !window.confirm(`${detail.branch.name}의 설문 링크·답·계정 정보를 모두 지웁니다. 되돌릴 수 없습니다. 지울까요?`)) return;
    if (await call(`/api/surveys?branch=${detail.branch.id}`, { method: 'DELETE' })) {
      setPicked(picked.filter(x => x !== detail.branch.id));
      setDetail(null);
      setMessage('지웠습니다.');
      await loadList();
    }
  };

  const removePicked = async (names: string[]) => {
    if (!window.confirm(`${names.join(', ')} — ${picked.length}곳의 설문 링크·답·계정 정보를 모두 지웁니다. 되돌릴 수 없습니다. 지울까요?`)) return;
    let done = 0;
    for (const id of picked) {
      if (!(await call(`/api/surveys?branch=${id}`, { method: 'DELETE' }))) break; // 실패하면 멈춘다 — 오류 문구는 call이 띄웠다
      done += 1;
    }
    if (detail && picked.includes(detail.branch.id)) setDetail(null);
    if (done === picked.length) setMessage(`${done}곳을 지웠습니다.`);
    setPicked([]);
    await loadList();
  };

  if (!list) return <div className="p-6">{message ? <p className="text-sm text-red-600">{message}</p> : <Spinner />}</div>;

  const byBranch = new Map<string, Partial<Record<Kind, Link>>>();
  for (const l of list.links) byBranch.set(l.branch_id, { ...byBranch.get(l.branch_id), [l.kind]: l });
  const nameOf = (id: string) => list.branches.find(b => b.id === id)?.name ?? '(지워진 지점)';
  const timeOf = (l: Link) => list.times.find(t => t.link_id === l.id);
  const isAdminOnly = profile?.role === 'admin'; // 삭제 API(requireAdminOnly)와 같은 기준
  const lq = listQuery.trim().toLowerCase();
  const rows = [...byBranch.entries()].filter(([id]) => nameOf(id).toLowerCase().includes(lq));
  const allIds = rows.map(([id]) => id);
  const url = (l: Link) => `${window.location.origin}/survey/${l.token}`;
  // 설문 요청 카톡 — 문구 원본은 sb-marketing-system 「12 카톡문구」의 `설문요청`. 그쪽을 고치면 여기도 같이 고친다.
  const kakao = (branch: string, owner: Link, counsel: Link) => [
    `원장님, 안녕하세요. ${branch} 마케팅을 맡게 된 ${profile?.name ?? ''}입니다.`,
    '본격적으로 시작하기 전에 병원을 정확히 이해하려고 사전 설문을 부탁드립니다. 링크는 두 개입니다.',
    `· 원장님: ${url(owner)}\n· 상담실장님: ${url(counsel)}${owner.nas_url ? `\n· 사진 업로드 링크: ${owner.nas_url}` : ''}`,
    "두 설문은 따로 쓰시면 되고 순서는 상관없습니다. 설문은 한 번에 다 쓰지 않으셔도 됩니다. 적는 대로 저장되고 같은 링크로 이어서 쓰실 수 있습니다. 모르시는 칸은 '모름'을 골라 주세요.",
    '확인 부탁드립니다. 감사합니다 :)',
  ].join('\n\n');

  const statusControl = (l: Link) => isAdminOnly ? (
    <select aria-label={`${nameOf(l.branch_id)} ${KIND_LABEL[l.kind]} 단계`} value={l.status} disabled={changingStatus}
      className={`rounded border border-gray-200 px-2 py-0.5 text-xs ${STATUS_STYLE[l.status]}`}
      onChange={e => { void changeStatus(l, e.target.value as Link['status']); }}>
      {Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  ) : <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[l.status]}`}>{STATUS_LABEL[l.status]}</span>;

  const linkCell = (l: Link | undefined) => {
    if (!l) return <td className="px-3 py-2 text-sm text-gray-400">없음</td>;
    const t = timeOf(l);
    return (
      <td className="px-3 py-2 text-sm">
        {statusControl(l)}
        <span className="ml-2 text-xs text-gray-500">
          {l.status === 'submitted' ? `${day(t?.submitted_at ?? null)} 제출` : expired(l) ? '기간 지남' : `~${day(l.expires_at)}`}
        </span>
        <span className="ml-2 inline-flex items-center gap-1 align-middle">
          <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-blue-600 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            title="링크 복사" aria-label={`${KIND_LABEL[l.kind]} 링크 복사`} onClick={() => copy(url(l), `${KIND_LABEL[l.kind]} 링크를`)}>
            <Copy size={16} aria-hidden="true" />
          </button>
          <a className="inline-flex h-8 w-8 items-center justify-center rounded-md text-blue-600 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            title="링크 바로가기 (새 탭)" aria-label={`${KIND_LABEL[l.kind]} 링크 바로가기 (새 탭)`}
            href={`/survey/${l.token}`} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} aria-hidden="true" />
          </a>
        </span>
      </td>
    );
  };

  const sideView = (kind: Kind, side: Side | null, ctx: { treatments: string[] }) => {
    if (!side) return null;
    const items = visibleItems(kind, side.answers, ctx).filter(it => !it.q.secret && it.answered);
    return (
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-bold text-gray-900">{KIND_LABEL[kind]}</h3>
          {statusControl(side.link)}
          <span className="text-xs text-gray-500">
            {side.submittedAt ? `제출 ${day(side.submittedAt)}` : side.savedAt ? `저장 ${day(side.savedAt)}` : ''}
            {side.consentAt ? ` · 동의 ${day(side.consentAt)}` : ''} · 만료 {day(side.link.expires_at)}
          </span>
          {(side.status === 'submitted' || expired(side.link)) && (
            <button type="button" className={BTN} onClick={() => patch({ linkId: side.link.id, action: 'reopen' })}>
              {side.status === 'submitted' ? '수정 허용' : '기간 30일 늘리기'}
            </button>
          )}
          {kind === 'owner' && nasEditor(side.link)}
        </div>
        {!items.length && <p className="text-sm text-gray-500">아직 적은 답이 없습니다.</p>}
        {SURVEYS[kind].pages.map((p, i) => {
          const mine = items.filter(it => it.page === i);
          if (!mine.length) return null;
          return (
            <div key={p.title} className="rounded-lg border border-gray-200 p-3">
              <h4 className="mb-2 text-sm font-semibold text-gray-700">{p.title}</h4>
              <dl className="space-y-2">
                {mine.map(it => (
                  <div key={`${it.q.id}:${it.inst ?? ''}`}>
                    <dt className="text-xs text-gray-500">{it.q.id} · {it.q.label}{it.inst ? ` — ${it.inst}` : ''}</dt>
                    <dd className="whitespace-pre-wrap text-sm text-gray-900">{formatValue(valueOf(it.q, side.answers, it.inst))}</dd>
                  </div>
                ))}
              </dl>
            </div>
          );
        })}
      </section>
    );
  };

  return (
    <div className="space-y-6 p-6">
      <h1 className="text-xl font-bold text-gray-900">병원 사전 설문</h1>
      {message && (
        // 알림은 화면 아래에 떠서 5초 뒤 사라진다(누르면 바로 닫힘) — 목록을 밀어내지 않는다. 응답 보기 창보다 위에 뜬다
        <button type="button" role="status" onClick={() => setMessage('')}
          className="fixed bottom-6 left-1/2 z-[60] max-w-[90vw] -translate-x-1/2 rounded-lg bg-gray-900 px-4 py-2.5 text-sm text-white shadow-lg">
          {message}
        </button>
      )}

      <section className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4">
        <label className="relative text-sm text-gray-700">
          <span className="mb-1 block text-xs text-gray-500">지점</span>
          <input className={`${INPUT} w-64`} type="search" placeholder="지점 이름 일부를 입력" autoComplete="off" value={branchQuery}
            onChange={e => { setBranchQuery(e.target.value); setBranchId(''); }} />
          {/* 후보는 입력 칸 아래에 띄운다(자리를 차지하지 않아 틀이 안 움직임). 고르기 전에만 보여 준다 — 이름 일부가 들어 있는 지점(해지·이미 링크 있는 지점 제외) */}
          {branchQuery.trim() && !branchId && (() => {
            const q = branchQuery.trim().toLowerCase();
            const hits = list.branches.filter(b => b.status !== 'terminated' && !byBranch.has(b.id) && b.name.toLowerCase().includes(q));
            return hits.length ? (
              <ul className="absolute left-0 top-full z-20 mt-1 max-h-56 w-64 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-lg">
                {hits.slice(0, 20).map(b => (
                  <li key={b.id}>
                    <button type="button" className="block w-full px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50"
                      onClick={() => { setBranchId(b.id); setBranchQuery(b.name); }}>{b.name}</button>
                  </li>
                ))}
              </ul>
            ) : <p className="absolute left-0 top-full z-20 mt-1 w-64 rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-500 shadow-lg">맞는 지점이 없습니다. 이미 링크를 만든 지점은 아래 목록에 있습니다.</p>;
          })()}
        </label>
        <label className="min-w-64 flex-1 text-sm text-gray-700">
          <span className="mb-1 block text-xs text-gray-500">NAS 업로드 주소 (선택 — https:// 로 시작. 비우면 「자료 올리기」 버튼이 숨는다)</span>
          <input className={`${INPUT} w-full`} type="url" placeholder="https://" value={nasUrl} onChange={e => setNasUrl(e.target.value)} />
        </label>
        <button type="button" disabled={!branchId} onClick={create} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
          링크 만들기
        </button>
      </section>

      <section className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center gap-3 border-b border-gray-200 px-3 py-2">
          <input className={`${INPUT} w-64 py-1.5`} type="search" placeholder="등록된 지점 검색" aria-label="등록된 지점 검색"
            value={listQuery} onChange={e => setListQuery(e.target.value)} />
          <span className="text-xs text-gray-500">{lq ? `${rows.length} / ${byBranch.size}곳` : `${byBranch.size}곳`}</span>
        </div>
        {isAdminOnly && picked.length > 0 && (
          <div className="flex items-center gap-3 border-b border-gray-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            <span>{picked.length}곳 선택</span>
            <button type="button" className={`${BTN} text-red-600`} onClick={() => removePicked(picked.map(nameOf))}>선택 삭제</button>
            <button type="button" className={BTN} onClick={() => setPicked([])}>선택 풀기</button>
          </div>
        )}
        <table className="w-full">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs text-gray-500">
              {isAdminOnly && (
                <th className="w-8 px-3 py-2">
                  <input type="checkbox" aria-label="모두 선택" checked={allIds.length > 0 && picked.length === allIds.length}
                    onChange={e => setPicked(e.target.checked ? allIds : [])} />
                </th>
              )}
              <th className="px-3 py-2">병원(지점)</th><th className="px-3 py-2">원장용</th><th className="px-3 py-2">실장용</th><th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map(([id, pair]) => (
              <tr key={id} className="border-b border-gray-100">
                {isAdminOnly && (
                  <td className="px-3 py-2">
                    <input type="checkbox" aria-label={`${nameOf(id)} 선택`} checked={picked.includes(id)}
                      onChange={e => setPicked(e.target.checked ? [...picked, id] : picked.filter(x => x !== id))} />
                  </td>
                )}
                <td className="px-3 py-2 text-sm font-medium text-gray-900">{nameOf(id)}</td>
                {linkCell(pair.owner)}
                {linkCell(pair.counsel)}
                <td className="space-x-2 whitespace-nowrap px-3 py-2 text-right">
                  <button type="button" className={BTN}
                    disabled={pair.owner?.status !== 'submitted' || pair.counsel?.status !== 'submitted' || !!copyingBranch}
                    title="원장용·실장용 답변이 모두 완료되면 복사할 수 있습니다."
                    onClick={() => { void copyAnswers(id); }}>
                    {copyingBranch === id ? '불러오는 중…' : '답변 복사(JSON)'}
                  </button>
                  {pair.owner && pair.counsel && (
                    <button type="button" className={BTN} onClick={() => copy(kakao(nameOf(id), pair.owner!, pair.counsel!), '카톡 문구를')}>카톡 문구 복사</button>
                  )}
                  {pair.owner && nasEditor(pair.owner)}
                  <button type="button" className={BTN} onClick={() => openDetail(id, nameOf(id))}>응답 보기</button>
                </td>
              </tr>
            ))}
            {byBranch.size > 0 && !rows.length && <tr><td colSpan={isAdminOnly ? 5 : 4} className="px-3 py-6 text-center text-sm text-gray-500">검색에 맞는 지점이 없습니다.</td></tr>}
            {!byBranch.size && <tr><td colSpan={isAdminOnly ? 5 : 4} className="px-3 py-6 text-center text-sm text-gray-500">아직 만든 설문 링크가 없습니다.</td></tr>}
          </tbody>
        </table>
      </section>

      {opening && !detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div className="flex items-center gap-3 rounded-xl bg-white px-6 py-5 text-sm text-gray-700 shadow-xl" role="status">
            <span className="h-5 w-5 animate-spin rounded-full border-b-2 border-blue-600" aria-hidden="true" />
            {opening} 응답을 불러오는 중…
          </div>
        </div>
      )}
      {detail && (
        // 응답 보기는 화면 위에 띄운다 — 다른 모달(PasswordChangeModal 등)과 같은 방식. 바깥을 누르거나 Esc로 닫는다
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => setDetail(null)}>
        <section role="dialog" aria-modal="true" aria-label={`${detail.branch.name} 설문 응답`}
          className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl"
          onClick={e => e.stopPropagation()}>
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-5 py-3">
            <h2 className="mr-auto text-lg font-bold text-gray-900">{detail.branch.name}</h2>
            <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white"
              onClick={() => copy(JSON.stringify(detail.export, null, 2), 'JSON을')}>
              JSON 복사
            </button>
            <button type="button" className={BTN} onClick={async () => {
              if (secrets) return setSecrets(null);
              const json = await call(`/api/surveys?branch=${detail.branch.id}&secrets=1`);
              if (json) setSecrets(json.secrets);
            }}>
              계정 정보 {secrets ? '가리기' : '보기'}
            </button>
            <button type="button" className={BTN} title="노션 「업체 정보」의 「계정」 칸에 붙여 넣을 모양으로 복사합니다" onClick={async () => {
              const s = secrets ?? (await call(`/api/surveys?branch=${detail.branch.id}&secrets=1`))?.secrets;
              if (!s) return;
              const text = accountText(s);
              if (text) await copy(text, '계정 정보를');
              else setMessage('저장된 계정 정보가 없습니다.');
            }}>
              계정 복사
            </button>
            {isAdminOnly && <button type="button" className={`${BTN} text-red-600`} onClick={remove}>응답 삭제</button>}
            <button type="button" className={BTN} onClick={() => setDetail(null)}>닫기</button>
          </div>
          {/* 머리 줄은 고정, 아래만 스크롤 — sticky를 쓰면 안쪽 여백 틈으로 글자가 비쳤다 */}
          <div className="space-y-5 overflow-y-auto p-5">

          {/* 떠 있는 창이 맨 위 안내 띠를 가리므로 여기서도 보여 준다 */}

          {secrets && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-gray-900">
              <p className="mb-2 text-xs text-amber-800">계정 정보 — 「JSON 복사」에는 들어가지 않습니다. 다른 곳에 옮겨 적지 마세요.</p>
              {SURVEYS.owner.pages.flatMap(p => p.questions).filter(q => q.secret).map(q => (
                <p key={q.id}><span className="text-xs text-gray-500">{q.id} · {q.label}: </span>{formatValue(secrets[q.id]) || '(없음)'}</p>
              ))}
            </div>
          )}

          {detail.owner && (
            <ContactsEditor key={`${detail.owner.link.id}:${CONTACTS.map(c => String(detail.owner!.answers[c.id] ?? '')).join('|')}`} answers={detail.owner.answers}
              onSave={contacts => patch({ linkId: detail.owner!.link.id, action: 'contacts', contacts }).then(ok => { if (ok) setMessage('연락처를 저장했습니다.'); return ok; })} />
          )}
          {sideView('owner', detail.owner, { treatments: treatmentsOf(detail.owner?.answers ?? {}) })}
          {sideView('counsel', detail.counsel, { treatments: treatmentsOf(detail.counsel?.answers ?? {}, 'counsel') })}
          </div>
        </section>
        </div>
      )}
    </div>
  );
}
