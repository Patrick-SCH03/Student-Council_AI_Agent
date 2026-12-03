"use client";

// 정기감사 대비 — 제출 폴더(zip)를 감특위가 준 폴더 양식 기준으로 칸마다 점검한다.
// 폴더 구성·파일 이름은 브라우저 안에서만 본다. 서버로 가는 것: 감사 자료 양식·정산서·금전출납부 파일(확장자만, 원본 저장 안 함),
// 영수증 사진(줄여서, 금액·날짜·상호만 읽음). 명단·통장 사본·계약서 등은 보내지 않는다.

import { useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/AuthProvider";
import { Spinner } from "@/components/chat/parts";
import { nameWarnings } from "@/lib/audit";
import {
  type AuditForm,
  type CardLog,
  DEFAULT_KIT,
  type Item,
  type KitFinding,
  type KitFolder,
  MAX_PICK_FILES,
  type Receipt,
  type Settlement,
  byFolder,
  checkStructure,
  cleanItems,
  contentQuestions,
  crossCheck,
  extOf,
  findUnits,
  loadKit,
  mergeCards,
  parseKit,
  readKitFile,
  readReceipt,
  roleNo,
  saveKit,
  shrinkImage,
  tag,
} from "@/lib/auditkit";
import type { Level } from "@/lib/review";
import { BTN_MD, BTN_PRIMARY, BTN_SECONDARY, BTN_SM, SECTION_TITLE } from "@/lib/ui";
import { listZip, readZipEntry } from "@/lib/zip";

type Source = { name: string; items: Item[]; dirsListed: boolean; read: (path: string) => Promise<Blob> };
type StepState = "wait" | "run" | "done" | "skip" | "error";
type Step = { key: string; label: string; state: StepState; note?: string };

// 맥은 한글 이름을 자모로 나눠(NFD) 준다 — 윈도우·양식 이름과 비교하려면 NFC로 (리뷰 12-03 M3)
const pathOf = (f: File) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).normalize("NFC");
const SERVER_MAX = 15 * 1024 * 1024; // 서버 파일 상한 (review MAX_BYTES)

async function zipSource(file: File): Promise<Source> {
  const entries = await listZip(file);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  return {
    name: file.name,
    items: entries.map((e) => ({ path: e.path, dir: e.dir, size: e.size })),
    dirsListed: true,
    read: async (path) => {
      const e = byPath.get(path);
      if (!e) throw new Error("zip에서 파일을 찾지 못했어요.");
      return new Blob([(await readZipEntry(file, e)) as Uint8Array<ArrayBuffer>]);
    },
  };
}

function fileSource(files: File[], rawDirs: string[] = []): Source {
  if (files.length > MAX_PICK_FILES) throw new Error(`파일이 너무 많아요(${MAX_PICK_FILES}개까지). 제출할 폴더만 골라 주세요.`);
  const dirs = rawDirs.map((d) => d.normalize("NFC"));
  const byPath = new Map(files.map((f) => [pathOf(f), f]));
  return {
    name: pathOf(files[0] ?? new File([], "")).split("/")[0] || "고른 파일",
    items: [...files.map((f) => ({ path: pathOf(f), dir: false, size: f.size })), ...dirs.map((d) => ({ path: d, dir: true, size: 0 }))],
    dirsListed: dirs.length > 0,
    read: async (path) => {
      const f = byPath.get(path);
      if (!f) throw new Error("파일을 찾지 못했어요.");
      return f;
    },
  };
}

/** 끌어다 놓은 폴더를 끝까지 펼친다 — 빈 폴더도 목록에 넣는다('자료 없음' 확인용) */
async function walk(entry: FileSystemEntry, prefix: string, files: File[], dirs: string[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
    files.push(new File([file], file.name, { type: file.type, lastModified: file.lastModified }));
    Object.defineProperty(files[files.length - 1], "webkitRelativePath", { value: `${prefix}${file.name}` });
    return;
  }
  dirs.push(`${prefix}${entry.name}`);
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) break;
    for (const child of batch) await walk(child, `${prefix}${entry.name}/`, files, dirs);
    if (files.length > MAX_PICK_FILES) throw new Error(`파일이 너무 많아요(${MAX_PICK_FILES}개까지). 제출할 폴더만 골라 주세요.`);
  }
}

async function dropSource(e: React.DragEvent): Promise<Source | null> {
  const entries = Array.from(e.dataTransfer.items, (i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  const list = Array.from(e.dataTransfer.files);
  if (list.length === 1 && extOf(list[0].name) === "zip") return zipSource(list[0]);
  if (!entries.length) return list.length ? fileSource(list) : null;
  const files: File[] = [];
  const dirs: string[] = [];
  for (const entry of entries) await walk(entry, "", files, dirs);
  return fileSource(files, dirs);
}

const TONE: Record<Level, string> = {
  "위반 소지": "bg-rose-600",
  "보완 필요": "bg-amber-500",
  "확인 필요": "bg-slate-500",
};

function FindingList({ list, folder = "" }: { list: KitFinding[]; folder?: string }) {
  if (!list.length) return null;
  return (
    <ul className="mt-2 space-y-1.5">
      {list.map((f, i) => (
        <li key={`${f.code}-${i}`} className="rounded-xl bg-slate-50 px-3 py-2 text-[13px]">
          <p className="flex items-start gap-2">
            <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold text-white ${TONE[f.level]}`}>{f.level}</span>
            <span className="font-semibold text-slate-900">{f.title}</span>
          </p>
          {f.detail && <p className="mt-1 whitespace-pre-line leading-relaxed text-slate-600">{f.detail}</p>}
          {f.where && f.where !== folder && <p className="mt-0.5 text-[12px] text-slate-400">{f.where}</p>}
        </li>
      ))}
    </ul>
  );
}

function Picker({ onPick, busy, label }: { onPick: (s: Source) => void; busy?: boolean; label: string }) {
  const zipInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const wrap = async (p: Promise<Source | null>) => {
    setError("");
    try {
      const s = await p;
      if (s && s.items.length) onPick(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : "읽지 못했어요.");
    }
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!busy) void wrap(dropSource(e));
      }}
      className={`mt-3 flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition ${
        over ? "border-slate-900 bg-slate-50" : "border-slate-200"
      }`}
    >
      <p className="text-[14px] text-slate-600">{label}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" disabled={busy} onClick={() => zipInput.current?.click()} className={`${BTN_MD} ${BTN_PRIMARY}`}>
          zip 고르기
        </button>
        <button type="button" disabled={busy} onClick={() => dirInput.current?.click()} className={`${BTN_MD} ${BTN_SECONDARY}`}>
          폴더 고르기
        </button>
      </div>
      {error && <p className="text-[13px] text-rose-600">{error}</p>}
      <input
        ref={zipInput}
        type="file"
        accept=".zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void wrap(zipSource(f));
        }}
      />
      <input
        ref={dirInput}
        type="file"
        className="hidden"
        {...{ webkitdirectory: "", directory: "" }}
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (list.length) void wrap((async () => fileSource(list))());
        }}
      />
    </div>
  );
}

export default function AuditKit() {
  const { user } = useAuth();
  const owner = user?.email ?? "";
  const [custom, setCustom] = useState<KitFolder[] | null>(() => (owner ? loadKit(owner) : null));
  const kit = custom ?? DEFAULT_KIT;
  const [kitError, setKitError] = useState("");
  const [source, setSource] = useState<Source | null>(null);
  const [unitIdx, setUnitIdx] = useState(0);

  const [steps, setSteps] = useState<Step[]>([]);
  const [running, setRunning] = useState(false);
  const [form, setForm] = useState<AuditForm | null>(null);
  const [settle, setSettle] = useState<Settlement | null>(null);
  const [card, setCard] = useState<CardLog | null>(null);
  const [server, setServer] = useState<KitFinding[]>([]);
  const [cross, setCross] = useState<KitFinding[]>([]);
  const [questions, setQuestions] = useState<Record<string, string[]>>({});
  const [ocr, setOcr] = useState<Record<string, Receipt | "error">>({});
  const [ocrRun, setOcrRun] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const runId = useRef(0); // 자료를 바꾸거나 다시 점검하면 늘린다 — 늦게 온 옛 결과를 새 화면에 넣지 않게 (리뷰 M9)

  const units = useMemo(() => (source ? findUnits(source.items, kit) : []), [source, kit]);
  const unit = units[Math.min(unitIdx, units.length - 1)] ?? null;
  const structure = useMemo(
    () => (unit && source ? checkStructure(unit, kit, source.dirsListed, !!custom) : null),
    [unit, source, kit, custom],
  );
  const names = useMemo(() => {
    if (!source || !unit) return [];
    const files = source.items.filter((i) => !i.dir && (!unit.root || i.path.startsWith(`${unit.root}/`))).map((i) => i.path);
    return nameWarnings(files).map(
      (w): KitFinding => ({ code: "file-name", level: "확인 필요", title: `파일 이름: ${w.reason}`, detail: "", basis: "", where: w.file, folder: null }),
    );
  }, [source, unit]);

  const all = useMemo(() => [...(structure?.findings ?? []), ...names, ...server, ...cross], [structure, names, server, cross]);
  const grouped = useMemo(() => byFolder(all), [all]);
  const counts = (["보완 필요", "확인 필요"] as Level[]).map((l) => [l, all.filter((f) => f.level === l).length] as const);

  const reset = () => {
    runId.current += 1;
    stop.current?.abort();
    setSteps([]);
    setForm(null);
    setSettle(null);
    setCard(null);
    setServer([]);
    setCross([]);
    setQuestions({});
    setOcr({});
  };

  const pickKit = (s: Source) => {
    const parsed = parseKit(s.items);
    if (!parsed.length) {
      setKitError("‘1) 사업계획서 및 평가서’처럼 번호가 붙은 폴더를 3개 이상 찾지 못했어요. 감특위가 준 폴더 양식을 그대로 올려 주세요.");
      return;
    }
    setKitError("");
    setCustom(parsed);
    if (owner) saveKit(owner, parsed);
    reset();
  };

  const runCross = async (
    f: AuditForm | null,
    s: Settlement | null,
    c: CardLog | null,
    read: Record<string, Receipt | "error">,
    id: number,
    signal: AbortSignal,
  ) => {
    if (!structure) return;
    const ocrList = Object.entries(read).flatMap(([rid, r]) => (r !== "error" && r.total ? [{ id: rid, total: r.total, date: r.date }] : []));
    const found = await crossCheck({ form: f, settle: s, card: c, folders: structure.folders, ocr: ocrList }, signal);
    if (runId.current === id) setCross(tag(found, kit));
  };

  const run = async () => {
    if (!source || !structure) return;
    reset();
    const id = runId.current;
    const alive = () => runId.current === id;
    const ctrl = new AbortController();
    stop.current = ctrl;
    setRunning(true);
    const plan: Step[] = [
      { key: "form", label: "감사 자료 양식", state: structure.formFile ? "wait" : "skip", note: structure.formFile ? undefined : "파일 없음" },
      { key: "settle", label: "정산서", state: structure.settleFile ? "wait" : "skip", note: structure.settleFile ? undefined : "파일 없음" },
      { key: "card", label: "금전출납부(카드 거래내역)", state: structure.cardFiles.length ? "wait" : "skip", note: structure.cardFiles.length ? undefined : "엑셀 없음" },
      { key: "content", label: "사업내용 구체성 (AI)", state: "wait" },
      { key: "cross", label: "자료끼리 대조", state: "wait" },
    ];
    setSteps(plan);
    const mark = (key: string, state: StepState, note?: string) => {
      if (alive()) setSteps((ss) => ss.map((s) => (s.key === key ? { ...s, state, note } : s)));
    };
    const blob = async (path: string) => {
      const b = await source.read(path);
      if (b.size > SERVER_MAX) throw new Error("파일이 15MB보다 커서 읽지 못했어요.");
      return b;
    };
    const short = (path: string) => path.split("/").pop() ?? path;
    const msg = (e: unknown) => (e instanceof Error ? e.message : "실패했어요.");
    let f: AuditForm | null = null;
    let s: Settlement | null = null;
    let c: CardLog | null = null;
    const found: KitFinding[] = [];
    try {
      if (structure.formFile) {
        mark("form", "run");
        try {
          const out = await readKitFile("form", extOf(structure.formFile.path), await blob(structure.formFile.path), ctrl.signal);
          f = out.form ?? null;
          found.push(...tag(out.findings, kit));
          mark("form", "done", `${short(structure.formFile.path)} · 사업 ${f?.overview.length ?? 0}개 · 영수증철 표 ${f?.receipts.length ?? 0}개`);
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          mark("form", "error", `${short(structure.formFile.path)} · ${msg(e)}`);
        }
      }
      if (structure.settleFile) {
        mark("settle", "run");
        try {
          const out = await readKitFile("settle", extOf(structure.settleFile.path), await blob(structure.settleFile.path), ctrl.signal);
          s = out.settle ?? null;
          found.push(...tag(out.findings, roleNo(kit, "settle")));
          mark("settle", "done", `${short(structure.settleFile.path)} · 거래 ${s?.txns.length ?? 0}줄`);
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          mark("settle", "error", `${short(structure.settleFile.path)} · ${msg(e)}`);
        }
      }
      if (structure.cardFiles.length) {
        mark("card", "run");
        const logs: CardLog[] = [];
        const errors: string[] = [];
        for (const file of structure.cardFiles) {
          try {
            const out = await readKitFile("card", extOf(file.path), await blob(file.path), ctrl.signal);
            if (out.card) logs.push(out.card);
            // 출납부 엑셀이 여럿이면 어느 파일의 지적인지 보이게 (파일럿 12-03)
            found.push(...tag(out.findings.map((x) => ({ ...x, where: x.where || short(file.path) })), roleNo(kit, "ledger")));
          } catch (e) {
            if (ctrl.signal.aborted) throw e;
            errors.push(`${short(file.path)} · ${msg(e)}`);
          }
        }
        c = mergeCards(logs);
        mark("card", logs.length ? "done" : "error", logs.length ? `거래 ${c?.txns.length ?? 0}건${errors.length ? ` · 못 읽은 파일 ${errors.join(", ")}` : ""}` : errors.join(" / "));
      }
      if (!alive()) return;
      setForm(f);
      setSettle(s);
      setCard(c);
      setServer(found);
      if (f?.details.some((d) => (d.fields["사업내용"] ?? "").trim())) {
        mark("content", "run");
        try {
          const qs = await contentQuestions(f, ctrl.signal);
          if (alive()) setQuestions(qs);
          mark("content", "done");
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          mark("content", "error", msg(e));
        }
      } else mark("content", "skip", "세부 사업계획서 없음");
      if (ctrl.signal.aborted) throw new DOMException("취소", "AbortError");
      mark("cross", "run");
      try {
        await runCross(f, s, c, {}, id, ctrl.signal);
        mark("cross", "done");
      } catch (e) {
        if (ctrl.signal.aborted) throw e;
        mark("cross", "error", msg(e));
      }
    } catch {
      if (alive())
        setSteps((ss) => ss.map((x) => (x.state === "wait" || x.state === "run" ? { ...x, state: "skip", note: "취소했어요" } : x)));
    } finally {
      if (alive()) setRunning(false);
    }
  };

  const readPhotos = async () => {
    if (!source || !structure) return;
    const id = runId.current;
    const ctrl = new AbortController();
    stop.current = ctrl;
    setOcrRun(true);
    const got: Record<string, Receipt | "error"> = { ...ocr };
    try {
      for (const r of structure.receipts) {
        if (ctrl.signal.aborted) break;
        if (got[r.id] && got[r.id] !== "error") continue; // 같은 번호의 둘째 장은 건너뛴다 (첫 장만 읽음)
        try {
          const img = await shrinkImage(await source.read(r.path));
          got[r.id] = await readReceipt(img, ctrl.signal);
        } catch (e) {
          if (ctrl.signal.aborted) break;
          if (e instanceof Error && /한도/.test(e.message)) {
            got[r.id] = "error";
            if (runId.current === id) setOcr({ ...got });
            break;
          }
          got[r.id] = "error";
        }
        if (runId.current === id) setOcr({ ...got });
      }
      if (!ctrl.signal.aborted && runId.current === id) await runCross(form, settle, card, got, id, ctrl.signal).catch(() => undefined);
    } finally {
      setOcrRun(false);
    }
  };

  const photoIds = [...new Set(structure?.receipts.map((r) => r.id) ?? [])];
  const readCount = photoIds.filter((id) => ocr[id] && ocr[id] !== "error" && (ocr[id] as Receipt).total).length;
  const tried = photoIds.filter((id) => ocr[id]).length;
  const plan = roleNo(kit, "plan");
  const receiptsNo = roleNo(kit, "receipts");
  const done = steps.length > 0 && !running;

  return (
    <>
      <section className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 sm:p-6">
        <h2 className={SECTION_TITLE}>기준 폴더 양식</h2>
        <p className="mt-1 text-[14px] text-slate-600">
          {custom ? `올린 양식 ${custom.length}종으로 점검해요.` : "감사특별위원회가 준 빈 폴더 양식(zip)을 올리면 그 구성으로 점검해요. 올리지 않으면 기본 12종으로 봐요."}
        </p>
        <ol className="mt-3 grid gap-1 text-[13px] text-slate-700 sm:grid-cols-2">
          {kit.map((k) => (
            <li key={k.no}>
              {k.no}) {k.name}
            </li>
          ))}
        </ol>
        {custom && (
          <button
            type="button"
            onClick={() => {
              setCustom(null);
              if (owner) saveKit(owner, null);
              reset();
            }}
            className={`mt-3 ${BTN_SM} ${BTN_SECONDARY}`}
          >
            기본 12종으로 되돌리기
          </button>
        )}
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] font-semibold text-slate-700">받은 폴더 양식 올리기</summary>
          <Picker busy={running || ocrRun} onPick={pickKit} label="감특위가 준 ‘감사 자료 폴더 양식’ zip이나 폴더를 놓아 주세요. 폴더 이름만 읽어요." />
          {kitError && <p className="mt-2 text-[13px] text-rose-600">{kitError}</p>}
        </details>
      </section>

      <section className="mt-4 rounded-3xl border border-slate-200 bg-white p-5 sm:p-6">
        <h2 className={SECTION_TITLE}>제출할 감사 자료</h2>
        <p className="mt-1 text-[13px] text-slate-500">
          메일로 낼 zip을 그대로 올리면 빈 폴더까지 확인돼요. 폴더 이름·파일 이름은 이 브라우저 안에서만 봐요.
        </p>
        <Picker
          busy={running || ocrRun}
          onPick={(s) => {
            reset();
            setSource(s);
            setUnitIdx(0);
          }}
          label="제출할 zip이나 폴더를 여기에 끌어다 놓거나 골라 주세요."
        />
        {source && (
          <p className="mt-3 text-[13px] font-semibold text-slate-700">
            {source.name} · 파일 {cleanItems(source.items).filter((i) => !i.dir).length}개
          </p>
        )}
        {units.length > 1 && (
          <div className="mt-3 flex flex-wrap gap-2" role="tablist">
            {units.map((u, i) => (
              <button
                key={u.root}
                type="button"
                role="tab"
                aria-selected={i === unitIdx}
                disabled={running || ocrRun}
                onClick={() => {
                  reset();
                  setUnitIdx(i);
                }}
                className={`${BTN_SM} ${i === unitIdx ? BTN_PRIMARY : BTN_SECONDARY}`}
              >
                {u.label}
              </button>
            ))}
          </div>
        )}
        {structure && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" disabled={running || ocrRun} onClick={run} className={`${BTN_MD} ${BTN_PRIMARY}`}>
              {steps.length ? "다시 점검" : "내용까지 점검"}
            </button>
            {(running || ocrRun) && (
              <button type="button" onClick={() => stop.current?.abort()} className={`${BTN_MD} ${BTN_SECONDARY}`}>
                점검 취소
              </button>
            )}
            <p className="text-[12px] text-slate-500">양식·정산서·카드 거래내역은 서버에서 읽고 저장하지 않아요. 영수증 사진은 &lsquo;금액 읽기&rsquo;를 누른 것만 AI(Anthropic, 미국)가 금액·날짜·상호를 읽어요. 명단·통장 사본은 보내지 않아요.</p>
          </div>
        )}
        {steps.length > 0 && (
          <ul className="mt-3 space-y-1 text-[13px]">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                {s.state === "run" ? <Spinner /> : <span className="w-3.5 text-center">{{ wait: "·", done: "✓", skip: "–", error: "!", run: "" }[s.state]}</span>}
                <span className={s.state === "error" ? "text-rose-600" : "text-slate-700"}>{s.label}</span>
                {s.note && <span className="text-slate-400">{s.note}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {structure && unit && (
        <section className="mt-4 rounded-3xl border border-slate-200 bg-white p-5 sm:p-6">
          <h2 className="text-[18px] font-extrabold tracking-tight text-slate-950">점검 결과</h2>
          <p className="mt-1 text-[13px] text-slate-500">
            {counts.map(([l, n]) => `${l} ${n}건`).join(" · ")}
            {!steps.length && " — 지금은 폴더 구성만 봤어요. ‘내용까지 점검’을 누르면 양식·정산서·출납부를 대조해요."}
          </p>
          <FindingList list={grouped.get(null) ?? []} />
          <ul className="mt-4 space-y-3">
            {unit.folders.map((s) => {
              const list = grouped.get(s.kit.no) ?? [];
              const status = !s.path ? "없음" : s.marked && !s.files.length ? "자료 없음" : s.files.length ? `파일 ${s.files.length}개` : "비었어요";
              const tone = !s.path ? "text-rose-600" : list.some((f) => f.level === "보완 필요") ? "text-amber-600" : "text-emerald-600";
              return (
                <li key={s.kit.no} className="rounded-2xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[15px] font-bold text-slate-900">
                      {s.kit.no}) {s.kit.name}
                    </h3>
                    <span className={`shrink-0 text-[12px] font-bold ${tone}`}>{status}</span>
                  </div>
                  <FindingList list={list} folder={s.seg} />
                  {s.kit.no === plan && Object.keys(questions).length > 0 && (
                    <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/40 px-3 py-2 text-[13px]">
                      <p className="font-semibold text-slate-900">사업내용에 더 적으면 좋은 것 (AI 제안)</p>
                      <ul className="mt-1 space-y-1">
                        {Object.entries(questions).flatMap(([name, qs]) =>
                          qs.map((q, i) => (
                            <li key={`${name}-${i}`} className="text-slate-700">
                              <span className="font-semibold">{name}</span> — {q}
                            </li>
                          )),
                        )}
                      </ul>
                    </div>
                  )}
                  {s.kit.no === receiptsNo && photoIds.length > 0 && done && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-slate-600">
                      <button type="button" disabled={ocrRun} onClick={readPhotos} className={`${BTN_SM} ${BTN_SECONDARY}`}>
                        {tried ? "못 읽은 사진 다시 읽기" : `영수증 사진 ${photoIds.length}장 금액 읽기 (AI)`}
                      </button>
                      {ocrRun && <Spinner />}
                      {tried > 0 && (
                        <span>
                          {tried}장 중 {readCount}장 금액을 읽었어요{form || settle ? " — 표와 다른 것만 위에 보여요." : "."}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
