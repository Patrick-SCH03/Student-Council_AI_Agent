"use client";

// 정기감사 대비 — 제출 자료 12종을 칸마다 넣고 칸별로 점검한다 (2026-12-03: 받은 폴더 양식 대신 고정 12칸, 사용자 결정).
// 빈 칸은 바로 보이고, 다 채우면 메일로 낼 zip을 칸 이름 그대로 만들어 준다.
// 폴더 구성·파일 이름은 브라우저 안에서만 본다(영수증 사업 폴더 꼴 '1 사업명'의 이름만 대조에 보냄). 서버로 가는 것: 감사 자료 양식·정산서·
// 금전출납부 파일(확장자만, 원본 저장 안 함), 영수증 사진(줄여서, 금액·날짜·상호만 읽음). 명단·통장·계약서 등은 보내지 않는다.

import { useMemo, useRef, useState } from "react";

import { Spinner } from "@/components/chat/parts";
import ReceiptOrganizer from "@/components/audit/ReceiptOrganizer";
import { FixBox, type FixFn } from "@/components/review/Report";
import FormFixer from "@/components/audit/FormFixer";
import SettleFixer from "@/components/audit/SettleFixer";
import { nameWarnings } from "@/lib/audit";
import {
  type AuditForm,
  type CardLog,
  type Item,
  KIT,
  type KitFinding,
  MAX_PICK_FILES,
  MAX_SUBMISSION_BYTES,
  type Receipt,
  type CellFix,
  type FormDraft,
  type Settlement,
  type Slot,
  type SlotFile,
  type SlotPart,
  type Unit,
  byFolder,
  checkSlots,
  contentQuestions,
  crossCheck,
  emptySlots,
  extOf,
  findUnits,
  fixFinding,
  fixKind,
  intoSlot,
  mergeCards,
  readKitFile,
  readReceipt,
  roleNo,
  shrinkImage,
  submissionZip,
  tag,
  unitSlots,
} from "@/lib/auditkit";
import type { Level } from "@/lib/review";
import { BTN_MD, BTN_PRIMARY, BTN_SECONDARY, BTN_SM, SECTION_TITLE } from "@/lib/ui";
import { trackUse } from "@/lib/usage";
import { listZip, readZipEntry } from "@/lib/zip";

/** max: zip 안 파일을 풀 크기 상한 (서버로 읽을 땐 기본값, 제출용 zip에 옮길 땐 크게) */
type Source = { name: string; items: Item[]; read: (path: string, max?: number) => Promise<Blob> };
type StepState = "wait" | "run" | "done" | "skip" | "error";
type Step = { key: string; label: string; state: StepState; note?: string };

// 맥은 한글 이름을 자모로 나눠(NFD) 준다 — 윈도우·양식 이름과 비교하려면 NFC로 (리뷰 12-03 M3)
const pathOf = (f: File) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).normalize("NFC");
const SERVER_MAX = 15 * 1024 * 1024; // 서버 파일 상한 (review MAX_BYTES)
const EMPTY: SlotPart = { files: [], dirs: [], none: false };
const TOO_MANY = `파일이 너무 많아요(${MAX_PICK_FILES}개까지).`;
const LEVELS: Level[] = ["위반 소지", "보완 필요", "확인 필요"];

async function zipSource(file: File): Promise<Source> {
  const entries = await listZip(file);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  return {
    name: file.name,
    items: entries.map((e) => ({ path: e.path, dir: e.dir, size: e.size })),
    read: async (path, max) => {
      const e = byPath.get(path);
      if (!e) throw new Error("zip에서 파일을 찾지 못했어요.");
      return new Blob([(await readZipEntry(file, e, max)) as Uint8Array<ArrayBuffer>]);
    },
  };
}

function fileSource(files: File[], rawDirs: string[] = []): Source {
  if (files.length > MAX_PICK_FILES) throw new Error(TOO_MANY);
  const dirs = rawDirs.map((d) => d.normalize("NFC"));
  const byPath = new Map(files.map((f) => [pathOf(f), f]));
  return {
    name: pathOf(files[0] ?? new File([], "")).split("/")[0] || "고른 파일",
    items: [...files.map((f) => ({ path: pathOf(f), dir: false, size: f.size })), ...dirs.map((d) => ({ path: d, dir: true, size: 0 }))],
    read: async (path) => {
      const f = byPath.get(path);
      if (!f) throw new Error("파일을 찾지 못했어요.");
      return f;
    },
  };
}

/** zip 하나면 풀어서 본다 — 못 풀면(암호·ZIP64 등) 파일 그대로 넣는다 (리뷰 L2) */
async function zipOrFile(file: File): Promise<Source> {
  try {
    return await zipSource(file);
  } catch {
    return fileSource([file]);
  }
}

const pickedSource = async (list: File[]) => (list.length === 1 && extOf(list[0].name) === "zip" ? zipOrFile(list[0]) : fileSource(list));

/** 끌어다 놓은 폴더를 끝까지 펼친다 — 빈 폴더도 목록에 넣는다 */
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
    if (files.length > MAX_PICK_FILES) throw new Error(TOO_MANY);
  }
}

async function dropSource(e: React.DragEvent): Promise<Source | null> {
  const entries = Array.from(e.dataTransfer.items, (i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  const list = Array.from(e.dataTransfer.files);
  if (list.length === 1 && extOf(list[0].name) === "zip") return zipOrFile(list[0]);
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

// 지적마다 고정 key — 순번 key는 대조 결과가 늦게 들어와 순서가 밀리면 받아 둔 '고치는 방법'이 다른 지적 아래로 옮겨 간다
const keys = new WeakMap<object, number>();
let nextKey = 0;
const keyOf = (f: object) => {
  let k = keys.get(f);
  if (k === undefined) keys.set(f, (k = ++nextKey));
  return k;
};

/** onFix: 고치는 방법을 만들 수 있는 점검만 함수를 돌려준다(양식·정산서 내용 점검) */
function FindingList({ list, onFix }: { list: KitFinding[]; onFix?: (f: KitFinding) => FixFn | undefined }) {
  if (!list.length) return null;
  return (
    <ul className="mt-2 space-y-1.5">
      {list.map((f) => (
        <li key={keyOf(f)} className="rounded-xl bg-slate-50 px-3 py-2 text-[13px]">
          <p className="flex items-start gap-2">
            <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold text-white ${TONE[f.level]}`}>{f.level}</span>
            <span className="font-semibold text-slate-900">{f.title}</span>
          </p>
          {f.detail && <p className="mt-1 whitespace-pre-line leading-relaxed text-slate-600">{f.detail}</p>}
          {f.where && <p className="mt-0.5 text-[12px] text-slate-400">{f.where}</p>}
          {(() => {
            const fn = onFix?.(f);
            return fn ? <FixBox f={f} onFix={fn} /> : null;
          })()}
        </li>
      ))}
    </ul>
  );
}

/**
 * 끌어 놓기 + 파일·폴더 고르기 버튼. top은 버튼 위, extra는 버튼 줄 끝, children은 아래에 그린다.
 * 읽는 동안은 onLoading으로 알린다 — 큰 폴더를 읽는 사이 점검·zip 만들기를 누르지 못하게 (리뷰 H1)
 */
function DropArea({
  onPick,
  onLoading,
  busy,
  className,
  labels,
  top,
  extra,
  children,
}: {
  onPick: (s: Source) => void;
  onLoading: (on: boolean) => void;
  busy: boolean;
  className: (over: boolean) => string;
  labels: [string, string];
  top?: React.ReactNode;
  extra?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const wrap = async (p: Promise<Source | null>) => {
    setError("");
    onLoading(true);
    try {
      const s = await p;
      if (s && s.items.length) onPick(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : "읽지 못했어요.");
    } finally {
      onLoading(false);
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
      className={className(over)}
    >
      {top}
      <div className={`flex flex-wrap items-center gap-2 ${top ? "mt-2" : "justify-center"}`}>
        <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className={`${BTN_SM} ${BTN_SECONDARY}`}>
          {labels[0]}
        </button>
        <button type="button" disabled={busy} onClick={() => dirInput.current?.click()} className={`${BTN_SM} ${BTN_SECONDARY}`}>
          {labels[1]}
        </button>
        {extra}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-rose-600">
          {error}
        </p>
      )}
      {children}
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (list.length) void wrap(pickedSource(list));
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
  const [slots, setSlots] = useState<Record<number, SlotPart>>({});
  const readers = useRef(new Map<string, (max?: number) => Promise<Blob>>());
  const partId = useRef(0);
  const [bulk, setBulk] = useState<{ source: Source; units: Unit[] } | null>(null);
  const [bulkNote, setBulkNote] = useState("");

  const [steps, setSteps] = useState<Step[]>([]);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(0);
  const [zipping, setZipping] = useState(false);
  const [zipError, setZipError] = useState("");
  const [form, setForm] = useState<AuditForm | null>(null);
  const [settle, setSettle] = useState<Settlement | null>(null);
  const [fixes, setFixes] = useState<CellFix[]>([]); // 정산서에서 고칠 칸 (답이 정해진 것만)
  const [formDraft, setFormDraft] = useState<FormDraft | null>(null); // 양식을 새 Word로 옮길 표와 고칠 칸
  const [card, setCard] = useState<CardLog | null>(null);
  const [server, setServer] = useState<KitFinding[]>([]);
  const [cross, setCross] = useState<KitFinding[]>([]);
  const [questions, setQuestions] = useState<Record<string, string[]>>({});
  const [ocr, setOcr] = useState<Record<string, Receipt | "error">>({});
  const [ocrRun, setOcrRun] = useState(false);
  const [moved, setMoved] = useState(0); // 자동 정리로 옮긴 영수증 수 (다시 점검하면 지움)
  const stop = useRef<AbortController | null>(null);
  const runId = useRef(0); // 자료를 바꾸거나 다시 점검하면 늘린다 — 늦게 온 옛 결과를 새 화면에 넣지 않게 (리뷰 M9)
  const [organizing, setOrganizing] = useState(false); // 영수증 정리가 사진 금액을 읽는 중
  const busy = running || ocrRun || zipping || organizing || loading > 0;
  const onLoading = (on: boolean) => setLoading((n) => Math.max(0, n + (on ? 1 : -1)));

  const list: Slot[] = useMemo(() => KIT.map((kit) => ({ kit, ...(slots[kit.no] ?? EMPTY) })), [slots]);
  const structure = useMemo(() => checkSlots(list), [list]);
  const names = useMemo(
    () =>
      list.flatMap((s) =>
        nameWarnings(s.files.map((x) => x.rel)).map(
          (w): KitFinding => ({ code: "file-name", level: "확인 필요", title: `파일 이름: ${w.reason}`, detail: "", basis: "", where: w.file, folder: s.kit.no }),
        ),
      ),
    [list],
  );
  const all = useMemo(() => [...structure.findings, ...names, ...server, ...cross], [structure, names, server, cross]);
  // '고치는 방법': 양식·정산서 내용 점검만 — 점검 때 받은 구조를 그대로 보낸다(파일·파일 이름은 안 보냄)
  const fixOf = (f: KitFinding): FixFn | undefined => {
    const kind = fixKind(f.code);
    if (!kind || !server.includes(f) || !(kind === "form" ? form : settle)) return undefined;
    const plain = (x: KitFinding) => ({ code: x.code, level: x.level, title: x.title, detail: x.detail, basis: x.basis, where: x.where });
    return () =>
      fixFinding({
        finding: plain(f),
        others: server.filter((o) => o !== f && fixKind(o.code) === kind).slice(0, 30).map(plain),
        form: kind === "form" ? form : null,
        settle: kind === "settle" ? settle : null,
      });
  };
  const grouped = useMemo(() => byFolder(all), [all]);
  const empty = emptySlots(list);
  const filled = list.filter((s) => s.files.length).length;
  const counts = LEVELS.map((l) => [l, all.filter((f) => f.level === l).length] as const).filter(([l, n]) => n || l !== "위반 소지");

  // 점검 중에 불려도 '점검 중'이 풀리게 running도 끈다 — run()은 reset 뒤에 다시 켠다 (리뷰 H1)
  const reset = () => {
    runId.current += 1;
    stop.current?.abort();
    setRunning(false);
    setSteps([]);
    setForm(null);
    setSettle(null);
    setFixes([]);
    setFormDraft(null);
    setCard(null);
    setServer([]);
    setCross([]);
    setQuestions({});
    setOcr({});
    setMoved(0);
  };

  /** 칸에 더한다 — 같은 칸 안 경로는 새로 넣은 것으로 바꾼다. 파일이 들어오면 '자료 없음'은 꺼진다 */
  const add = (no: number, source: Source, part: SlotPart) => {
    const id = ++partId.current;
    const files = part.files.map((x): SlotFile => {
      const key = `${no}:${id}:${x.path}`;
      readers.current.set(key, (max) => source.read(x.path, max));
      return { ...x, path: key };
    });
    setSlots((prev) => {
      const cur = prev[no] ?? EMPTY;
      const byRel = new Map(cur.files.map((x) => [x.rel, x]));
      for (const x of files) {
        const old = byRel.get(x.rel);
        if (old) readers.current.delete(old.path); // 바뀐 파일의 옛 원본을 붙잡지 않게 (리뷰 L6)
        byRel.set(x.rel, x);
      }
      const merged = [...byRel.values()];
      return { ...prev, [no]: { files: merged, dirs: [...new Set([...cur.dirs, ...part.dirs])], none: !merged.length && (cur.none || part.none) } };
    });
  };

  const clearSlot = (no: number) => {
    reset();
    for (const key of [...readers.current.keys()]) if (key.startsWith(`${no}:`)) readers.current.delete(key);
    setSlots((prev) => ({ ...prev, [no]: EMPTY }));
  };

  const fill = (source: Source, unit: Unit) => {
    if (filled && !confirm("채워 둔 칸을 모두 비우고 이 자료로 다시 넣을까요?")) return; // (리뷰 L4)
    reset();
    readers.current.clear();
    setSlots({});
    for (const [no, part] of unitSlots(source.items, unit)) add(no, source, part);
    const got = unit.folders.filter((s) => s.path).length;
    const notes = [`${unit.label}: ${got}칸에 나눠 넣었어요.`];
    if (unit.moved.length) notes.push(`번호와 이름이 다른 폴더(${unit.moved.join(", ")})는 이름에 맞는 칸에 넣었어요.`);
    if (unit.extra.length)
      notes.push(`칸에 넣지 못한 것 ${unit.extra.length}개(${unit.extra.slice(0, 4).join(", ")}${unit.extra.length > 4 ? " 등" : ""})는 맞는 칸에 직접 넣어 주세요.`);
    setBulk(null);
    setBulkNote(notes.join(" "));
    trackUse("audit-bulk");
  };

  const pickBulk = (source: Source) => {
    const units = findUnits(source.items, KIT);
    if (!units.some((u) => u.folders.some((s) => s.path))) {
      setBulk(null);
      setBulkNote("‘1) 사업계획서 및 평가서’ 같은 번호 폴더를 찾지 못했어요. 칸마다 따로 넣어 주세요.");
      return;
    }
    if (units.length === 1) fill(source, units[0]);
    else {
      setBulkNote("");
      setBulk({ source, units });
    }
  };

  const read = async (path: string, max?: number) => {
    const r = readers.current.get(path);
    if (!r) throw new Error("파일을 다시 넣어 주세요.");
    return r(max);
  };

  const runCross = async (
    f: AuditForm | null,
    s: Settlement | null,
    c: CardLog | null,
    got: Record<string, Receipt | "error">,
    id: number,
    signal: AbortSignal,
  ) => {
    const ocrList = Object.entries(got).flatMap(([rid, r]) => (r !== "error" && r.total ? [{ id: rid, total: r.total, date: r.date }] : []));
    const folders = structure.folders.map((x) => ({ number: x.number, name: x.name, files: x.files })); // 화면용 폴더 이름은 보내지 않는다 (리뷰 M4)
    const found = await crossCheck({ form: f, settle: s, card: c, folders, ocr: ocrList }, signal);
    // 사업번호 없는 폴더 이름은 서버가 모른다 — 화면에서 채운다
    const odd = structure.folders.filter((x) => x.number === null).map((x) => x.label);
    const named = found.map((x) => (x.code === "receipt-folder-format" && odd.length ? { ...x, detail: `${odd.slice(0, 6).join(", ")}${odd.length > 6 ? ` 외 ${odd.length - 6}개` : ""} — ${x.detail}` } : x));
    if (runId.current === id) setCross(tag(named, KIT));
  };

  const run = async () => {
    reset();
    trackUse("audit-check");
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
    const blob = async (file: SlotFile) => {
      if (file.size > SERVER_MAX) throw new Error("파일이 15MB보다 커서 읽지 못했어요."); // 풀기 전에 거른다
      return read(file.path);
    };
    const short = (file: SlotFile) => file.rel.split("/").pop() ?? file.rel;
    const msg = (e: unknown) => (e instanceof Error ? e.message : "실패했어요.");
    let f: AuditForm | null = null;
    let s: Settlement | null = null;
    let fx: CellFix[] = [];
    let fd: FormDraft | null = null;
    let c: CardLog | null = null;
    const found: KitFinding[] = [];
    try {
      if (structure.formFile) {
        const file = structure.formFile;
        mark("form", "run");
        try {
          const out = await readKitFile("form", extOf(file.rel), await blob(file), ctrl.signal);
          f = out.form ?? null;
          fd = out.draft ?? null;
          found.push(...tag(out.findings, KIT));
          mark("form", "done", `${short(file)} · 사업 ${f?.overview.length ?? 0}개 · 영수증철 표 ${f?.receipts.length ?? 0}개`);
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          mark("form", "error", `${short(file)} · ${msg(e)}`);
        }
      }
      if (structure.settleFile) {
        const file = structure.settleFile;
        mark("settle", "run");
        try {
          const out = await readKitFile("settle", extOf(file.rel), await blob(file), ctrl.signal);
          s = out.settle ?? null;
          fx = out.fixes ?? [];
          found.push(...tag(out.findings, roleNo(KIT, "settle")));
          mark("settle", "done", `${short(file)} · 거래 ${s?.txns.length ?? 0}줄`);
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          mark("settle", "error", `${short(file)} · ${msg(e)}`);
        }
      }
      if (structure.cardFiles.length) {
        mark("card", "run");
        const logs: CardLog[] = [];
        const errors: string[] = [];
        for (const file of structure.cardFiles) {
          try {
            const out = await readKitFile("card", extOf(file.rel), await blob(file), ctrl.signal);
            if (out.card) logs.push(out.card);
            // 출납부 엑셀이 여럿이면 어느 파일의 지적인지 보이게 (파일럿 12-03)
            found.push(...tag(out.findings.map((x) => ({ ...x, where: x.where || short(file) })), roleNo(KIT, "ledger")));
          } catch (e) {
            if (ctrl.signal.aborted) throw e;
            errors.push(`${short(file)} · ${msg(e)}`);
          }
        }
        c = mergeCards(logs);
        mark("card", logs.length ? "done" : "error", logs.length ? `거래 ${c?.txns.length ?? 0}건${errors.length ? ` · 못 읽은 파일 ${errors.join(", ")}` : ""}` : errors.join(" / "));
      }
      if (!alive()) return;
      setForm(f);
      setSettle(s);
      setFixes(fx);
      setFormDraft(fd);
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
      if (alive()) setSteps((ss) => ss.map((x) => (x.state === "wait" || x.state === "run" ? { ...x, state: "skip", note: "취소했어요" } : x)));
    } finally {
      if (alive()) setRunning(false);
    }
  };

  const readPhotos = async () => {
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
          const img = await shrinkImage(await read(r.path));
          got[r.id] = await readReceipt(img, ctrl.signal);
        } catch (e) {
          if (ctrl.signal.aborted) break;
          got[r.id] = "error";
          if (e instanceof Error && /한도/.test(e.message)) {
            if (runId.current === id) setOcr({ ...got });
            break;
          }
        }
        if (runId.current === id) setOcr({ ...got });
      }
      if (!ctrl.signal.aborted && runId.current === id) await runCross(form, settle, card, got, id, ctrl.signal).catch(() => undefined);
    } finally {
      setOcrRun(false);
    }
  };

  const download = async () => {
    setZipping(true);
    setZipError("");
    try {
      const data = await submissionZip(list, async (file) => new Uint8Array(await (await read(file.path, MAX_SUBMISSION_BYTES)).arrayBuffer()));
      const url = URL.createObjectURL(data);
      const a = document.createElement("a");
      a.href = url;
      a.download = "정기감사 제출 자료.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      trackUse("audit-zip"); // 관리자 패널 사용 현황(내용 없음)
    } catch (e) {
      trackUse("audit-zip", true);
      setZipError(e instanceof Error ? e.message : "zip을 만들지 못했어요.");
    } finally {
      setZipping(false);
    }
  };

  const photoIds = [...new Set(structure.receipts.map((r) => r.id))];
  const readCount = photoIds.filter((id) => ocr[id] && ocr[id] !== "error" && (ocr[id] as Receipt).total).length;
  const tried = photoIds.filter((id) => ocr[id]).length;
  const planNo = roleNo(KIT, "plan");
  const receiptsNo = roleNo(KIT, "receipts");
  const settleNo = roleNo(KIT, "settle");
  const done = steps.length > 0 && !running;
  const STEP_MARK: Record<StepState, string> = { wait: "기다림", done: "끝남", skip: "건너뜀", error: "실패", run: "읽는 중" };

  return (
    <>
      <section className="mt-6 rounded-3xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={SECTION_TITLE}>
            12칸 중 {filled}칸 채움{empty.length ? ` · 빈 칸 ${empty.length}개` : ""}
          </h2>
          <p className="text-[13px] text-slate-500">{counts.map(([l, n]) => `${l} ${n}건`).join(" · ")}</p>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy || !filled} onClick={run} className={`${BTN_MD} ${BTN_PRIMARY}`}>
            {steps.length ? "다시 점검" : "내용까지 점검"}
          </button>
          {(running || ocrRun) && (
            <button type="button" onClick={() => stop.current?.abort()} className={`${BTN_MD} ${BTN_SECONDARY}`}>
              점검 취소
            </button>
          )}
          <button type="button" disabled={busy || !!empty.length || !filled} onClick={download} className={`${BTN_MD} ${BTN_SECONDARY}`}>
            {zipping ? "만드는 중…" : "제출용 zip 만들기"}
          </button>
        </div>
        {!!filled && !!empty.length && <p className="mt-2 text-[12px] text-slate-500">빈 칸에 자료를 넣거나 &lsquo;자료 없음&rsquo;을 누르면 제출용 zip을 만들 수 있어요.</p>}
        {zipError && (
          <p role="alert" className="mt-2 text-[13px] text-rose-600">
            {zipError}
          </p>
        )}
        <p className="mt-2 text-[12px] text-slate-500">
          양식·정산서·출납부는 서버에서 읽고 저장하지 않아요. 영수증 사진은 &lsquo;금액 읽기&rsquo;를 누른 것만 AI가 읽어요.
        </p>
        {steps.length > 0 && (
          <ul aria-live="polite" className="mt-3 space-y-1 text-[13px]">
            {steps.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                {s.state === "run" ? (
                  <Spinner />
                ) : (
                  <span aria-hidden className="w-3.5 text-center">
                    {{ wait: "·", done: "✓", skip: "–", error: "!", run: "" }[s.state]}
                  </span>
                )}
                <span className="sr-only">{STEP_MARK[s.state]}</span>
                <span className={s.state === "error" ? "text-rose-600" : "text-slate-700"}>{s.label}</span>
                {s.note && <span className="text-slate-400">{s.note}</span>}
              </li>
            ))}
          </ul>
        )}
        <FindingList list={grouped.get(null) ?? []} onFix={fixOf} />
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] font-semibold text-slate-700">정리해 둔 zip·폴더를 한 번에 넣기</summary>
          <DropArea
            busy={busy}
            onLoading={onLoading}
            onPick={pickBulk}
            labels={["zip 고르기", "폴더 고르기"]}
            className={(over) => `mt-2 rounded-2xl border-2 border-dashed px-4 py-5 text-center ${over ? "border-slate-900 bg-slate-50" : "border-slate-200"}`}
          />
          {bulk && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-slate-600">
              어느 폴더로 채울까요?
              {bulk.units.map((u) => (
                <button key={u.root} type="button" disabled={busy} onClick={() => fill(bulk.source, u)} className={`${BTN_SM} ${BTN_SECONDARY}`}>
                  {u.label}
                </button>
              ))}
            </div>
          )}
          {bulkNote && (
            <p aria-live="polite" className="mt-2 text-[13px] text-slate-600">
              {bulkNote}
            </p>
          )}
        </details>
      </section>

      <ul className="mt-4 space-y-3">
        {list.map((s) => {
          const no = s.kit.no;
          const found = grouped.get(no) ?? [];
          const status = s.files.length ? `파일 ${s.files.length}개` : s.none ? "자료 없음" : "비었어요";
          const tone = s.files.length
            ? found.some((f) => f.level !== "확인 필요")
              ? "text-amber-600"
              : "text-emerald-600"
            : s.none
              ? "text-slate-500"
              : "text-rose-600";
          return (
            <li key={no}>
              <DropArea
                busy={busy}
                onLoading={onLoading}
                onPick={(source) => {
                  const part = intoSlot(source.items, s.kit);
                  if (!part.files.length && !part.dirs.length && !part.none) return; // 빈 것을 넣어도 결과는 그대로 (리뷰 L7)
                  reset();
                  add(no, source, part);
                  trackUse(`audit-slot-${no}`); // 어느 칸에 자료를 넣었는지(파일 이름·내용 없음)
                }}
                labels={["파일 넣기", "폴더 넣기"]}
                className={(over) => `rounded-2xl border bg-white p-4 transition ${over ? "border-slate-900 bg-slate-50" : "border-slate-200"}`}
                top={
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[15px] font-bold text-slate-900">
                      {no}) {s.kit.name}
                    </h3>
                    <span className={`shrink-0 text-[12px] font-bold ${tone}`}>{status}</span>
                  </div>
                }
                extra={
                  s.files.length ? (
                    <button type="button" disabled={busy} onClick={() => clearSlot(no)} className={`${BTN_SM} ${BTN_SECONDARY}`}>
                      비우기
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={s.none}
                      disabled={busy}
                      onClick={() => {
                        if (!s.none) trackUse(`audit-none-${no}`);
                        setSlots((prev) => ({ ...prev, [no]: { ...EMPTY, none: !s.none } }));
                      }}
                      className={`${BTN_SM} ${s.none ? BTN_PRIMARY : BTN_SECONDARY}`}
                    >
                      자료 없음
                    </button>
                  )
                }
              >
                <FindingList list={found} onFix={fixOf} />
                {no === settleNo && fixes.length > 0 && structure.settleFile && (
                  <SettleFixer fixes={fixes} file={structure.settleFile} read={(path) => read(path)} busy={busy} />
                )}
                {no === receiptsNo && s.files.length > 0 && (
                  <ReceiptOrganizer
                    part={s}
                    form={form}
                    read={(path) => read(path)}
                    busy={busy}
                    onReading={setOrganizing}
                    onApply={(next, n) => {
                      // 점검 결과는 옛 경로 기준이라 지우되, 읽어 둔 양식은 남겨 나머지 파일도 이어서 정리한다
                      const keep = form;
                      const keepDraft = formDraft; // 양식 칸은 그대로라 고쳐 받기에 채우던 글·체크도 남긴다 (리뷰 L10)
                      const before = moved;
                      reset();
                      setForm(keep);
                      setFormDraft(keepDraft);
                      setSlots((prev) => ({ ...prev, [no]: next }));
                      setMoved(before + n);
                    }}
                  />
                )}
                {no === receiptsNo && moved > 0 && (
                  <p aria-live="polite" className="mt-2 text-[13px] font-semibold text-emerald-700">
                    영수증 {moved}개를 영수증철 번호대로 옮겼어요. &lsquo;내용까지 점검&rsquo;을 다시 눌러 대조해 보세요.
                  </p>
                )}
                {no === planNo && formDraft && structure.formFile && (
                  <FormFixer draft={formDraft} questions={questions} file={structure.formFile} busy={busy} />
                )}
                {no === planNo && !formDraft && Object.keys(questions).length > 0 && (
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
                {no === receiptsNo && photoIds.length > 0 && done && (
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
              </DropArea>
            </li>
          );
        })}
      </ul>
    </>
  );
}
