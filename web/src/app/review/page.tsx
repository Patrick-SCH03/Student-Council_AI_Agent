"use client";

// 문서 검토: 파일 고르기(여러 개, 빼기·바꾸기) → '점검 시작' → 파일마다 차례로 점검, 결과는 파일 탭으로 본다.
// 고르는 것만으로는 서버에 보내지 않는다 — 잘못 넣은 파일에 하루 한도·비용을 쓰지 않게 (2026-12-03).

import { useEffect, useRef, useState } from "react";

import { LoginCard } from "@/components/auth/Account";
import { useAuth } from "@/components/auth/AuthProvider";
import ContributeCheck from "@/components/contrib/ContributeCheck";
import FileReview, { type FileStatus } from "@/components/review/FileReview";
import Upload from "@/components/review/Upload";
import PageHeader from "@/components/shell/PageHeader";
import { MAX_FILES, addFiles, fileSize } from "@/lib/review";
import { BTN_GHOST, BTN_MD, BTN_PRIMARY, BTN_SECONDARY, BTN_SM, CARD, PAGE } from "@/lib/ui";

type Batch = { id: number; files: File[] };

const SETTLED = new Set(["confirm", "result", "error", "cancelled"]);
const TAB_STATE: Record<FileStatus["state"], string> = {
  waiting: "대기",
  reading: "읽는 중",
  confirm: "표 확인",
  result: "",
  error: "오류",
  cancelled: "취소",
};

export default function ReviewPage() {
  const { user } = useAuth();
  const [picked, setPicked] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [contribute, setContribute] = useState(true); // 기본 허락(운영자 결정 2026-11-28), 해제 가능
  const [batch, setBatch] = useState<Batch | null>(null);
  const [statuses, setStatuses] = useState<FileStatus[]>([]);
  const [tab, setTab] = useState(0);
  const [stopAll, setStopAll] = useState(0); // '남은 파일 취소'를 누를 때마다 1씩 — 파일들이 보고 읽던 요청을 끊는다

  const backToPick = (files: File[] = []) => {
    setBatch(null);
    setStatuses([]);
    setStopAll(0);
    setTab(0);
    setPicked(files);
    setProblem(null);
  };

  const add = (files: File[]) => {
    const out = addFiles(picked, files);
    setPicked(out.files);
    setProblem(out.problem);
  };

  const start = () => {
    if (!picked.length) return;
    setBatch({ id: Date.now(), files: picked });
    setStatuses(picked.map(() => ({ state: "waiting" })));
    setTab(0);
    setStopAll(0);
    setPicked([]);
    setProblem(null);
  };

  // 끝난 파일이 없으면 고른 목록으로 돌아가 잘못 넣은 파일을 빼고 다시 시작하게 한다. 끝난 결과가 있으면 그대로 둔다
  const cancel = () => {
    if (!batch) return;
    if (!statuses.some((s) => s.state === "result" || s.state === "confirm")) backToPick(batch.files);
    else setStopAll((n) => n + 1);
  };

  // 차례: 앞 파일이 모두 끝났고 아직 기다리는 첫 파일
  const next = statuses.findIndex((s, i) => s.state === "waiting" && statuses.slice(0, i).every((p) => SETTLED.has(p.state)));
  const running = statuses.some((s) => s.state === "waiting" || s.state === "reading");

  // 로그아웃하거나 다른 계정으로 바뀌면 이전 계정의 문서·결과를 지운다
  const owner = user ? user.email : null;
  const ownerRef = useRef(owner);
  useEffect(() => {
    if (ownerRef.current !== owner) {
      ownerRef.current = owner;
      backToPick();
    }
  }, [owner]);

  return (
    <div className={PAGE}>
      <PageHeader title="문서 검토" desc="사업계획서·예산안·결산서가 규정에 맞는지 점검해요." />
      <div className="mt-6">
        {user === undefined && <div className="h-48 animate-pulse rounded-3xl bg-slate-100 motion-reduce:animate-none" />}
        {user === null && <LoginCard />}
        {user && !batch && (
          <>
            <Upload onFiles={add} error={problem} />
            {picked.length > 0 && (
              <section className={`mt-4 p-4 sm:p-5 ${CARD}`} aria-label="점검할 파일">
                <ul className="divide-y divide-slate-100">
                  {picked.map((f, i) => (
                    <li key={`${f.name}-${f.size}-${f.lastModified}`} className="flex items-center gap-3 py-2.5">
                      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-slate-900">{f.name}</span>
                      <span className="shrink-0 text-[12px] text-slate-500">{fileSize(f.size)}</span>
                      <button
                        type="button"
                        onClick={() => setPicked(picked.filter((_, j) => j !== i))}
                        aria-label={`${f.name} 빼기`}
                        className={`${BTN_SM} ${BTN_GHOST}`}
                      >
                        빼기
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <p className="text-[12px] text-slate-500">
                    파일마다 하루 점검 횟수를 1회 써요 · 한 번에 {MAX_FILES}개까지
                  </p>
                  <button type="button" onClick={start} className={`${BTN_MD} ${BTN_PRIMARY}`}>
                    {picked.length > 1 ? `${picked.length}개 점검 시작` : "점검 시작"}
                  </button>
                </div>
              </section>
            )}
            <div className="mt-3">
              <ContributeCheck checked={contribute} onChange={setContribute} />
            </div>
          </>
        )}
        {user && batch && (
          <>
            {batch.files.length > 1 && (
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <div role="tablist" aria-label="점검한 파일" className="-mx-4 flex flex-1 gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
                  {batch.files.map((f, i) => {
                    const s = statuses[i] ?? { state: "waiting" };
                    const label = s.state === "result" ? `${s.count ?? 0}건` : TAB_STATE[s.state];
                    return (
                      <button
                        key={i}
                        type="button"
                        role="tab"
                        aria-selected={i === tab}
                        onClick={() => setTab(i)}
                        className={`flex max-w-[16rem] shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-[14px] font-semibold transition ${
                          i === tab ? "bg-slate-950 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-950"
                        }`}
                      >
                        <span className="truncate">{f.name}</span>
                        <span className={`shrink-0 text-[12px] ${i === tab ? "text-slate-300" : "text-slate-400"}`}>{label}</span>
                      </button>
                    );
                  })}
                </div>
                {running ? (
                  <button type="button" onClick={cancel} className={`${BTN_SM} ${BTN_GHOST}`}>
                    남은 파일 취소
                  </button>
                ) : (
                  <button type="button" onClick={() => backToPick()} className={`${BTN_SM} ${BTN_SECONDARY}`}>
                    새 문서 올리기
                  </button>
                )}
              </div>
            )}
            {batch.files.map((f, i) => (
              <div key={`${batch.id}-${i}`} hidden={i !== tab}>
                <FileReview
                  file={f}
                  contribute={contribute}
                  go={i === next}
                  stopAll={stopAll}
                  onStatus={(s) => setStatuses((prev) => prev.map((p, j) => (j === i ? s : p)))}
                  onCancel={batch.files.length > 1 ? undefined : cancel}
                  onReset={batch.files.length > 1 ? undefined : () => backToPick()}
                />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
