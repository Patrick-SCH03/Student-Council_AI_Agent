"use client";

// 영수증 파일 자동 정리 — 영수증철 표에 맞춰 'N 사업명/N-k.jpg'로 옮길 안을 보여 주고, 확인한 것만 칸에 반영한다.
// 파일은 서버로 보내지 않는다(이름 바꾸기는 브라우저 안). '사진 금액으로 짝 맞추기'를 누른 사진만 AI가 금액을 읽는다(장당 약 $0.0002).

import { useEffect, useMemo, useRef, useState } from "react";

import { Spinner } from "@/components/chat/parts";
import { type AuditForm, type SlotPart, readReceipt, shrinkImage } from "@/lib/auditkit";
import { won } from "@/lib/format";
import { type Move, type Target, type Why, applyMoves, folderNamer, photosToRead, planMoves, targetsOf, withPaths } from "@/lib/receipt-organize";
import { BTN_SM, BTN_PRIMARY, BTN_SECONDARY, INPUT } from "@/lib/ui";
import { trackUse } from "@/lib/usage";

const WHY: Record<Why, [string, string]> = {
  named: ["이름의 번호", "bg-emerald-100 text-emerald-800"],
  folder: ["폴더와 번호가 달라요", "bg-amber-100 text-amber-800"],
  absent: ["영수증철에 없는 번호", "bg-amber-100 text-amber-800"],
  amount: ["사진 금액 일치", "bg-emerald-100 text-emerald-800"],
  order: ["이름 순서로 추정", "bg-amber-100 text-amber-800"],
  none: ["직접 골라 주세요", "bg-slate-100 text-slate-600"],
};
const MAX_PHOTOS = 300;
const MAX_FAILS = 3; // 연속으로 못 읽으면 그만 읽는다 (연결이 끊긴 채 한도만 쓰지 않게)
const MAX_OPTIONS = 200; // 자리 고르기 목록 상한 — 넘으면 같은 사업의 자리만
/** 영수증철 줄·사진의 금액 — 없으면 '금액 없음' (format.won은 '—') */
const amountText = (n: number | null) => (n === null ? "금액 없음" : won(n));
/** 체크는 '이 파일을 이 자리로'에 묶는다 — 금액을 읽어 자리가 바뀌면 확인한 적 없는 것이 되게 */
const pair = (m: Move) => `${m.path}\u0000${m.target}`;

/** 고른 자리·체크 — 다시 점검해 영수증철 표가 바뀌면 통째로 버린다 */
type Choice = { books: unknown; pick: Record<string, string>; check: Record<string, boolean> };
const NO_PICK: Record<string, string> = {};
const NO_CHECK: Record<string, boolean> = {};

export default function ReceiptOrganizer({
  part,
  form,
  read,
  busy,
  onReading,
  onApply,
}: {
  part: SlotPart;
  form: AuditForm | null;
  read: (path: string) => Promise<Blob>;
  busy: boolean;
  onReading: (on: boolean) => void;
  onApply: (next: SlotPart, count: number) => void;
}) {
  const plan = useMemo(() => form?.overview.map((r) => ({ no: r.no, name: r.name })) ?? [], [form]);
  const books = useMemo(() => form?.receipts ?? [], [form]);
  const targets = useMemo(() => targetsOf(books), [books]);
  const [amounts, setAmounts] = useState<Record<string, number | null>>({});
  const [choice, setChoice] = useState<Choice>({ books, pick: {}, check: {} });
  const fresh = choice.books === books;
  const pick = fresh ? choice.pick : NO_PICK;
  const check = fresh ? choice.check : NO_CHECK;
  const update = (p: Record<string, string>, c: Record<string, boolean>) => setChoice({ books, pick: p, check: c });
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState("");
  const stop = useRef<AbortController | null>(null);

  // 화면을 떠나면 읽던 사진을 멈추고, 부모의 '작업 중'도 푼다
  useEffect(
    () => () => {
      stop.current?.abort();
      onReading(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 마운트·언마운트 한 번
    [],
  );

  const moves: Move[] = useMemo(() => {
    const base = planMoves(part, plan, books, amounts).map((m) => (m.path in pick ? { ...m, target: pick[m.path] } : m));
    return withPaths(base, part, folderNamer(part, plan, books));
  }, [part, plan, books, amounts, pick]);
  const checked = (m: Move) => !!m.to && (check[pair(m)] ?? (m.path in pick || m.why === "named" || m.why === "amount"));
  const chosen = moves.filter(checked);
  const toRead = photosToRead(moves).filter((m) => !(m.path in amounts)).slice(0, MAX_PHOTOS);
  const optionsFor = (m: Move): Target[] => {
    if (targets.length <= MAX_OPTIONS) return targets;
    const biz = m.target.split("-")[0];
    const same = biz ? targets.filter((t) => String(t.biz) === biz) : [];
    return same.length ? same : targets.slice(0, MAX_OPTIONS);
  };

  if (!moves.length) return null;

  const readAmounts = async () => {
    const ctrl = new AbortController();
    stop.current = ctrl;
    setReading(true);
    onReading(true);
    setNote("");
    const got: Record<string, number | null> = { ...amounts };
    let fails = 0;
    try {
      for (const m of toRead) {
        if (ctrl.signal.aborted) break;
        try {
          const r = await readReceipt(await shrinkImage(await read(m.path)), ctrl.signal);
          got[m.path] = r.total; // 읽었지만 금액이 없으면 null — 다시 읽지 않는다
          fails = 0;
        } catch (e) {
          if (ctrl.signal.aborted) break;
          // 실패한 사진은 적어 두지 않는다 — 다음에 다시 읽을 수 있게
          const msg = e instanceof Error ? e.message : "";
          if (/한도/.test(msg)) {
            setNote(msg);
            break;
          }
          if (++fails >= MAX_FAILS) {
            setNote("사진을 연달아 읽지 못해 멈췄어요. 잠시 뒤 다시 눌러 주세요.");
            break;
          }
          continue;
        }
        setAmounts({ ...got });
      }
    } finally {
      setReading(false);
      onReading(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[14px] font-bold text-slate-900">영수증 자동 정리 · {moves.length}개</p>
        <p className="text-[12px] text-slate-500">체크한 것만 바꿔요. 파일은 서버로 보내지 않아요. 정리를 다 끝낸 뒤 다시 점검해 주세요.</p>
      </div>
      {!form && (
        <p className="mt-1 text-[12px] text-amber-700">
          &lsquo;내용까지 점검&rsquo;을 먼저 하면 감사 자료 양식의 영수증철 표로 번호를 맞춰요. 지금은 이름에 번호가 있는 파일만 옮겨요.
        </p>
      )}
      <ul className="mt-2 max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
        {moves.map((m) => {
          const [label, tone] = m.path in pick ? (pick[m.path] ? ["직접 고름", WHY.named[1]] : WHY.none) : WHY[m.why];
          const options = optionsFor(m);
          return (
            <li key={m.path} className="rounded-xl bg-white px-3 py-2 text-[13px] ring-1 ring-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`${m.from} 반영`}
                  disabled={!m.to}
                  checked={checked(m)}
                  onChange={(e) => update(pick, { ...check, [pair(m)]: e.target.checked })}
                  className="h-4 w-4 accent-slate-900"
                />
                <span className="min-w-0 flex-1 truncate text-slate-600" title={m.from}>
                  {m.from}
                </span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${tone}`}>{label}</span>
              </div>
              {targets.length > 0 || m.target ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 pl-6">
                  <span aria-hidden className="text-slate-400">→</span>
                  <select
                    aria-label={`${m.from}의 영수증철 자리`}
                    value={m.target}
                    onChange={(e) => {
                      const target = e.target.value;
                      update({ ...pick, [m.path]: target }, { ...check, [`${m.path}\u0000${target}`]: !!target });
                    }}
                    className={`${INPUT} h-8 w-auto max-w-[60%] py-0 text-[13px]`}
                  >
                    <option value="">자리 고르기</option>
                    {m.target && !options.some((t) => t.id === m.target) && <option value={m.target}>{m.target}</option>}
                    {options.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.id} · {amountText(t.amount)}
                      </option>
                    ))}
                  </select>
                  {m.to && <span className="truncate font-semibold text-slate-900">{m.to}</span>}
                  {m.path in amounts && <span className="text-[12px] text-slate-400">사진 {amountText(amounts[m.path])}</span>}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || reading || !chosen.length}
          onClick={() => {
            onApply(applyMoves(part, chosen), chosen.length);
            trackUse("audit-organize");
            update({}, {});
          }}
          className={`${BTN_SM} ${BTN_PRIMARY}`}
        >
          체크한 {chosen.length}개 반영
        </button>
        {form && toRead.length > 0 && (
          <button type="button" disabled={busy || reading} onClick={readAmounts} className={`${BTN_SM} ${BTN_SECONDARY}`}>
            사진 {toRead.length}장 금액으로 짝 맞추기 (AI)
          </button>
        )}
        {reading && (
          <>
            <Spinner />
            <button type="button" onClick={() => stop.current?.abort()} className={`${BTN_SM} ${BTN_SECONDARY}`}>
              그만 읽기
            </button>
          </>
        )}
      </div>
      {note && (
        <p role="alert" className="mt-2 text-[13px] text-rose-600">
          {note}
        </p>
      )}
    </div>
  );
}
