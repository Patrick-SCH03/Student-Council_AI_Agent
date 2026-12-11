"use client";

import Link from "next/link";
import { useState } from "react";

import { useCopy } from "@/lib/useCopy";
import { Spinner } from "@/components/chat/parts";
import SaveButton from "@/components/workspace/SaveButton";
import { type Finding, type Fix, LEVELS, type Level, checklistTopic, reportText } from "@/lib/review";
import { BTN_GHOST, BTN_MD, BTN_PRIMARY, BTN_SECONDARY, BTN_SM, CARD, SECTION_TITLE } from "@/lib/ui";
import { trackUse } from "@/lib/usage";

const TONE: Record<Level, { card: string; badge: string }> = {
  "위반 소지": { card: "border-rose-200 bg-rose-50/50", badge: "bg-rose-600" },
  "보완 필요": {
    card: "border-amber-200 bg-amber-50/50",
    badge: "bg-amber-500",
  },
  "확인 필요": { card: "border-slate-200 bg-slate-50", badge: "bg-slate-500" },
};

export type FixFn = (f: Finding) => Promise<Fix>;

type FixState = { name: "idle" } | { name: "loading" } | { name: "done"; fix: Fix } | { name: "error"; message: string };

/** '고치는 방법': 누르면 AI가 고칠 원문 구절과 고쳐 쓴 글, 할 일을 보여 준다. 숫자는 서버가 점검 결과·문서에 있는 것만 남긴다 */
export function FixBox({ f, onFix }: { f: Finding; onFix: FixFn }) {
  const [state, setState] = useState<FixState>({ name: "idle" });
  const [copied, copyText] = useCopy();
  const load = async () => {
    setState({ name: "loading" });
    try {
      setState({ name: "done", fix: await onFix(f) });
    } catch (e) {
      setState({ name: "error", message: e instanceof Error ? e.message : "고치는 방법을 만들지 못했어요." });
    }
  };

  if (state.name === "idle") {
    return (
      <button type="button" onClick={() => void load()} className={`mt-3 ${BTN_SM} ${BTN_SECONDARY}`}>
        고치는 방법
      </button>
    );
  }
  if (state.name === "loading") {
    return (
      <p className="mt-3 flex items-center gap-2 text-[13px] text-slate-500" role="status">
        <Spinner /> 문서에서 고칠 곳을 찾고 있어요
      </p>
    );
  }
  if (state.name === "error") {
    return (
      <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-rose-600" role="alert">
        {state.message}
        <button type="button" onClick={() => void load()} className={`${BTN_SM} ${BTN_SECONDARY}`}>
          다시 시도
        </button>
      </p>
    );
  }
  const { quote, revised, steps } = state.fix;
  if (!quote && !revised && !steps.length) {
    return <p className="mt-3 text-[13px] text-slate-500">이 점검 사항은 고쳐 쓸 초안을 만들지 못했어요. 위 설명을 보고 원문을 고쳐 주세요.</p>;
  }
  return (
    <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5">
      {quote && (
        <div>
          <p className="text-[12px] font-semibold text-slate-500">문서의 이 부분을</p>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-rose-50 px-3 py-2 text-[14px] text-rose-900">{quote}</p>
        </div>
      )}
      {revised && (
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-semibold text-slate-500">{quote ? "이렇게 고쳐요" : "문서에 이 내용을 더해요"}</p>
            <button type="button" onClick={() => copyText(revised)} className={`${BTN_SM} ${BTN_GHOST}`}>
              {copied ? "복사했어요" : "고친 글 복사"}
            </button>
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-emerald-50 px-3 py-2 text-[14px] font-medium text-emerald-900">{revised}</p>
        </div>
      )}
      {steps.length > 0 && (
        <div>
          <p className="text-[12px] font-semibold text-slate-500">할 일</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-[14px] leading-relaxed text-slate-800">
            {steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}
      <p className="text-[12px] text-slate-400">AI가 만든 초안이에요. 원문과 맞춰 보고 고쳐 주세요.</p>
    </div>
  );
}

function FindingItem({ f, onFix }: { f: Finding; onFix?: FixFn }) {
  const topic = checklistTopic(f);
  return (
    <li className={`rounded-2xl border p-4 ${TONE[f.level].card}`}>
      <p className="text-[15px] font-bold leading-snug text-slate-950">
        <span className={`mr-2 inline-block rounded-md px-1.5 py-0.5 align-[2px] text-[11px] font-bold text-white ${TONE[f.level].badge}`}>
          {f.level}
        </span>
        {f.title}
      </p>
      {f.detail && <p className="mt-1.5 text-[14px] leading-relaxed text-slate-700">{f.detail}</p>}
      {(f.basis || f.where) && (
        <p className="mt-2 text-[12px] leading-relaxed text-slate-500">
          {f.basis}
          {f.basis && f.where ? " · " : ""}
          {f.where}
        </p>
      )}
      {topic && (
        <Link
          href={{ pathname: "/checklist", query: { topic } }}
          className="mt-2 inline-block text-[13px] font-semibold text-indigo-600 hover:underline"
        >
          관계 법령 점검 보기 →
        </Link>
      )}
      {onFix && <FixBox f={f} onFix={onFix} />}
    </li>
  );
}

export type NotesState = "loading" | "done" | "error" | "stale";

/** 계산 점검 + 규정 메모 (문서 검토·사업계획서 작성 공통). stale은 고친 뒤 아직 메모를 다시 받지 않은 상태 */
export function FindingSections({
  findings,
  notes,
  notesState,
  onRefreshNotes,
  onFix,
}: {
  findings: Finding[];
  notes: Finding[];
  notesState: NotesState;
  onRefreshNotes?: () => void;
  onFix?: FixFn;
}) {
  return (
    <>
      {findings.length > 0 && (
        <>
          <h3 className={`mt-6 ${SECTION_TITLE}`}>계산 점검</h3>
          <ul className="mt-2 space-y-2.5">
            {findings.map((f) => (
              <FindingItem key={`${f.code}-${f.title}`} f={f} onFix={onFix} />
            ))}
          </ul>
        </>
      )}

      <h3 className={`mt-6 ${SECTION_TITLE}`}>규정 메모</h3>
      {notesState === "loading" && (
        <p className="mt-2 flex items-center gap-2 text-[14px] text-slate-500">
          <Spinner /> 관련 조항을 찾아 보고 있어요
        </p>
      )}
      {notesState === "error" && (
        <p className="mt-2 text-[14px] text-slate-500">규정 메모를 만들지 못했어요. 계산 점검 결과는 그대로 볼 수 있어요.</p>
      )}
      {notesState === "done" &&
        (notes.length > 0 ? (
          <ul className="mt-2 space-y-2.5">
            {notes.map((f) => (
              <FindingItem key={`${f.code}-${f.title}`} f={f} onFix={onFix} />
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[14px] text-slate-500">덧붙일 규정 메모가 없어요.</p>
        ))}

      {notesState === "stale" && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[14px] text-slate-500">
          내용을 고쳐서 규정 메모를 다시 받아야 해요.
          {onRefreshNotes && (
            <button type="button" onClick={onRefreshNotes} className={`${BTN_SM} ${BTN_SECONDARY}`}>
              다시 받기
            </button>
          )}
        </p>
      )}
    </>
  );
}

export default function Report({
  title,
  findings,
  notes,
  notesState,
  onEdit,
  onReset,
  onFix,
}: {
  title: string;
  findings: Finding[];
  notes: Finding[];
  notesState: NotesState;
  onEdit: () => void;
  onReset?: () => void; // 여러 파일을 함께 점검할 땐 페이지 위쪽에서 한 번에 비운다
  onFix?: FixFn;
}) {
  const all = [...findings, ...notes];
  const counts = LEVELS.map((level) => [level, all.filter((f) => f.level === level).length] as const).filter(([, n]) => n > 0);

  return (
    <section className={`p-5 sm:p-6 ${CARD}`}>
      <p className="truncate text-[13px] font-semibold text-slate-500">{title}</p>
      <h2 className="mt-1 text-[22px] font-extrabold tracking-tight text-slate-950">
        {all.length > 0 ? `점검 사항 ${all.length}건` : "계산으로 확인한 범위에서 점검 사항이 없어요"}
      </h2>
      {counts.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {counts.map(([level, n]) => (
            <span key={level} className={`rounded-full px-2.5 py-1 text-[12px] font-bold text-white ${TONE[level].badge}`}>
              {level} {n}
            </span>
          ))}
        </div>
      )}

      {onFix && all.length > 0 && (
        <p className="mt-3 text-[13px] text-slate-500">점검 사항마다 &apos;고치는 방법&apos;을 누르면 고칠 문장과 고쳐 쓴 초안을 보여 줘요. 지적의 숫자가 원문과 다르면 아래 &apos;읽어 온 표 고치기&apos;로 먼저 맞춰 주세요.</p>
      )}

      <FindingSections findings={findings} notes={notes} notesState={notesState} onFix={onFix} />

      <div className="mt-7 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-5">
        <p className="text-[12px] text-slate-500">AI 점검은 참고용이에요.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              trackUse("review-table"); // 읽어 온 표를 고치러 갔는지 — 표 읽기 정확도를 보는 신호(내용 없음)
              onEdit();
            }}
            className={`${BTN_MD} ${BTN_SECONDARY}`}
          >
            읽어 온 표 고치기
          </button>
          <SaveButton key={`${all.length}-${notesState}`} kind="review" title={title} text={reportText(title, all)} disabled={notesState === "loading"} />
          {onReset && (
            <button type="button" onClick={onReset} className={`${BTN_MD} ${BTN_PRIMARY}`}>
              다른 문서
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
