"use client";

// 로그인한 계정이 업무 메뉴를 열면 하루 한 번 '열기'를 남긴다(내용 없음) — 관리자 패널 '메뉴별 사용 현황'.
// 업무 메뉴는 로그인해야 쓰므로 로그인하지 않은 방문은 세지 않는다(방문자 수는 VisitTracker).

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import { menuOf, trackOpen } from "@/lib/usage";

export default function UsageTracker() {
  const pathname = usePathname();
  const { user } = useAuth();
  const email = user?.email;
  useEffect(() => {
    const menu = menuOf(pathname);
    if (menu && email) trackOpen(menu, email);
  }, [pathname, email]);
  return null;
}
