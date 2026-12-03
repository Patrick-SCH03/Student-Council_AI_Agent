"use client";

// 업무 도구 사용 지표와 점검 종류별 건수 (최근 30일). 내용·계정 없이 세기만 한 것 — 어느 기능이 많이 쓰이고,
// 어디서 실패·지연이 나고, 어떤 점검이 자주 걸리는지(오탐 후보) 보는 용도다 (2026-12-03, 동의 없이 하는 개선).

import { fmt, usd } from "@/lib/format";

import { CARD_SHADOW } from "./parts";

export type ToolRow = {
  route: string;
  uses: number;
  errors: number;
  avg_elapsed: number | null;
  max_elapsed: number | null;
  cost_usd: number;
  users: number;
};
export type FindingRow = { route: string; code: string; level: string; n: number };

const TOOL_LABELS: Record<string, string> = {
  "review-extract": "문서 검토 · 읽기",
  "review-check": "문서 검토 · 다시 점검",
  "review-notes": "문서 검토 · 규정 메모",
  "review-fix": "문서 검토 · 고치는 방법",
  "review-plan": "사업계획서 작성 · 초안",
  "review-plan-suggest": "사업계획서 작성 · AI 초안 칸",
  "review-minutes": "회의록 정리",
  "review-law-ask": "법령 더 물어보기",
  "review-notice-draft": "공고문 → 공지",
  "review-audit-read": "정기감사 · 파일 읽기",
  "review-audit-form": "정기감사 · 양식",
  "review-audit-settle": "정기감사 · 정산서",
  "review-audit-card": "정기감사 · 거래내역",
  "review-audit-receipt": "정기감사 · 영수증 금액",
  "review-audit-content": "정기감사 · 내용 점검",
  "review-audit-cross": "정기감사 · 대조",
};

export const toolLabel = (route: string) => TOOL_LABELS[route] ?? route.replace(/^review-/, "");

const secs = (v: number | null) => (v == null ? "-" : `${v.toFixed(1)}초`);

export default function ToolUsage({ tools, findings }: { tools: ToolRow[]; findings: FindingRow[] }) {
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <div className={`overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 ${CARD_SHADOW}`}>
        <p className="text-sm font-bold text-slate-800">
          업무 도구 사용
          <span className="ml-2 text-xs font-medium text-slate-500">최근 30일 · 내용 없이 횟수만</span>
        </p>
        {tools.length === 0 ? (
          <p className="mt-4 text-sm font-medium text-slate-500">아직 기록이 없어요.</p>
        ) : (
          <table className="mt-3 w-full text-left text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1.5 font-medium">기능</th>
                <th className="py-1.5 text-right font-medium">횟수</th>
                <th className="py-1.5 text-right font-medium">실패</th>
                <th className="py-1.5 text-right font-medium">평균·최대</th>
                <th className="py-1.5 text-right font-medium">비용</th>
                <th className="py-1.5 text-right font-medium">계정</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
              {tools.map((t) => (
                <tr key={t.route}>
                  <td className="py-1.5 font-semibold text-slate-800">{toolLabel(t.route)}</td>
                  <td className="py-1.5 text-right">{fmt(t.uses)}</td>
                  <td className={`py-1.5 text-right ${t.errors ? "font-bold text-rose-600" : ""}`}>{fmt(t.errors)}</td>
                  <td className="py-1.5 text-right">
                    {secs(t.avg_elapsed)} · {secs(t.max_elapsed)}
                  </td>
                  <td className="py-1.5 text-right">{usd(t.cost_usd)}</td>
                  <td className="py-1.5 text-right">{fmt(t.users)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className={`overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 ${CARD_SHADOW}`}>
        <p className="text-sm font-bold text-slate-800">
          점검 종류별 건수
          <span className="ml-2 text-xs font-medium text-slate-500">최근 30일 · 자주 걸리면 오탐인지 살펴보기</span>
        </p>
        {findings.length === 0 ? (
          <p className="mt-4 text-sm font-medium text-slate-500">아직 기록이 없어요.</p>
        ) : (
          <table className="mt-3 w-full text-left text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1.5 font-medium">기능</th>
                <th className="py-1.5 font-medium">점검</th>
                <th className="py-1.5 font-medium">단계</th>
                <th className="py-1.5 text-right font-medium">건수</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
              {findings.map((f) => (
                <tr key={`${f.route}|${f.code}|${f.level}`}>
                  <td className="py-1.5 text-slate-500">{toolLabel(f.route)}</td>
                  <td className="py-1.5 font-mono text-[11px] text-slate-800">{f.code}</td>
                  <td className="py-1.5">{f.level}</td>
                  <td className="py-1.5 text-right">{fmt(f.n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
