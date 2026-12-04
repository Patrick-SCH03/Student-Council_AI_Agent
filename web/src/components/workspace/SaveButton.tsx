"use client";

// '작업함에 저장' — 결과 화면(기획·검토·회의록) 공통. 이 브라우저에 계정별로 남는다.

import { useState } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import { BTN_MD, BTN_SECONDARY } from "@/lib/ui";
import { trackUse } from "@/lib/usage";
import { type WorkKind, saveWork } from "@/lib/workspace";

/** 작업함 종류 → 사용 기록 (회의록 정리는 행정 서식 작성 안에 있다) */
const SAVE_USE: Record<WorkKind, string> = { plan: "plan-save", review: "review-save", minutes: "write-minutes-save" };

export default function SaveButton({ kind, title, text, disabled }: { kind: WorkKind; title: string; text: string; disabled?: boolean }) {
  const { user } = useAuth();
  const [state, setState] = useState<"idle" | "saved" | "failed">("idle");
  if (!user) return null;
  return (
    <button
      type="button"
      disabled={disabled || state === "saved"}
      onClick={() => {
        const ok = saveWork(user.email, { kind, title, text });
        trackUse(SAVE_USE[kind], !ok); // 작업함에 저장했는지(제목·내용은 안 보냄)
        setState(ok ? "saved" : "failed");
      }}
      className={`${BTN_MD} ${BTN_SECONDARY}`}
    >
      {state === "saved" ? "작업함에 저장했어요" : state === "failed" ? "저장하지 못했어요" : "작업함에 저장"}
    </button>
  );
}
