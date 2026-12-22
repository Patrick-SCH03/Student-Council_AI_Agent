"use client";

// 방문자별 규정 질문 횟수 (어제까지 30일, 관리자 제외). 규정 질문은 익명이라 횟수만 본다 — 오늘 질문·마지막 날짜를 넣으면
// '최근 질의'와 맞춰 누구의 질문인지 드러난다(db.visitor_questions).

import { useState } from "react";

import { fmt } from "@/lib/format";

import { CARD_SHADOW } from "./parts";

export type VisitorStats = {
  visitors: number;
  returning: number;
  uses: number;
  rows: { no: number; uses: number; uses_7d: number; days: number; errors: number }[];
};

const FIRST = 10;

export default function VisitorQuestions({ data }: { data: VisitorStats }) {
  const [all, setAll] = useState(false);
  const rows = all ? data.rows : data.rows.slice(0, FIRST);
  return (
    <div className={`mt-4 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 ${CARD_SHADOW}`}>
      <p className="text-sm font-bold text-slate-800">
        방문자별 규정 질문
        <span className="ml-2 text-xs font-medium text-slate-500">
          어제까지 30일 · {fmt(data.visitors)}명이 {fmt(data.uses)}회 · 이틀 이상 질문한 방문자 {fmt(data.returning)}명
        </span>
      </p>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm font-medium text-slate-500">어제까지 30일 동안 질문이 없어요.</p>
      ) : (
        <table aria-label="방문자별 규정 질문 횟수" className="mt-3 w-full text-left text-xs">
          <thead className="text-slate-500">
            <tr>
              <th scope="col" className="py-1.5 font-medium">방문자</th>
              <th scope="col" className="py-1.5 text-right font-medium">30일 질문</th>
              <th scope="col" className="py-1.5 text-right font-medium">최근 7일</th>
              <th scope="col" className="py-1.5 text-right font-medium">질문한 날</th>
              <th scope="col" className="py-1.5 text-right font-medium">실패</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
            {rows.map((v) => (
              <tr key={v.no}>
                <td className="py-2 font-semibold text-slate-800">방문자 {v.no}</td>
                <td className="py-2 text-right font-semibold text-slate-800">{fmt(v.uses)}회</td>
                <td className="py-2 text-right">{fmt(v.uses_7d)}회</td>
                <td className="py-2 text-right">{fmt(v.days)}일</td>
                <td className={`py-2 text-right ${v.errors ? "font-bold text-rose-600" : ""}`}>{fmt(v.errors)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.rows.length > FIRST && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="mt-2 text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          {all ? "접기" : `${fmt(data.rows.length)}명까지 보기`}
        </button>
      )}
      <p className="mt-3 text-[11px] font-medium text-slate-500">
        {data.visitors > data.rows.length && `질문이 많은 ${fmt(data.rows.length)}명만 보여요. `}
        규정 질문은 익명이라 계정과 잇지 않고, 오늘 질문은 내일부터 세요. 같은 사람도 기기·브라우저가 다르거나 저장소를 비우면 다른 방문자로
        세고, 번호는 오래된 기록이 지워지면 바뀔 수 있어요.
      </p>
    </div>
  );
}
