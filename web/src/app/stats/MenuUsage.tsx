"use client";

// 사이드바 업무 메뉴별 사용 현황 (최근 30일, 관리자 계정 제외). 내용·계정 이름 없이 세기만 한 것(db.menu_usage) —
// 어느 메뉴를 몇 명이 열고, 실제로 결과물을 만들거나 AI를 썼는지, 메뉴 안에서 어떤 기능을 썼는지 본다.

import { Fragment, useState } from "react";

import { fmt, usd } from "@/lib/format";
import { MENU_LABELS, featureLabel } from "@/lib/tool-labels";

import { CARD_SHADOW, DailyBars } from "./parts";

/** kind: ai(서버 처리)·use(화면 동작)·view(화면 보기 — '사용'에 안 셈) — db.menu_of */
export type Feature = { route: string; kind: "ai" | "use" | "view"; n: number; users: number; errors: number };
export type MenuRow = {
  menu: string;
  opened: number;
  users: number;
  uses: number;
  ai_calls: number;
  errors: number;
  cost_usd: number;
  uses_7d: number;
  features: Feature[];
};
export type MenuStats = { menus: MenuRow[]; daily: { date: string; by: Record<string, number> }[] };

function Features({ list }: { list: Feature[] }) {
  return (
    <ul className="mt-2 space-y-1 rounded-xl bg-slate-50 px-3 py-2">
      {list.map((f) => (
        <li key={f.route} className="flex items-baseline justify-between gap-3 text-[11px]">
          <span className={f.kind === "view" ? "text-slate-500" : "font-medium text-slate-700"}>{featureLabel(f.route)}</span>
          <span className="shrink-0 tabular-nums text-slate-500">
            {fmt(f.n)}회 · {fmt(f.users)}명{f.errors ? <b className="text-rose-600"> · 실패 {fmt(f.errors)}</b> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function MenuUsage({ data }: { data: MenuStats }) {
  const [open, setOpen] = useState<string | null>(null);
  const daily = data.daily.map((d) => {
    const total = Object.values(d.by).reduce((a, b) => a + b, 0);
    const parts = Object.entries(d.by).map(([m, n]) => `${MENU_LABELS[m] ?? m} ${n}`);
    return { date: d.date, value: total, tooltip: `${d.date} · ${total}회 (${parts.join(", ")})` };
  });
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-3">
      <div className={`overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2 ${CARD_SHADOW}`}>
        <p className="text-sm font-bold text-slate-800">
          메뉴별 사용 현황
          <span className="ml-2 text-xs font-medium text-slate-500">최근 30일 · 관리자 계정 제외 · 내용 없이 횟수만</span>
        </p>
        <table className="mt-3 w-full text-left text-xs">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1.5 font-medium">메뉴</th>
              <th className="py-1.5 text-right font-medium" title="메뉴를 연 계정 수">연 계정</th>
              <th className="py-1.5 text-right font-medium" title="결과물을 만들거나(받기·복사·저장) AI를 쓴 계정 수">쓴 계정</th>
              <th className="py-1.5 text-right font-medium" title="AI·서버 처리 + 받기·복사·저장 등 기능을 쓴 횟수(화면 보기는 빼고)">사용</th>
              <th className="py-1.5 text-right font-medium">최근 7일</th>
              <th className="py-1.5 text-right font-medium">실패</th>
              <th className="py-1.5 text-right font-medium">AI 비용</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
            {data.menus.map((m) => {
              const shown = open === m.menu;
              return (
                <Fragment key={m.menu}>
                  <tr className="align-top">
                    <td className="py-2">
                      <p className="font-semibold text-slate-800">{MENU_LABELS[m.menu] ?? m.menu}</p>
                      {m.features.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setOpen(shown ? null : m.menu)}
                          aria-expanded={shown}
                          className="mt-0.5 text-left text-[11px] text-slate-500 hover:text-slate-800"
                        >
                          {shown
                            ? "기능 접기"
                            : `${m.features.slice(0, 3).map((f) => `${featureLabel(f.route)} ${fmt(f.n)}`).join(" · ")} · 기능 ${m.features.length}개 보기`}
                        </button>
                      )}
                    </td>
                    <td className="py-2 text-right">{fmt(m.opened)}</td>
                    <td className="py-2 text-right">{fmt(m.users)}</td>
                    <td className="py-2 text-right font-semibold text-slate-800">{fmt(m.uses)}</td>
                    <td className="py-2 text-right">{fmt(m.uses_7d)}</td>
                    <td className={`py-2 text-right ${m.errors ? "font-bold text-rose-600" : ""}`}>{fmt(m.errors)}</td>
                    <td className="py-2 text-right">{m.ai_calls ? usd(m.cost_usd) : "-"}</td>
                  </tr>
                  {shown && (
                    <tr>
                      <td colSpan={7} className="pb-3">
                        <Features list={m.features} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        <p className="mt-3 text-[11px] font-medium text-slate-500">
          메뉴 열기·받기·복사·저장·감사 칸 채우기·점검표 주제는 v3.8.1부터 세요. 그 전에는 AI를 부른 기록만 있어요. 회색 줄은 화면을 본 기록이라 &apos;사용&apos;에 넣지 않아요.
        </p>
      </div>
      <DailyBars title="일별 업무 메뉴 사용 (최근 14일)" unit="회" data={daily} />
    </div>
  );
}
