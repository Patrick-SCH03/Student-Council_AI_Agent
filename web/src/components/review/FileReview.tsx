"use client";

// 파일 하나의 문서 검토: 읽기 → 점검 결과. 읽어 온 표는 결과에서 '읽어 온 표 고치기'로 열어 고친다.
// 표를 못 읽었거나(규칙 기반 대체·빈 표) 점검이 실패하면 확인 화면을 먼저 보여 준다. (2026-12-02: 확인 단계를 매번 거치던 것을 줄였다)
// 규정 메모(LLM, 수 초)는 표를 읽자마자 따로 요청해, 계산 결과를 먼저 보여 주고 뒤에 붙인다.
// 여러 파일을 올리면 페이지가 차례(go)를 정해 준다 — 차례가 오기 전에는 서버에 보내지 않는다.

import { useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/chat/parts";
import ConfirmTable from "@/components/review/ConfirmTable";
import Report from "@/components/review/Report";
import { type BudgetDoc, type Extracted, type Finding, checkDoc, extractFile, fetchFix, fetchNotes } from "@/lib/review";
import { trackUse } from "@/lib/usage";
import { BTN_MD, BTN_PRIMARY, BTN_SECONDARY, CARD } from "@/lib/ui";

export type FileState = "waiting" | "reading" | "confirm" | "result" | "error" | "cancelled";
export type FileStatus = { state: FileState; count?: number };

type Step =
  | { name: "waiting" }
  | { name: "reading" }
  | { name: "confirm"; error?: string; back?: { findings: Finding[]; doc: BudgetDoc } } // back: 결과에서 열었을 때 돌아갈 결과
  | { name: "result"; findings: Finding[] }
  | { name: "error"; message: string }
  | { name: "cancelled" };

type NotesState = { state: "loading" | "done" | "error"; notes: Finding[] };

export default function FileReview({
  file,
  go,
  stopAll,
  onStatus,
  onCancel,
  onReset,
}: {
  file: File;
  go: boolean; // 이 파일 차례가 왔다
  stopAll: number; // '남은 파일 취소'를 누른 횟수 — 바뀌면 기다리거나 읽던 이 파일도 멈춘다
  onStatus: (status: FileStatus) => void;
  onCancel?: () => void; // 한 파일일 때: 고른 목록으로 돌아간다. 여러 파일이면 없다 — 카드의 '취소'는 이 파일만 멈춘다
  onReset?: () => void; // 여러 파일이면 없다 — 한 파일의 버튼이 다른 파일 결과까지 지우지 않게
}) {
  const [step, setStep] = useState<Step>({ name: "waiting" });
  const [extracted, setExtracted] = useState<Extracted | null>(null);
  const [doc, setDoc] = useState<BudgetDoc | null>(null);
  const [checking, setChecking] = useState(false);
  const [notes, setNotes] = useState<NotesState>({ state: "loading", notes: [] });
  // 취소했거나 다시 읽기 시작했으면 늦게 도착한 응답이 화면을 덮지 않게
  const runRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const read = async () => {
    const run = ++runRef.current;
    const abort = new AbortController();
    abortRef.current = abort;
    setStep({ name: "reading" });
    try {
      const out = await extractFile(file, abort.signal);
      if (run !== runRef.current) return;
      setExtracted(out);
      setDoc(out.doc);
      setNotes({ state: "loading", notes: [] });
      fetchNotes(out.doc, out.text, out.source).then(
        (n) => run === runRef.current && setNotes({ state: "done", notes: n }),
        () => run === runRef.current && setNotes({ state: "error", notes: [] }),
      );
      // AI가 표를 읽어 왔으면 바로 점검한다 — 사용자가 버튼을 한 번 더 누르지 않게
      if (out.method === "ai" && (out.doc.income.length || out.doc.expense.length)) {
        try {
          const findings = await checkDoc(out.doc, out.source); // contribution_id 없음: 확인·수정한 값만 confirm()이 붙인다
          if (run === runRef.current) setStep({ name: "result", findings });
          return;
        } catch {
          // 점검이 실패하면 확인 화면에서 다시 누르게 한다
        }
      }
      if (run === runRef.current) setStep({ name: "confirm" });
    } catch (e) {
      if (run !== runRef.current) return;
      if (abort.signal.aborted) setStep({ name: "cancelled" });
      else setStep({ name: "error", message: e instanceof Error ? e.message : "문서를 읽지 못했어요." });
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
    }
  };

  // 이 파일만 멈춘다 — 늦게 온 응답은 runRef로 버린다
  const stop = () => {
    runRef.current += 1;
    abortRef.current?.abort();
    setStep({ name: "cancelled" });
  };

  const confirm = async () => {
    if (!doc || !extracted) return;
    const run = runRef.current;
    setChecking(true);
    setStep((s) => (s.name === "confirm" ? { ...s, error: undefined } : { name: "confirm" })); // 다시 시도하면 지난 오류 안내를 지운다
    try {
      const findings = await checkDoc(doc, extracted.source, extracted.contribution_id);
      trackUse("review-recheck"); // 표를 고쳐 다시 점검함(내용 없음)
      if (run === runRef.current) setStep({ name: "result", findings });
    } catch (e) {
      // 고친 표는 그대로 두고 확인 화면에서 다시 시도하게 한다
      const error = e instanceof Error ? e.message : "점검하지 못했어요. 다시 시도해 주세요.";
      if (run === runRef.current) setStep((s) => ({ name: "confirm", error, back: s.name === "confirm" ? s.back : undefined }));
    } finally {
      if (run === runRef.current) setChecking(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 차례가 오면 그때 서버에 보낸다
    if (go && step.name === "waiting") void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 차례가 바뀔 때만
  }, [go]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 취소는 페이지가 알린다
    if (stopAll && (step.name === "waiting" || step.name === "reading")) stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 누를 때만
  }, [stopAll]);

  // 화면을 떠나거나 '다른 문서'로 비우면 읽던 요청을 끊는다
  useEffect(
    () => () => {
      runRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  const count = step.name === "result" ? step.findings.length + notes.notes.length : undefined;
  useEffect(() => {
    onStatus({ state: step.name, count });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 상태가 바뀔 때만 알린다
  }, [step.name, count]);

  if (step.name === "waiting" || step.name === "reading") {
    return (
      <div className={`flex flex-col items-center gap-3 px-6 py-12 text-center ${CARD}`} role="status">
        {step.name === "reading" && <Spinner className="h-6 w-6" />}
        <p className="text-[16px] font-bold text-slate-950">
          {step.name === "reading" ? "문서를 읽고 점검하고 있어요" : "앞 파일을 점검한 뒤 읽어요"}
        </p>
        <p className="max-w-full truncate text-[13px] text-slate-500">
          {file.name}
          {step.name === "reading" ? " · 보통 5~10초" : ""}
        </p>
        <button type="button" onClick={onCancel ?? stop} className={`${BTN_MD} ${BTN_SECONDARY}`}>
          취소
        </button>
      </div>
    );
  }
  if (step.name === "error" || step.name === "cancelled") {
    return (
      <div className={`flex flex-col items-center gap-3 px-6 py-12 text-center ${CARD}`}>
        <p className="text-[16px] font-bold text-slate-950">{step.name === "error" ? "문서를 읽지 못했어요" : "점검을 취소했어요"}</p>
        <p className="max-w-full truncate text-[13px] text-slate-500">{file.name}</p>
        {step.name === "error" && (
          <p role="alert" className="text-[14px] font-medium text-rose-600">
            {step.message}
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          {onReset && (
            <button type="button" onClick={onReset} className={`${BTN_MD} ${BTN_SECONDARY}`}>
              다른 문서
            </button>
          )}
          <button type="button" onClick={() => void read()} className={`${BTN_MD} ${BTN_PRIMARY}`}>
            {step.name === "error" ? "다시 시도" : "이 파일 점검하기"}
          </button>
        </div>
      </div>
    );
  }
  if (step.name === "confirm" && doc && extracted) {
    return (
      <>
        {step.error && (
          <p role="alert" className="mb-3 rounded-2xl bg-rose-50 px-4 py-3 text-[14px] font-semibold text-rose-700">
            {step.error}
          </p>
        )}
        {!doc.income.length && !doc.expense.length && (
          <p className="mb-3 rounded-2xl bg-amber-50 px-4 py-3 text-[14px] text-amber-800">
            수입·지출 표를 찾지 못했어요. 예산표가 있는 문서라면 아래에 직접 채워 주세요.
          </p>
        )}
        <ConfirmTable
          doc={doc}
          onChange={setDoc}
          onConfirm={confirm}
          onReset={onReset}
          onBack={
            step.back
              ? () => {
                  const back = step.back!;
                  setDoc(back.doc); // 고치던 숫자는 버린다 — 결과와 표가 어긋나지 않게
                  setStep({ name: "result", findings: back.findings });
                }
              : undefined
          }
          method={extracted.method}
          busy={checking}
        />
      </>
    );
  }
  if (step.name === "result" && doc && extracted) {
    const findings = step.findings;
    return (
      <Report
        title={doc.title || file.name}
        findings={findings}
        notes={notes.notes}
        notesState={notes.state}
        onEdit={() => setStep({ name: "confirm", back: { findings, doc } })}
        onReset={onReset}
        onFix={(f) => fetchFix(f, doc, extracted.text, findings.filter((o) => o !== f))}
      />
    );
  }
  return null;
}
