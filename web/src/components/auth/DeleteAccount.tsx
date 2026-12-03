"use client";

// 내 작업함 맨 아래: 본인 계정 삭제 (법률 검토 12-03 — 탈퇴가 가입보다 어려우면 안 된다).

import { useRouter } from "next/navigation";
import { useState } from "react";

import { BTN_GHOST, BTN_SM } from "@/lib/ui";

import { useAuth } from "./AuthProvider";

export default function DeleteAccount() {
  const { user, remove } = useAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!user) return null;
  const run = async () => {
    const ok = confirm(
      `${user.email} 계정을 지울까요?\n\n공문 번호 대장과 서비스 개선에 허락한 자료가 함께 지워지고, 이 브라우저의 내 작업함·기구 정보도 지워져요. 되돌릴 수 없어요. 다시 로그인하면 새 계정으로 시작해요.`,
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await remove();
      router.replace("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "계정을 지우지 못했어요.");
      setBusy(false);
    }
  };
  return (
    <div className="mt-10 border-t border-slate-200 pt-4 text-[13px] text-slate-500">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1">계정을 지우면 서버에 남은 계정 정보·공문 번호 대장·개선용 자료가 바로 지워져요.</p>
        <button type="button" disabled={busy} onClick={run} className={`${BTN_SM} ${BTN_GHOST} text-rose-600`}>
          계정 삭제
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 font-medium text-rose-600">
          {error}
        </p>
      )}
    </div>
  );
}
