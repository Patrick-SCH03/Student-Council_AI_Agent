"use client";

// 정기감사 대비 (2026-12-03 오픈): 제출 자료 12종을 칸마다 넣고 칸별로 점검한다(같은 날 고정 12칸으로 바꿈).
// 폴더·파일 이름은 브라우저 안에서만 쓰고, 양식·정산서·출납부 엑셀·영수증 사진만 서버가 읽는다(저장 안 함).
// 예/아니오 자가진단 질문은 2026-12-02 사용자 결정으로 뺐다.

import AuditKit from "@/components/audit/AuditKit";
import RequireLogin from "@/components/auth/RequireLogin";
import PageHeader from "@/components/shell/PageHeader";
import { PAGE } from "@/lib/ui";

export default function AuditPage() {
  return (
    <div className={PAGE}>
      <PageHeader title="정기감사 대비" desc="제출 자료 12종을 칸마다 넣으면 빠진 것과 칸별 문제를 알려 드려요." />
      <RequireLogin>
        <AuditKit />
      </RequireLogin>
    </div>
  );
}
