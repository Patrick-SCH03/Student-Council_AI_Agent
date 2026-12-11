"use client";

// 감사 자료 양식 고쳐 받기 — 시기·별점·번호·이름처럼 답이 정해진 칸은 체크해서 고치고,
// 비었거나 짧은 세부 표 칸은 직접 쓰거나 메모를 AI로 다듬어 채운 뒤, 표를 새 Word(.docx)로 받는다.
// 원본은 서버로 다시 보내지 않는다(만들기는 브라우저 안). 초안 요청에는 그 사업의 칸 글만 보낸다.

import { useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/chat/parts";
import { draftField, type FormDraft, type SlotFile } from "@/lib/auditkit";
import { applyEdits, DETAIL_FIELDS, type Fills, fixedFormName, formBlocks, slotText } from "@/lib/form-fix";
import { saveBlob, wordBlob } from "@/lib/office/download";
import { BTN_PRIMARY, BTN_SECONDARY, BTN_SM } from "@/lib/ui";
import { trackUse } from "@/lib/usage";

/** 체크·채운 글은 이 초안(draft)에만 묶는다 — 다시 점검해 초안이 바뀌면 버린다 */
type State = { draft: FormDraft; check: Record<string, boolean>; fills: Fills; prev: Fills };

export default function FormFixer({
  draft,
  questions,
  file,
  busy,
}: {
  draft: FormDraft;
  questions: Record<string, string[]>;
  file: SlotFile;
  busy: boolean;
}) {
  const fresh = (): State => ({ draft, check: {}, fills: {}, prev: {} });
  const latest = useRef(draft); // AI 초안이 늦게 와도 그사이 초안(양식)이 바뀌었으면 버린다 (리뷰 N 후속)
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  const [state, setState] = useState<State>(fresh);
  const cur = state.draft === draft ? state : fresh();
  const [asking, setAsking] = useState(""); // 초안을 받는 칸 '표:칸'
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<{ draft: FormDraft; ok: boolean; text: string } | null>(null);
  const shown = note?.draft === draft ? note : null;

  const checked = (id: string, on: boolean) => cur.check[id] ?? on;
  const chosen = new Set(draft.edits.filter((e) => checked(e.id, e.on)).map((e) => e.id));
  const tables = applyEdits(draft, chosen, cur.fills);
  // 늘 최신 상태 위에 고친다 — AI 초안을 기다리는 사이 바꾼 체크·글을 덮지 않게, 그 사이 초안이 바뀌었으면 버린다 (리뷰 M7)
  const update = (fn: (s: State) => Partial<State>) =>
    setState((s) => {
      if (s.draft !== draft) s = fresh();
      return { ...s, ...fn(s) };
    });
  const withField = (m: Fills, t: number, field: string, v: string | undefined): Fills => {
    const row = { ...m[t] };
    if (v === undefined) delete row[field];
    else row[field] = v;
    return { ...m, [t]: row };
  };
  const setFill = (t: number, field: string, text: string) => update((s) => ({ fills: withField(s.fills, t, field, text) }));
  // 되돌리기: AI로 다듬기 전에 칸에 있던 글 전체로 (한 번 되돌리면 버튼이 사라진다) (리뷰 L6)
  const revert = (t: number, field: string) =>
    update((s) => ({ fills: withField(s.fills, t, field, s.prev[t]?.[field]), prev: withField(s.prev, t, field, undefined) }));

  // 채울 칸: 비었거나 짧은 칸 + AI가 되물은 사업의 사업내용. 고르지 않은 빈 표는 뺀다
  const todo = draft.tables
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.kind === "detail" && (!t.optional || chosen.has(t.optional)))
    .map(({ t, i }) => {
      const asked = questions[t.name] ?? [];
      // 채운 글이 있는 칸도 남긴다 — 영수증 정리 뒤 AI 질문 목록이 비어도 채운 칸이 사라지지 않게 (리뷰 N7)
      const fields = DETAIL_FIELDS.filter(
        (f) => t.slots[f] && (t.needs.includes(f) || (f === "사업내용" && asked.length) || cur.fills[i]?.[f] !== undefined),
      );
      return { i, name: t.name || "(사업명 없음)", fields, asked };
    })
    .filter((x) => x.fields.length);

  const ask = async (i: number, field: string) => {
    const t = tables[i];
    const key = `${i}:${field}`;
    const shown = cur.fills[i]?.[field] ?? slotText(t, field); // 화면에 보이는 글 그대로 (칸에 원래 있던 글도)
    setAsking(key);
    setNote(null);
    try {
      const fields = Object.fromEntries(DETAIL_FIELDS.map((f) => [f, (slotText(t, f) || "").slice(0, 3000)]));
      const out = await draftField({ name: draft.tables[i].name.slice(0, 200), period: slotText(t, "시기").slice(0, 200), field, fields, notes: shown.slice(0, 800) });
      if (latest.current !== draft) return;
      if (!out.text) {
        setNote({ draft, ok: false, text: "적은 내용만으로는 초안을 만들지 못했어요. 무엇을 했는지 사실을 조금 더 적어 주세요." });
        return;
      }
      update((s) => ({
        fills: withField(s.fills, i, field, out.text),
        prev: s.prev[i]?.[field] !== undefined ? s.prev : withField(s.prev, i, field, shown), // 처음 다듬기 전 글을 남긴다
      }));
    } catch (e) {
      setNote({ draft, ok: false, text: e instanceof Error ? e.message : "초안을 만들지 못했어요." });
    } finally {
      setAsking("");
    }
  };

  const make = async () => {
    setWorking(true);
    setNote(null);
    try {
      saveBlob(await wordBlob(formBlocks(draft, chosen, cur.fills)), fixedFormName(file.rel));
      trackUse("audit-form-fix");
      setNote({ draft, ok: true, text: "고친 Word를 받았어요. 한글에서 열어 제출 양식에 옮기고, 이 칸에 다시 넣어 점검해 보세요." });
    } catch {
      trackUse("audit-form-fix", true);
      setNote({ draft, ok: false, text: "Word 파일을 만들지 못했어요. 잠시 후 다시 시도해 주세요." });
    } finally {
      setWorking(false);
    }
  };

  const filled = Object.values(cur.fills).reduce((n, f) => n + Object.values(f).filter((x) => x.trim()).length, 0);

  return (
    <div className="mt-3 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] font-bold text-slate-900">양식 고쳐 받기</p>
        <p className="text-[12px] text-slate-500">표만 새 Word로 옮겨요. 표지·목차·표 밖 글은 빠져요.</p>
      </div>
      {(draft.skipped || draft.truncated) && (
        <p className="mt-1 text-[12px] text-amber-700">
          {draft.skipped ? `양식에 없는 표 ${draft.skipped}개(명단·결산 등)는 옮기지 않아요. ` : ""}
          {draft.truncated ? "표가 많아 앞부분만 옮겨요. " : ""}
          받은 뒤 원본에서 그대로 옮겨 주세요.
        </p>
      )}

      {draft.edits.length > 0 && (
        <>
          <p className="mt-2 text-[13px] font-semibold text-slate-800">고칠 곳 {draft.edits.length}개</p>
          <ul className="mt-1 max-h-[300px] space-y-1.5 overflow-y-auto pr-1">
            {draft.edits.map((e) => (
              <li key={e.id} className="rounded-xl bg-white px-3 py-2 text-[13px] ring-1 ring-slate-100">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={checked(e.id, e.on)}
                    onChange={(ev) => {
                      const on = ev.target.checked;
                      update((s) => ({ check: { ...s.check, [e.id]: on } }));
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-slate-900"
                  />
                  <span className="min-w-0">
                    <span className="font-semibold text-slate-900">{e.title}</span>
                    {!e.on && <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">확인하고 고르기</span>}
                    {e.detail && <span className="block text-[12px] text-slate-500">{e.detail}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      {todo.length > 0 && (
        <>
          <p className="mt-3 text-[13px] font-semibold text-slate-800">비었거나 짧은 칸 채우기</p>
          <p className="text-[12px] text-slate-500">
            직접 쓰거나, 한 일을 짧게 적고 &lsquo;AI로 다듬기&rsquo;를 눌러요. 적은 숫자만 쓰게 하지만, 받기 전에 꼭 확인해 주세요.
          </p>
          <div className="mt-1 space-y-2">
            {todo.map(({ i, name, fields, asked }) => (
              <details key={i} className="rounded-xl bg-white px-3 py-2 text-[13px] ring-1 ring-slate-100">
                <summary className="cursor-pointer font-semibold text-slate-900">
                  {name} <span className="font-normal text-slate-500">· {fields.join(", ")}</span>
                </summary>
                <div className="mt-2 space-y-3">
                  {fields.map((field) => {
                    const key = `${i}:${field}`;
                    const value = cur.fills[i]?.[field] ?? slotText(tables[i], field);
                    const before = cur.prev[i]?.[field];
                    return (
                      <div key={field}>
                        <label className="block text-[12px] font-semibold text-slate-700" htmlFor={`fill-${key}`}>
                          {field}
                        </label>
                        {field === "사업내용" && asked.length > 0 && (
                          <ul className="mt-0.5 list-disc pl-4 text-[12px] text-slate-500">
                            {asked.map((q) => (
                              <li key={q}>{q}</li>
                            ))}
                          </ul>
                        )}
                        <textarea
                          id={`fill-${key}`}
                          value={value}
                          readOnly={asking === key}
                          rows={field === "사업내용" ? 5 : 3}
                          maxLength={3000}
                          onChange={(ev) => setFill(i, field, ev.target.value)}
                          placeholder={field === "사업내용" ? "예: 언제·어디서·누구에게, 무엇을 몇 개 줬는지, 어떻게 진행했는지" : ""}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-[13px] leading-relaxed focus:border-slate-400 focus:outline-none"
                        />
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busy || working || !!asking || !value.trim()}
                            onClick={() => ask(i, field)}
                            className={`${BTN_SM} ${BTN_SECONDARY}`}
                          >
                            AI로 다듬기
                          </button>
                          {before !== undefined && asking !== key && (
                            <button type="button" onClick={() => revert(i, field)} className="text-[12px] text-slate-500 underline">
                              적은 글로 되돌리기
                            </button>
                          )}
                          {asking === key && <Spinner />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </details>
            ))}
          </div>
        </>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || working || !!asking} onClick={make} className={`${BTN_SM} ${BTN_PRIMARY}`}>
          고친 Word 받기 ({chosen.size}곳{filled ? ` · 채운 칸 ${filled}` : ""})
        </button>
        {working && <Spinner />}
      </div>
      {shown && (
        <p role={shown.ok ? "status" : "alert"} className={`mt-2 text-[13px] ${shown.ok ? "text-emerald-700" : "text-rose-600"}`}>
          {shown.text}
        </p>
      )}
    </div>
  );
}
