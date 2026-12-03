"use client";

// 내 작업함 아래: 서비스 개선 선택 동의 켜기·끄기, 보관된 자료 수와 모두 지우기 (동의 철회).
// 끄면 앞으로 보관하지 않고, 이미 보관한 자료는 '모두 지우기'로 지운다.

import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import { fetchMyContributions, withdrawContributions } from "@/lib/contrib";
import { BTN_SM, BTN_SECONDARY } from "@/lib/ui";

import { ConsentText } from "./ContributePrompt";

export default function MyContributions() {
  const { user, contribute } = useAuth();
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetchMyContributions().then(
      (r) => setCount(r.count),
      () => setCount(null),
    );
  }, []);

  if (!user) return null;
  const on = !!user.contribute;

  const toggle = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await contribute(!on);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "저장하지 못했어요.");
    }
    setBusy(false);
  };

  return (
    <div className="mt-8 rounded-2xl border border-slate-200 p-4 text-[14px] text-slate-600">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <p id="contribute-label" className="font-semibold text-slate-900">
            [선택] 서비스 개선에 쓰도록 허락
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-slate-500">
            <ConsentText />
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="contribute-label"
          disabled={busy}
          onClick={toggle}
          className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${on ? "bg-slate-950" : "bg-slate-300"}`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[left] ${on ? "left-6" : "left-1"}`}
          />
        </button>
      </div>
      {!!count && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
          <p className="flex-1">허락한 자료 {count}건이 가명 처리돼 보관돼 있어요.</p>
          <button
            type="button"
            onClick={async () => {
              if (!confirm(`개선 자료 ${count}건을 모두 지울까요? 되돌릴 수 없어요.`)) return;
              try {
                await withdrawContributions();
                setCount(0);
              } catch (e) {
                setMessage(e instanceof Error ? e.message : "지우지 못했어요.");
              }
            }}
            className={`${BTN_SM} ${BTN_SECONDARY}`}
          >
            모두 지우기
          </button>
        </div>
      )}
      {message && (
        <p role="alert" className="mt-2 text-[13px] font-medium text-rose-600">
          {message}
        </p>
      )}
    </div>
  );
}
