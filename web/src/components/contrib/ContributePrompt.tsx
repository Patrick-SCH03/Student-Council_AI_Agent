"use client";

// 서비스 개선 선택 동의 — 로그인 뒤 한 번만 묻는다(2026-12-03 사용자 결정, 화면마다 있던 체크 칸을 대신함).
// 허락하지 않아도 모든 기능을 똑같이 쓰고(개인정보 보호법 제22조⑤), 내 작업함에서 언제든 바꾼다.
// 두 버튼은 같은 무게로 둔다 — 한쪽을 눈에 띄게 하면 고르도록 떠미는 것이 된다.

import Link from "next/link";
import { useState } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import { BTN_MD, BTN_SECONDARY } from "@/lib/ui";

/**
 * 무엇을 허락하는지. 허락을 받는 자리(묻는 카드, 꺼진 스위치)는 제15조② 네 가지(목적·항목·기간·거부권)와
 * 범위·철회를 짧게 모두 담고, 이미 켠 스위치(short)는 한 줄만 둔다 — 자세한 것은 방침 (12-03 사용자: 글이 너무 많음)
 */
export function ConsentText({ short = false }: { short?: boolean }) {
  return (
    <>
      {short
        ? "넣은 글과 결과를 개인정보를 가려 1년 보관하고 점검 개선에 써요."
        : "문서 검토·사업계획서 작성·회의록 정리에 넣은 글과 결과를 개인정보를 가려 1년 보관하고 점검 개선에 써요. 허락하지 않아도 모든 기능을 똑같이 쓰고, 내 작업함에서 언제든 꺼요."}{" "}
      <Link href="/privacy" className="font-semibold text-indigo-600 hover:underline">
        자세히
      </Link>
    </>
  );
}

export default function ContributePrompt() {
  const { user, contribute } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user || user.contribute_asked) return null;

  const choose = async (agree: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await contribute(agree); // 답하면 contribute_asked가 켜져 카드가 사라진다
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4 print:hidden">
    <section
      aria-label="서비스 개선 동의"
      className="rounded-2xl border border-slate-200 bg-white p-4 text-[14px] text-slate-700 shadow-sm"
    >
      <p className="font-bold text-slate-950">[선택] 서비스 개선에 함께해 주실래요?</p>
      <p className="mt-1 text-[13px] leading-relaxed text-slate-600">
        <ConsentText />
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto text-[13px] font-semibold text-rose-600">
            {error}
          </p>
        )}
        <button type="button" disabled={busy} onClick={() => choose(false)} className={`${BTN_MD} ${BTN_SECONDARY}`}>
          허락 안 함
        </button>
        <button type="button" disabled={busy} onClick={() => choose(true)} className={`${BTN_MD} ${BTN_SECONDARY}`}>
          허락해요
        </button>
      </div>
    </section>
    </div>
  );
}
