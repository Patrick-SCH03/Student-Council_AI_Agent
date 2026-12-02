"use client";

// 누르면 규정 질문 화면으로 가서 그 질문을 바로 보내는 링크.

import Link from "next/link";

import { handOff } from "@/lib/ask-handoff";

export default function AskLink({ q, className, children }: { q: string; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={{ pathname: "/ask", query: { q } }}
      className={className}
      // 새 탭·새 창으로 여는 클릭은 이 화면에 남으므로 넘기지 않는다
      onClick={(e) => {
        if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) handOff(q);
      }}
    >
      {children}
    </Link>
  );
}
