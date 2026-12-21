"use client";

// 홈의 질문 입력창: 입력한 질문을 규정 질문 화면(/ask?q=…)으로 넘긴다.

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";

import { handOff } from "@/lib/ask-handoff";
import { INPUT_FIELD, INPUT_PILL, SEND_BUTTON } from "@/lib/ui";

export default function AskBox() {
  const router = useRouter();
  const [text, setText] = useState("");

  const submit = () => {
    const q = text.trim().slice(0, 1000);
    if (!q) return;
    handOff(q);
    router.push(`/ask?q=${encodeURIComponent(q)}`);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className={INPUT_PILL}
    >
      <QuestionField value={text} onChange={setText} onEnter={submit} label="규정 질문 입력" />
      <button
        type="submit"
        disabled={!text.trim()}
        aria-label="질문 보내기"
        className={SEND_BUTTON}
      >
        <SendArrow />
      </button>
    </form>
  );
}

const MAX_FIELD_HEIGHT = 168; // 대략 여섯 줄 — 넘으면 입력칸 안에서 스크롤

/** 질문 입력칸 (홈·규정 질문 공통): Enter는 보내기, Shift+Enter는 줄바꿈, 줄 수만큼 높이가 늘어난다.
 *  한글 조합 중 Enter(받침 확정)로 보내지 않게 isComposing을 본다. */
export function QuestionField({
  value,
  onChange,
  onEnter,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter: () => void;
  label: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_FIELD_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_FIELD_HEIGHT ? "auto" : "hidden";
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        onEnter();
      }}
      aria-label={label}
      placeholder="무엇이 궁금하세요?"
      maxLength={1000}
      enterKeyHint="send"
      className={INPUT_FIELD}
    />
  );
}

/** 보내기 화살표 (홈·규정 질문 입력창 공통) */
export function SendArrow() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}
