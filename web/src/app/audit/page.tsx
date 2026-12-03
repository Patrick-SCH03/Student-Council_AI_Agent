"use client";

// 정기감사 대비 (2026-12-03 오픈): 감사특별위원회가 준 폴더 양식 기준으로 제출 zip을 칸마다 점검한다.
// 폴더·파일 이름은 브라우저 안에서만 쓰고, 양식·정산서·출납부 엑셀·영수증 사진만 서버가 읽는다(저장 안 함).
// 예/아니오 자가진단 질문은 2026-12-02 사용자 결정으로 뺐다.

import AuditKit from "@/components/audit/AuditKit";
import RequireLogin from "@/components/auth/RequireLogin";
import PageHeader from "@/components/shell/PageHeader";
import { PAGE } from "@/lib/ui";

export default function AuditPage() {
  return (
    <div className={PAGE}>
      <PageHeader title="정기감사 대비" desc="제출할 감사 자료를 받은 폴더 양식에 맞춰 칸마다 점검해요." />
      <RequireLogin>
        <AuditKit />
      </RequireLogin>
    </div>
  );
}
