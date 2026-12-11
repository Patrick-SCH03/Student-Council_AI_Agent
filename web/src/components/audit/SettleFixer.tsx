"use client";

// 정산서 엑셀 고쳐 받기 — 점검에서 답이 정해진 칸(차액·계 함수, 날짜로 바뀐 영수증번호)을 원본 사본에 고쳐 내려받는다.
// 파일은 서버로 다시 보내지 않는다(고치기는 브라우저 안). 어느 쪽이 맞는지 모르는 것(사업 합계)은 기본으로 고르지 않는다.

import { useState } from "react";

import { Spinner } from "@/components/chat/parts";
import type { CellFix, SlotFile } from "@/lib/auditkit";
import { saveBlob } from "@/lib/office/download";
import { BTN_SM, BTN_PRIMARY } from "@/lib/ui";
import { trackUse } from "@/lib/usage";

const keyOf = (f: CellFix) => `${f.code}\u0000${f.sheet}!${f.cell}`;
/** 체크 — 다시 점검해 고칠 목록이 바뀌면 통째로 버린다 */
type Choice = { fixes: CellFix[]; check: Record<string, boolean> };

export default function SettleFixer({
  fixes,
  file,
  read,
  busy,
}: {
  fixes: CellFix[];
  file: SlotFile;
  read: (path: string) => Promise<Blob>;
  busy: boolean;
}) {
  const [choice, setChoice] = useState<Choice>({ fixes, check: {} });
  const check = choice.fixes === fixes ? choice.check : {};
  const [working, setWorking] = useState(false);
  // 안내도 이 고칠 목록에 묶는다 — 다시 점검해 목록이 바뀌면 옛 안내를 보이지 않는다
  const [saved, setSaved] = useState<{ fixes: CellFix[]; ok: boolean; text: string } | null>(null);
  const note = saved?.fixes === fixes ? saved : null;
  const setNote = (n: { ok: boolean; text: string } | null) => setSaved(n && { fixes, ...n });
  const checked = (f: CellFix) => check[keyOf(f)] ?? f.on;
  const chosen = fixes.filter(checked);
  const macro = /\.xlsm$/i.test(file.rel);

  const make = async () => {
    setWorking(true);
    setNote(null);
    try {
      const { fixedName, fixedWorkbook } = await import("@/lib/settle-fix");
      const out = await fixedWorkbook(await (await read(file.path)).arrayBuffer(), chosen);
      const skipped = out.skipped.map((s) => `${s.fix.cell} ${s.reason}`);
      if (!out.blob) {
        setNote({ ok: false, text: `고친 칸이 없어요. ${skipped.slice(0, 3).join(" · ")}` });
        trackUse("audit-settle-fix", true);
        return;
      }
      saveBlob(out.blob, fixedName(file.rel));
      trackUse("audit-settle-fix");
      setNote({
        ok: true,
        text:
          `${out.done.length}칸을 고친 사본을 받았어요. 엑셀에서 열어 확인한 뒤 이 칸에 다시 넣고 점검해 보세요.` +
          (out.drawings ? " 그림·도형·피벗 표 같은 개체가 있는 파일이라 사본에서 빠졌을 수 있어요. 함께 확인해 주세요." : "") +
          (skipped.length ? ` 그대로 둔 칸: ${skipped.slice(0, 3).join(" · ")}${skipped.length > 3 ? ` 외 ${skipped.length - 3}칸` : ""}` : ""),
      });
    } catch {
      trackUse("audit-settle-fix", true);
      setNote({ ok: false, text: "엑셀을 고치지 못했어요. 엑셀에서 .xlsx로 다시 저장한 뒤 시도해 주세요." });
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] font-bold text-slate-900">정산서 고쳐 받기 · {fixes.length}칸</p>
        <p className="text-[12px] text-slate-500">원본은 그대로 두고 고친 사본을 받아요. 파일은 서버로 다시 보내지 않아요.</p>
      </div>
      <ul className="mt-2 max-h-[360px] space-y-1.5 overflow-y-auto pr-1">
        {fixes.map((f) => (
          <li key={keyOf(f)} className="rounded-xl bg-white px-3 py-2 text-[13px] ring-1 ring-slate-100">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={checked(f)}
                onChange={(e) => setChoice({ fixes, check: { ...check, [keyOf(f)]: e.target.checked } })}
                className="mt-0.5 h-4 w-4 shrink-0 accent-slate-900"
              />
              <span className="min-w-0">
                <span className="font-semibold text-slate-900">{f.title}</span>
                {!f.on && <span className="ml-1.5 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">확인하고 고르기</span>}
                <span className="block text-[12px] text-slate-500">
                  {f.sheet} {f.cell} · {f.detail}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || working || macro || !chosen.length} onClick={make} className={`${BTN_SM} ${BTN_PRIMARY}`}>
          체크한 {chosen.length}칸 고친 엑셀 받기
        </button>
        {working && <Spinner />}
        {macro && <span className="text-[12px] text-amber-700">매크로가 든 파일(.xlsm)은 고쳐 받기를 지원하지 않아요. 표의 칸을 직접 고쳐 주세요.</span>}
      </div>
      {note && (
        <p role={note.ok ? "status" : "alert"} className={`mt-2 text-[13px] ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>
          {note.text}
        </p>
      )}
    </div>
  );
}
