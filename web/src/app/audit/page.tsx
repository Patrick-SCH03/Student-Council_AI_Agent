"use client";

// 정기감사 대비 (오픈 예정 — 관리자 계정만 미리 쓴다): 감사자료 폴더를 고르면 빠진 제출자료·파일명 문제를 보여 준다.
// 파일 이름은 브라우저 안에서만 쓴다. 금액 문서의 내용 점검만 로그인 후 문서 검토와 같은 방식으로 서버를 거친다.
// 예/아니오 자가진단 질문은 2026-12-02 사용자 결정으로 뺐다.

import { useMemo, useState } from "react";

import AuditFiles, { type Picked } from "@/components/audit/AuditFiles";
import RequireLogin from "@/components/auth/RequireLogin";
import PageHeader from "@/components/shell/PageHeader";
import { useCanPreview } from "@/components/shell/SoonBadge";
import { SUBMISSIONS, matchSubmissions, nameWarnings } from "@/lib/audit";
import { CARD, PAGE, SECTION_TITLE } from "@/lib/ui";

export default function AuditPage() {
  const admin = useCanPreview();
  return (
    <div className={PAGE}>
      <PageHeader
        title="정기감사 대비"
        desc={admin ? "감사자료 폴더를 올리면 빠진 제출자료와 파일 이름을 점검해요." : undefined}
      />
      {admin === undefined ? (
        <div className="mt-6 h-48 animate-pulse rounded-3xl bg-slate-100 motion-reduce:animate-none" />
      ) : admin ? (
        // 관리자 계정(파일럿 테스트)만 실제 화면을 쓴다
        <RequireLogin>
          <AuditContent />
        </RequireLogin>
      ) : (
        <section className={`mt-6 flex flex-col items-center gap-3 px-6 py-14 text-center ${CARD}`}>
          <span className="rounded-full bg-slate-200 px-3 py-1 text-[12px] font-bold text-slate-600">오픈 예정</span>
          <h2 className="text-[18px] font-extrabold tracking-tight text-slate-950">오픈 준비 중이에요</h2>
        </section>
      )}
    </div>
  );
}

/** 로그인 뒤 화면 — 입력 상태를 여기 두어 계정이 바뀌면 RequireLogin이 통째로 새로 만든다 */
function AuditContent() {
  const [picked, setPicked] = useState<Picked[]>([]);

  const files = useMemo(() => picked.map((p) => p.path), [picked]);
  const matched = useMemo(() => matchSubmissions(files), [files]);
  const warnings = useMemo(() => nameWarnings(files), [files]);

  return (
    <>
      <section className={`mt-6 p-5 sm:p-6 ${CARD}`}>
        <h2 className={SECTION_TITLE}>감사자료 첨부</h2>
        <AuditFiles files={picked} onFiles={setPicked} />
      </section>

      {files.length > 0 && (
      <section className={`mt-4 p-5 sm:p-6 ${CARD}`}>
        <h2 className="text-[18px] font-extrabold tracking-tight text-slate-950">점검 결과</h2>

        <h3 className={`mt-4 ${SECTION_TITLE}`}>제출자료 13종</h3>
        {(
          <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {SUBMISSIONS.map((s) => {
              const hit = matched[s.id];
              return (
                <li key={s.id} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-[14px]">
                  <span className="text-slate-800">{s.name}</span>
                  <span className={`shrink-0 text-[12px] font-bold ${hit.length ? "text-emerald-600" : "text-rose-600"}`}>
                    {hit.length ? `있음 ${hit.length}` : "없음"}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {warnings.length > 0 && (
          <>
            <h3 className={`mt-6 ${SECTION_TITLE}`}>파일 이름 고칠 것 {warnings.length}건</h3>
            <ul className="mt-2 space-y-1.5">
              {warnings.map((w, i) => (
                <li key={`${w.file}-${i}`} className="rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2 text-[13px]">
                  <span className="font-semibold text-slate-900">{w.file}</span>
                  <span className="text-slate-600"> — {w.reason}</span>
                </li>
              ))}
            </ul>
          </>
        )}

      </section>
      )}
    </>
  );
}
