"use client";

// 관계 법령 점검: 하려는 사업(간식드리미·주점·MT…)을 고르면 그 사업에 걸리는 법령·세칙 항목과 감사에서 실제로 지적된 것을 모아 보여 준다.
// 주제별로 보기도 그대로 둔다. 판정은 하지 않고, 확인할 점과 근거 조문을 보여 준다. 점검표에 없는 것은 옆의 '법령 더 물어보기'로.
// 2026-12-11 개편(사용자 요청): 사업 단위 진입, 물어보기를 점검표 옆(넓은 화면)으로, 진행 막대·감사 사례.

import { useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import RequireLogin from "@/components/auth/RequireLogin";
import LawChat from "@/components/checklist/LawChat";
import AskLink from "@/components/shell/AskLink";
import PageHeader from "@/components/shell/PageHeader";
import { type Basis, CHECKLISTS, type CheckItem, type ConsentInput, consentText } from "@/lib/checklists";
import { josa } from "@/lib/format";
import { PROJECTS, type Project } from "@/lib/projects";
import { BTN_SM, BTN_GHOST, BTN_SECONDARY, CARD, INPUT, SECTION_TITLE } from "@/lib/ui";
import { trackOpen, trackUse } from "@/lib/usage";
import { useCopy } from "@/lib/useCopy";

type Mode = "project" | "topic";

function BasisChip({ b }: { b: Basis }) {
  const label = `${b.law === "재정·회계 세칙" ? "「재정·회계 세칙」" : `「${b.law}」`} ${b.article}`;
  const cls =
    "rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-950";
  // 학생회 세칙은 법제처에 없다 — 규정 질문으로 원문을 찾아 준다
  return b.url ? (
    <a href={b.url} target="_blank" rel="noreferrer" className={cls}>
      {label} ↗
    </a>
  ) : (
    <AskLink q={`${josa(label, "은", "는")} 무슨 내용인가요?`} className={cls}>
      {label}
    </AskLink>
  );
}

function Item({ item, done, onToggle }: { item: CheckItem; done: boolean; onToggle: () => void }) {
  return (
    <li className={`rounded-2xl border transition ${done ? "border-emerald-200 bg-emerald-50/60" : "border-slate-200 bg-white hover:border-slate-300"}`}>
      <label className="flex cursor-pointer gap-3 p-4">
        <input type="checkbox" checked={done} onChange={onToggle} className="peer sr-only" />
        <span
          aria-hidden
          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 text-[11px] font-black transition peer-focus-visible:ring-2 peer-focus-visible:ring-slate-900 ${
            done ? "border-emerald-500 bg-emerald-500 text-white" : "border-slate-300 bg-white text-transparent"
          }`}
        >
          ✓
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block text-[15px] font-bold leading-snug ${done ? "text-slate-500" : "text-slate-950"}`}>{item.question}</span>
          <span className="mt-1.5 block text-[14px] leading-relaxed text-slate-600">{item.guide}</span>
        </span>
      </label>
      {item.basis && (
        <div className="-mt-1 flex flex-wrap gap-1.5 px-4 pb-4 pl-12">
          {item.basis.map((b) => (
            <BasisChip key={`${b.law}-${b.article}`} b={b} />
          ))}
        </div>
      )}
    </li>
  );
}

function ConsentMaker() {
  const [c, setC] = useState<ConsentInput>({ org: "", purpose: "", items: "", keep: "", refuse: "" });
  const [copied, copy] = useCopy();
  const text = consentText(c);
  const fields: [keyof ConsentInput, string, string][] = [
    ["org", "기구 이름", "가나다학과 학생회"],
    ["purpose", "목적", "새내기 새로배움터 참가 신청 확인과 안전 관리"],
    ["items", "항목", "이름, 학과, 연락처"],
    ["keep", "보관 기간", "행사 종료 후 1개월까지 보관한 뒤 파기"],
    ["refuse", "거부할 때", "행사 참가 신청이 제한될 수 있습니다"],
  ];
  return (
    <section className={`mt-4 p-5 sm:p-6 ${CARD}`}>
      <h2 className={SECTION_TITLE}>동의 문구 만들기</h2>
      <p className="mt-1 text-[14px] text-slate-500">신청서·구글폼 맨 앞에 붙여 넣어요.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {fields.map(([key, label, placeholder]) => (
          <label key={key} className={key === "purpose" ? "sm:col-span-2" : ""}>
            <span className="text-[12px] font-semibold text-slate-500">{label}</span>
            <input value={c[key]} placeholder={placeholder} onChange={(e) => setC({ ...c, [key]: e.target.value })} className={`mt-1 ${INPUT}`} />
          </label>
        ))}
      </div>
      <pre className="mt-4 whitespace-pre-wrap rounded-2xl bg-slate-50 p-4 font-sans text-[13px] leading-relaxed text-slate-700">{text}</pre>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={() => {
            copy(text);
            trackUse("checklist-consent-copy");
          }}
          className={`${BTN_SM} ${BTN_SECONDARY}`}
        >
          {copied ? "복사했어요" : "문구 복사"}
        </button>
      </div>
    </section>
  );
}

export default function ChecklistPage() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 lg:py-10">
      <PageHeader title="관계 법령 점검" desc="하려는 사업을 고르면 걸리는 법령·세칙과 감사에서 실제로 지적된 것을 모아 보여 드려요." />
      <RequireLogin>
        <ChecklistContent />
      </RequireLogin>
    </div>
  );
}

function ProjectPicker({ active, onPick }: { active: string; onPick: (id: string) => void }) {
  return (
    <div className="-mx-4 mt-5 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0 lg:grid-cols-4">
      {PROJECTS.map((p) => {
        const on = p.id === active;
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(p.id)}
            className={`w-40 shrink-0 rounded-2xl border px-4 py-3 text-left transition sm:w-auto ${
              on ? "border-slate-950 bg-slate-950 text-white shadow-lg" : "border-slate-200 bg-white hover:border-slate-400"
            }`}
          >
            <span className="block text-[14px] font-bold">{p.title}</span>
            <span className={`mt-0.5 line-clamp-2 block text-[12px] leading-snug ${on ? "text-slate-300" : "text-slate-500"}`}>{p.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 로그인 뒤 화면 — 입력 상태를 여기 두어 계정이 바뀌면 RequireLogin이 통째로 새로 만든다 */
function ChecklistContent() {
  const [mode, setMode] = useState<Mode>("project");
  const [project, setProject] = useState(PROJECTS[0].id);
  const [topic, setTopic] = useState(CHECKLISTS[0].id);
  const [ready, setReady] = useState(false); // 주소의 주제를 반영했는지 — 그 전의 기본 주제는 보기로 세지 않는다
  // 문서 검토 결과에서 /checklist?topic=privacy 처럼 바로 열 수 있게 (useSearchParams는 정적 렌더에 Suspense가 필요해 마운트 후 읽는다)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("topic");
    const p = q.get("project");
    /* eslint-disable react-hooks/set-state-in-effect -- 주소의 주제·사업을 마운트 후 한 번 반영 */
    if (t && CHECKLISTS.some((c) => c.id === t)) {
      setMode("topic");
      setTopic(t);
    } else if (p && PROJECTS.some((x) => x.id === p)) setProject(p);
    setReady(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);
  // 어떤 주제·사업을 봤는지(내용 없음) — 계정·주제마다 하루 한 번
  const email = useAuth().user?.email;
  const viewKey = mode === "project" ? `checklist-project-${project}` : `checklist-${topic}`;
  useEffect(() => {
    if (ready && email) trackOpen(viewKey, email);
  }, [viewKey, email, ready]);

  const [done, setDone] = useState<Record<string, boolean>>({});
  const proj: Project = PROJECTS.find((p) => p.id === project) ?? PROJECTS[0];
  const list = CHECKLISTS.find((c) => c.id === topic) ?? CHECKLISTS[0];
  const sections = useMemo(
    () => (mode === "project" ? [{ id: proj.id, title: "", items: proj.items }] : [{ id: list.id, title: "", items: list.items }]),
    [mode, proj, list],
  );
  // 같은 항목이 두 사업에 걸치면 한 번 확인한 것은 함께 확인된 것으로 본다 (항목 id 공용)
  const items = sections.flatMap((s) => s.items);
  const count = items.filter((i) => done[i.id]).length;
  const pct = items.length ? Math.round((count / items.length) * 100) : 0;
  const toggle = (id: string) => {
    const next = { ...done, [id]: !done[id] };
    // 사업·주제의 항목을 모두 확인한 순간만 남긴다 — 항목 하나하나는 세지 않는다
    if (!done[id] && items.every((i) => next[i.id])) trackUse(mode === "project" ? `checklist-project-${proj.id}-done` : `checklist-${list.id}-done`);
    setDone(next);
  };
  const chatTopic = mode === "project" ? `p-${proj.id}` : list.id;
  const basisLine = mode === "project" ? "법령 조문은 2026-12-11 법제처 현행 원문, 학생회칙은 현행본으로 확인했어요. 감사 사례는 공개된 감사 결과에서 단위·학기를 지우고 모았어요." : `조문 기준: ${list.checkedAt}.`;

  return (
    <>
      <div role="tablist" aria-label="보는 방법" className="mt-5 inline-flex rounded-full bg-slate-100 p-1">
        {(
          [
            ["project", "사업으로 찾기"],
            ["topic", "주제별로 보기"],
          ] as [Mode, string][]
        ).map(([m, label]) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`rounded-full px-4 py-1.5 text-[14px] font-semibold transition ${mode === m ? "bg-white text-slate-950 shadow" : "text-slate-500 hover:text-slate-900"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "project" ? (
        <ProjectPicker active={proj.id} onPick={setProject} />
      ) : (
        <div role="tablist" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
          {CHECKLISTS.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={c.id === topic}
              onClick={() => setTopic(c.id)}
              className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-[14px] font-semibold transition ${
                c.id === topic ? "bg-slate-950 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-950"
              }`}
            >
              {c.title}
            </button>
          ))}
        </div>
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start">
        <div className="min-w-0">
          <section className={`p-5 sm:p-6 ${CARD}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[20px] font-extrabold tracking-tight text-slate-950">{mode === "project" ? proj.title : list.title}</h2>
                <p className="mt-1 text-[14px] text-slate-500">{mode === "project" ? proj.when : list.when}</p>
              </div>
              {count > 0 && (
                <button
                  type="button"
                  onClick={() => setDone(Object.fromEntries(Object.entries(done).filter(([id]) => !items.some((i) => i.id === id))))}
                  className={`${BTN_SM} ${BTN_GHOST}`}
                >
                  처음부터
                </button>
              )}
            </div>
            <div className="mt-4 flex items-center gap-3" aria-label={`${items.length}개 중 ${count}개 확인`}>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                <div className={`h-full rounded-full transition-all ${pct === 100 ? "bg-emerald-500" : "bg-slate-900"}`} style={{ width: `${pct}%` }} />
              </div>
              <span className="shrink-0 text-[13px] font-bold text-slate-700">
                {count}/{items.length} 확인
              </span>
            </div>

            {mode === "project" && proj.cases.length > 0 && (
              <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-[13px] font-bold text-amber-900">감사에서 실제로 지적된 것</p>
                <ul className="mt-1.5 space-y-1 text-[13px] leading-relaxed text-amber-900/90">
                  {proj.cases.map((c) => (
                    <li key={c} className="flex gap-2">
                      <span aria-hidden className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-amber-500" />
                      {c}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {sections.map((s) => (
              <div key={s.id} className="mt-5">
                {s.title && <h3 className="mb-2 text-[13px] font-bold text-slate-500">{s.title}</h3>}
                <ul className="space-y-2">
                  {s.items.map((item) => (
                    <Item key={item.id} item={item} done={!!done[item.id]} onToggle={() => toggle(item.id)} />
                  ))}
                </ul>
              </div>
            ))}
            {mode === "project" && proj.topics.length > 0 && (
              <div className="mt-5 rounded-2xl bg-slate-50 px-4 py-3">
                <p className="text-[13px] font-bold text-slate-700">함께 볼 주제 점검표</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {proj.topics.map((id) => {
                    const c = CHECKLISTS.find((x) => x.id === id);
                    return c ? (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setTopic(id);
                          setMode("topic");
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="rounded-full bg-white px-3 py-1.5 text-[13px] font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:text-slate-950 hover:ring-slate-400"
                      >
                        {c.title} · {c.items.length}개 →
                      </button>
                    ) : null;
                  })}
                </div>
              </div>
            )}
            <p className="mt-5 text-[12px] text-slate-500">{basisLine} 일반 안내이며 세무·법률 자문이 아니에요.</p>
          </section>
          {mode === "topic" && list.id === "privacy" && <ConsentMaker />}
        </div>

        <aside className="lg:sticky lg:top-6">
          <LawChat topic={chatTopic} compact />
        </aside>
      </div>
    </>
  );
}
