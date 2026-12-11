// 정기감사 대비 — 제출 자료 12칸 점검과 서버 결과 묶기 (네트워크 없음 — 단위 테스트가 바로 불러 쓴다).
// 제출 자료는 정기감사 공고의 12종으로 고정이다(2026-12-03 사용자 확인) — 칸마다 따로 넣어 빠진 칸을 막고, 칸별로 점검한다.
// 정리한 zip을 한 번에 넣으면 칸에 나눠 담는다(번호·이름으로). 보궐선거면 '직무대행 폴더'·'현 학생회 폴더'를 골라 담는다.
// 공문(26-1): 메일로 내는 zip은 칸 이름 그대로, 빈 칸은 이름 옆에 '자료 없음' — 화면이 그 꼴로 zip을 만들어 준다.

import { Zip, ZipPassThrough } from "fflate";

import { type Finding, type Level } from "./review-model.ts";

export type KitFolder = { no: number; name: string; word: RegExp };
export type KitFinding = Finding & { folder: number | null };
/** 제출 자료 안의 파일·폴더 하나 (경로는 '/'로 나눔) */
export type Item = { path: string; dir: boolean; size: number };

/** 제출 자료 12종 (정기감사 공고 '1. 제출자료'). word: 번호 없는 폴더를 이름으로 알아볼 낱말 */
export const KIT: KitFolder[] = [
  { no: 1, name: "사업계획서 및 평가서", word: /^사업(계획|평가)/ },
  { no: 2, name: "회의록", word: /^회의록/ },
  { no: 3, name: "영수증철", word: /^영수증/ },
  { no: 4, name: "금전출납부 원본", word: /^(금전)?출납부/ },
  { no: 5, name: "통장원본", word: /^통장/ },
  { no: 6, name: "정산서", word: /^정산서/ },
  { no: 7, name: "계약서", word: /^계약서/ },
  { no: 8, name: "홍보물 및 간행물", word: /^(홍보물|간행물)/ },
  { no: 9, name: "발송공문철", word: /^발송공문/ },
  { no: 10, name: "수령공문철", word: /^수령공문/ },
  { no: 11, name: "명단", word: /^명단/ },
  { no: 12, name: "기타 필요하다고 판단되는 자료", word: /^기타/ },
];

const BASIS = "정기감사 공문·메뉴얼";

// '고치는 방법'을 만드는 점검 — 서버 `api/app/auditkit/fix_text.py`의 FORM_CODES·SETTLE_CODES와 같아야 한다(회귀 테스트가 대조).
// 폴더·파일 이름·자료끼리 대조 지적, '표가 없어요' 같은 구조 지적은 고칠 원문이 없어 뺀다
export const FIX_CODES: Record<"form" | "settle", readonly string[]> = {
  form: [
    "form-detail-empty", "form-detail-missing", "form-detail-name", "form-detail-order", "form-detail-period",
    "form-detail-short", "form-detail-unknown", "form-overview-blank", "form-overview-dup",
    "form-overview-month", "form-overview-order", "form-rating", "pledge-empty",
    "receipt-amount", "receipt-empty", "receipt-name", "receipt-number", "receipt-seq", "receipt-source", "receipt-title",
  ],
  settle: [
    "settle-business-sum", "settle-business-unknown", "settle-diff", "settle-no-business",
    "settle-title", "settle-title-year", "settle-total", "settle-txn-amount", "settle-txn-date", "settle-txn-kind",
    "settle-txn-receipt", "settle-txn-year",
  ],
};
export const fixKind = (code: string): "form" | "settle" | null =>
  FIX_CODES.form.includes(code) ? "form" : FIX_CODES.settle.includes(code) ? "settle" : null;
// '1) 이름'이 양식이지만 '1. 이름'·'1_이름'·'01 이름'도 같은 폴더로 본다 (파일럿 12-03) — 끝의 (?!\d)로 '2026 결산'은 빼고
const KIT_SEG = /^0*(\d{1,2})(?!\d)\s*(\)|[.．_\-]|\s)\s*(.*)$/;
const NONE_HEAD = /^[([]\s*자료\s*없음\s*[)\]]\s*[-_]?\s*/;
const NONE_MARK = /자료\s*없음/;
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/i;

export const squash = (s: string) => s.replace(/\s+/g, "");
/** 경로의 파일 이름 */
export const base = (p: string) => p.split("/").pop() ?? p;
const parent = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const extOf = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();
/** 확장자를 뺀 파일 이름 */
export const stem = (p: string) => base(p).replace(/\.[^.]+$/, "");

export function cleanItems(items: Item[]): Item[] {
  return items.filter((i) => i.path && !JUNK.test(i.path));
}

/** 폴더 고르기·끌어 놓기로 읽을 파일 수 상한 (zip은 zip.ts의 MAX_ZIP_ENTRIES) — 큰 폴더를 실수로 놓아 탭이 멈추지 않게 */
export const MAX_PICK_FILES = 5000;

/** 'N) 이름 (자료 없음)'·'(자료 없음) N) 이름' → 번호·이름. strict: 번호 뒤가 양식대로 ')'인가 */
export function kitSeg(seg: string): { no: number; name: string; strict: boolean } | null {
  const m = KIT_SEG.exec(seg.trim().replace(NONE_HEAD, ""));
  if (!m) return null;
  const name = m[3].replace(/[([]?\s*자료\s*없음\s*[)\]]?/g, "").trim();
  return { no: Number(m[1]), name, strict: m[2] === ")" };
}

/** 모든 폴더 경로 (빈 폴더는 zip·끌어 놓기에서만 보인다) */
function dirsOf(items: Item[]): Set<string> {
  const dirs = new Set<string>();
  for (const i of items) {
    let p = i.dir ? i.path : parent(i.path);
    while (p && !dirs.has(p)) {
      dirs.add(p);
      p = parent(p);
    }
  }
  return dirs;
}

// ---------------------------------------------------------------- 정리한 zip에서 제출 단위·폴더 찾기 (한 번에 넣기)

export type Role = "plan" | "receipts" | "ledger" | "settle";
const ROLE_WORD: Record<Role, [RegExp, number]> = {
  plan: [/사업계획/, 1],
  receipts: [/영수증/, 3],
  ledger: [/출납|거래내역/, 4],
  settle: [/정산/, 6],
};

/** 키트에서 역할별 폴더 번호 — 이름으로 찾고, 없으면 기본 번호 */
export function roleNo(kit: KitFolder[], role: Role): number | null {
  const [word, fallback] = ROLE_WORD[role];
  const hit = kit.find((k) => word.test(squash(k.name)));
  if (hit) return hit.no;
  return kit.some((k) => k.no === fallback) ? fallback : null;
}

export type FolderState = {
  kit: KitFolder;
  path: string | null; // 찾지 못하면 null
  seg: string; // 실제 폴더 이름
  marked: boolean; // '자료 없음' 표시
  files: Item[]; // 안의 파일 전부(하위 폴더 포함)
  dirs: string[]; // 바로 아래 폴더 이름 (영수증 사업 폴더 — 빈 폴더도)
};

/** moved: 번호와 이름이 달라 이름대로 칸을 정한 폴더 */
export type Unit = { root: string; label: string; folders: FolderState[]; extra: string[]; moved: string[] };

/** 번호를 뗀 폴더 이름이 그 칸의 이름으로 시작하는가 ('3) 영수증철'·'영수증철_소융대'·'정산서 (자료 없음)').
 * '26-1 정산서 및 감사자료' 같은 제출 폴더는 아니다 */
const nameHit = (seg: string, k: KitFolder) => k.word.test(squash(kitSeg(seg)?.name ?? seg.replace(NONE_HEAD, "")));
const isKitDir = (seg: string, kit: KitFolder[]) => kit.some((k) => nameHit(seg, k));

/** 한 폴더 아래 키트 폴더가 몇 종인가 — 번호로, 번호가 없으면 이름으로 */
function kitHits(kids: string[], kit: KitFolder[], nos: Set<number>): number {
  const got = new Set<number>();
  for (const d of kids) {
    const k = kitSeg(base(d));
    if (k && nos.has(k.no)) got.add(k.no);
    else if (!k) for (const x of kit) if (nameHit(base(d), x)) got.add(x.no);
  }
  return got.size;
}

function filesUnder(items: Item[], dir: string): Item[] {
  return items.filter((i) => !i.dir && i.path.startsWith(`${dir}/`));
}

/** 키트 폴더를 절반 이상 가진 폴더가 제출 단위다 (보궐선거면 둘). 없으면 고른 것 전체를 한 단위로 본다 */
export function findUnits(raw: Item[], kit: KitFolder[]): Unit[] {
  const items = cleanItems(raw);
  const dirs = dirsOf(items);
  const children = new Map<string, string[]>();
  for (const d of dirs) {
    const p = parent(d);
    children.set(p, [...(children.get(p) ?? []), d]);
  }
  const need = Math.max(2, Math.ceil(kit.length / 2));
  const nos = new Set(kit.map((k) => k.no));
  // 키트 폴더 자신('3) 영수증철')은 단위가 아니다 — 안의 '1 여론조사'·'2 MT'가 번호 폴더로 세어진다
  const hits = new Map([...children].map(([r, kids]) => [r, isKitDir(base(r), kit) ? 0 : kitHits(kids, kit, nos)]));
  const roots = [...children.keys()].filter((r) => hits.get(r)! >= need);
  let picked = roots.filter((r) => !roots.some((o) => o !== r && r.startsWith(`${o}/`)));
  // 보궐선거: '직무대행 폴더'는 다 채웠고 '현 학생회 폴더'는 몇 개뿐이어도 같은 층의 형제면 단위로 (파일럿 12-03)
  const sibs = [...children.keys()].filter(
    (r) => !picked.includes(r) && hits.get(r)! >= 2 && picked.some((p) => p && parent(p) === parent(r)) && !picked.some((p) => r.startsWith(`${p}/`)),
  );
  picked = [...picked, ...sibs].sort();
  if (!picked.length) {
    // 절반이 안 되면 번호 폴더가 가장 많은 곳을 단위로 — 있는 폴더까지 '없어요'가 되지 않게 (리뷰 L7)
    let best = "";
    let most = 0;
    for (const [r, n] of hits) {
      if (n > most || (n === most && n > 0 && r.length < best.length)) [best, most] = [r, n];
    }
    if (most > 0) picked = [best];
  }
  const units = (picked.length ? picked : [""]).map((root) => {
    const kids = children.get(root) ?? [];
    const used = new Set<string>();
    const moved: string[] = [];
    // 번호와 이름이 다른 칸을 가리키면('5) 정산서') 이름을 따른다 — 옛 양식 번호로 정산서가 통장 칸에 들어가 서버로 가지 않게 (리뷰 M3)
    const owner = (d: string): number | null => {
      const seg = kitSeg(base(d));
      const named = kit.find((x) => nameHit(base(d), x));
      if (seg && nos.has(seg.no)) {
        if (named && named.no !== seg.no && !nameHit(base(d), kit.find((x) => x.no === seg.no)!)) {
          moved.push(base(d));
          return named.no;
        }
        return seg.no;
      }
      return seg ? null : (named?.no ?? null);
    };
    const owners = new Map(kids.map((d) => [d, owner(d)]));
    const folders = kit.map((k): FolderState => {
      const byName = kids.find((d) => !used.has(d) && owners.get(d) === k.no);
      if (!byName) return { kit: k, path: null, seg: "", marked: false, files: [], dirs: [] };
      used.add(byName);
      const dirs = (children.get(byName) ?? []).map(base);
      return { kit: k, path: byName, seg: base(byName), marked: NONE_MARK.test(base(byName)), files: filesUnder(items, byName), dirs };
    });
    const extra = picked.length
      ? [
          ...kids.filter((d) => !used.has(d)).map((d) => `${base(d)}/`),
          ...items.filter((i) => !i.dir && parent(i.path) === root).map((i) => base(i.path)),
        ]
      : [];
    return { root, label: root ? base(root) : "제출 자료", folders, extra, moved };
  });
  return units;
}

// ---------------------------------------------------------------- 구조 점검

export type ReceiptFile = { id: string; path: string; size: number };
export type FolderIndex = { number: number | null; name: string; files: string[] };

const BIZ_SEG = /^[([]?0*(\d{1,3})(?:\s*[.)\]_\-]\s*|\s+)(\S.*)$/; // '1 사업명'·'1. '·'1_'·'1-'·'(1) ' (파일럿 12-03)
/** '2-1', '02-01', '2-1(2)'(한 영수증의 둘째 장) → '2-1' */
const RECEIPT_STEM = /^0*(\d{1,3})\s*[-_‐-―−]\s*0*(\d{1,3})(?:\s*[(_-]\s*\d{1,2}\s*\)?)?$/;
const HYPHEN_STEM = /^0*\d{1,3}\s*-/;
export const IMAGE_EXT = ["jpg", "jpeg", "png", "webp"];

export function receiptId(file: string): string | null {
  const m = RECEIPT_STEM.exec(stem(file).trim());
  return m ? `${Number(m[1])}-${Number(m[2])}` : null;
}

export type Structure = {
  findings: KitFinding[];
  folders: (FolderIndex & { label: string })[]; // 영수증 사업 폴더 (서버 대조용 — 이름 규칙에 맞는 파일만, label은 화면에만)
  receipts: ReceiptFile[]; // 사진으로 읽을 영수증
  formFile: SlotFile | null;
  settleFile: SlotFile | null;
  cardFiles: SlotFile[];
};

const f = (code: string, level: Level, title: string, detail: string, folder: number | null, where = ""): KitFinding => ({
  code,
  level,
  title,
  detail,
  basis: BASIS,
  where,
  folder,
});

const listing = (xs: string[], n = 6) => xs.slice(0, n).join(", ") + (xs.length > n ? ` 외 ${xs.length - n}개` : "");

// ---------------------------------------------------------------- 칸

/** 칸에 넣은 파일 하나. path: 읽을 때 쓰는 열쇠(화면이 정함), rel: 칸 안 경로('1 여론조사/1-1.jpg') */
export type SlotFile = { path: string; rel: string; size: number };
/** 칸에 넣은 것 — dirs: 칸 바로 아래 폴더(영수증 사업 폴더, 빈 폴더도), none: '자료 없음' */
export type SlotPart = { files: SlotFile[]; dirs: string[]; none: boolean };
export type Slot = SlotPart & { kit: KitFolder };

const topOf = (rel: string) => rel.split("/")[0];

function partOf(items: (Item & { rel: string })[], none: boolean): SlotPart {
  const files = items.filter((i) => !i.dir && i.rel).map((i) => ({ path: i.path, rel: i.rel, size: i.size }));
  const dirs = [...new Set(items.filter((i) => i.rel && (i.dir || i.rel.includes("/"))).map((i) => topOf(i.rel)))];
  return { files, dirs, none: none && !files.length };
}

/**
 * 한 칸에 넣은 것들 → 칸 안 경로. 하나뿐인 바깥 폴더는 벗긴다 — 칸 폴더 자신('3) 영수증철')이거나 바로 아래 파일이 없는 감싼 폴더면.
 * 바로 아래 파일이 있는 사업 폴더('1 여론조사')는 남긴다. 벗긴 폴더 이름에 '자료 없음'이 있으면 none.
 */
export function intoSlot(raw: Item[], k: KitFolder): SlotPart {
  let items = cleanItems(raw).map((i) => ({ ...i, rel: i.path }));
  let none = false;
  for (let guard = 0; guard < 8; guard++) {
    const tops = new Set(items.map((i) => topOf(i.rel)));
    if (tops.size !== 1) break;
    const t = [...tops][0];
    if (!items.some((i) => i.rel.startsWith(`${t}/`) || (i.dir && i.rel === t))) break; // 파일 하나뿐
    const seg = kitSeg(t);
    const kitDir = nameHit(t, k) && (!seg || seg.no === k.no); // '1 영수증'은 사업 폴더 (리뷰 L3)
    if (!kitDir) {
      if (items.some((i) => !i.dir && parent(i.rel) === t)) break;
      if (k.no === roleNo(KIT, "receipts") && BIZ_SEG.test(t.trim())) break; // 하위 폴더만 있는 사업 폴더도 남긴다
    }
    if (NONE_MARK.test(t)) none = true;
    items = items.filter((i) => i.rel !== t).map((i) => ({ ...i, rel: i.rel.slice(t.length + 1) }));
  }
  return partOf(items, none);
}

/** 정리한 zip의 제출 단위 하나 → 칸 번호별로 (칸 폴더 안 경로 그대로) */
export function unitSlots(raw: Item[], unit: Unit): Map<number, SlotPart> {
  const items = cleanItems(raw);
  const out = new Map<number, SlotPart>();
  for (const s of unit.folders) {
    if (!s.path) continue;
    const under = items.filter((i) => i.path.startsWith(`${s.path}/`)).map((i) => ({ ...i, rel: i.path.slice(s.path!.length + 1) }));
    out.set(s.kit.no, partOf(under, s.marked));
  }
  return out;
}

/** 아직 아무것도 넣지 않았고 '자료 없음'도 아닌 칸 */
export const emptySlots = (slots: Slot[]) => slots.filter((s) => !s.files.length && !s.none);

/** 칸별 점검 (빈 칸은 화면이 따로 센다) — 영수증 이름 규칙, 서버로 읽을 파일 고르기 */
export function checkSlots(slots: Slot[]): Structure {
  const out: KitFinding[] = [];
  const of = (r: Role) => slots.find((s) => s.kit.no === roleNo(KIT, r));

  // 영수증: 사업별 폴더 'N 사업명' 안에 'N-k' 파일
  const folders: Structure["folders"] = [];
  const receipts: ReceiptFile[] = [];
  const rec = of("receipts");
  if (rec?.files.length) {
    const loose: string[] = [];
    const badNames: string[] = [];
    const unread: string[] = [];
    const oddSep: string[] = [];
    const biz = new Map<string, FolderIndex & { label: string }>();
    const bizOf = (seg: string) => {
      if (!biz.has(seg)) {
        // 사업 폴더 꼴('1 여론조사')만 이름을 대조에 보낸다 — 그 밖의 폴더 이름(사람 이름이 든 정리본 등)은 서버로 보내지 않는다 (리뷰 M4)
        const m = BIZ_SEG.exec(seg.trim());
        biz.set(seg, { number: m ? Number(m[1]) : null, name: m ? m[2].trim() : "", files: [], label: seg });
      }
      return biz.get(seg)!;
    };
    for (const d of rec.dirs) bizOf(d); // 빈 사업 폴더도 '있음'으로 (파일이 없다는 지적은 서버 대조가 한다)
    for (const file of rec.files) {
      const seg = file.rel.split("/");
      if (seg.length < 2) {
        loose.push(file.rel);
        continue;
      }
      const folder = bizOf(seg[0]);
      const id = receiptId(file.rel);
      if (!id) {
        badNames.push(file.rel);
        continue;
      }
      if (!HYPHEN_STEM.test(stem(file.rel).trim())) oddSep.push(file.rel);
      if (!folder.files.includes(id)) folder.files.push(id);
      if (IMAGE_EXT.includes(extOf(file.rel))) receipts.push({ id, path: file.path, size: file.size });
      else unread.push(file.rel);
    }
    folders.push(...[...biz.values()].slice(0, 100).map((x) => ({ ...x, files: x.files.slice(0, 500) })));
    const r = rec.kit.no;
    if (loose.length)
      out.push(f("receipt-loose", "보완 필요", `사업별 폴더 밖의 영수증 ${loose.length}개`,
        `${listing(loose)} — ‘1 사업명’처럼 사업별 폴더에 넣어 다시 넣어 주세요.`, r));
    if (badNames.length)
      out.push(f("receipt-file-name", "보완 필요", `영수증 파일 이름 ${badNames.length}개가 ‘사업번호-분류번호’가 아니에요`,
        `${listing(badNames)} — ‘2-1.jpg’처럼 영수증철 표의 번호로 이름을 바꿔요.`, r));
    if (oddSep.length)
      out.push(f("receipt-file-dash", "확인 필요", `영수증 파일 이름 ${oddSep.length}개가 ‘-’ 대신 다른 기호로 나뉘었어요`,
        `${listing(oddSep)} — 번호는 맞게 읽었어요. ‘2-1.jpg’로 맞추면 좋아요.`, r));
    if (unread.length)
      out.push(f("receipt-unread", "확인 필요", `사진이 아니라 금액을 읽지 않은 영수증 ${unread.length}개`,
        `${listing(unread)} — PDF·HEIC는 금액 대조에서 빠져요. 번호 대조는 그대로 해요.`, r));
  }

  // 서버로 읽을 파일 고르기
  const inSlot = (r: Role) => of(r)?.files ?? [];
  const docs = inSlot("plan").filter((i) => ["hwp", "hwpx", "docx"].includes(extOf(i.rel)));
  const formFile = docs.find((i) => /양식|감사/.test(base(i.rel))) ?? docs[0] ?? null;
  if (!formFile && inSlot("plan").some((i) => extOf(i.rel) === "pdf"))
    out.push(f("form-pdf-only", "확인 필요", "감사 자료 양식이 PDF뿐이라 칸을 읽지 못했어요",
      "한글(.hwp) 원본을 함께 넣으면 사업계획서·영수증철 표까지 점검해요.", roleNo(KIT, "plan")));
  const sheets = inSlot("settle").filter((i) => ["xlsx", "xlsm"].includes(extOf(i.rel)));
  const settleFile = sheets.find((i) => /정산/.test(base(i.rel))) ?? sheets[0] ?? null;
  const ledger = inSlot("ledger");
  const cardFiles = ledger.filter((i) => ["xlsx", "xlsm"].includes(extOf(i.rel))).slice(0, 4);
  for (const r of ["ledger", "settle"] as Role[]) {
    const xls = inSlot(r).filter((i) => extOf(i.rel) === "xls");
    if (xls.length)
      out.push(f("kit-old-xls", "확인 필요", `예전 엑셀 형식(.xls) ${xls.length}개는 읽지 못했어요`,
        `${listing(xls.map((i) => base(i.rel)))} — 엑셀에서 ‘다른 이름으로 저장 → .xlsx’ 한 파일을 함께 넣으면 대조해요.`, roleNo(KIT, r)));
  }
  return { findings: out, folders, receipts: receipts.slice(0, 1000), formFile, settleFile, cardFiles };
}

/** 메일로 낼 zip의 칸 폴더 이름 — 빈 칸은 이름 옆에 '자료 없음' (26-1 공문) */
export const slotFolder = (s: Slot) => `${s.kit.no}) ${s.kit.name}${s.files.length ? "" : " (자료 없음)"}`;

/** 브라우저에서 만들 제출용 zip 상한 — 넘으면 메모리가 모자라 탭이 멈추고, fflate는 4GB(ZIP64)를 못 쓴다 (리뷰 M1) */
export const MAX_SUBMISSION_BYTES = 1024 * 1024 * 1024;

/** 칸대로 정리한 제출용 zip — 파일을 하나씩 읽어 압축 없이 흘려 담는다(사진·PDF는 이미 압축돼 있다) */
export async function submissionZip(slots: Slot[], read: (file: SlotFile) => Promise<Uint8Array>): Promise<Blob> {
  const total = slots.reduce((n, s) => n + s.files.reduce((m, x) => m + x.size, 0), 0);
  if (total > MAX_SUBMISSION_BYTES)
    throw new Error(`자료가 ${Math.ceil(total / 1024 / 1024)}MB라 이 화면에서 zip을 만들 수 없어요(1GB까지). 칸 이름대로 폴더를 만들어 직접 압축해 주세요.`);
  const chunks: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, data) => {
    if (err) failed = err;
    else chunks.push(data);
  });
  const put = (name: string, data: Uint8Array) => {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(data, true);
  };
  for (const s of slots) {
    const dir = slotFolder(s);
    if (!s.files.length) {
      put(`${dir}/`, new Uint8Array(0));
      continue;
    }
    for (const file of s.files) {
      let data: Uint8Array;
      try {
        data = await read(file);
      } catch (e) {
        throw new Error(`${s.kit.no}) ${s.kit.name} 칸의 ‘${file.rel}’: ${e instanceof Error ? e.message : "읽지 못했어요."}`); // 어느 파일인지 (리뷰 M2)
      }
      put(`${dir}/${file.rel}`, data);
    }
    for (const d of s.dirs) if (!s.files.some((x) => x.rel.startsWith(`${d}/`))) put(`${dir}/${d}/`, new Uint8Array(0));
  }
  zip.end();
  if (failed) throw failed;
  return new Blob(chunks as Uint8Array<ArrayBuffer>[], { type: "application/zip" });
}

// ---------------------------------------------------------------- 서버 결과를 폴더 칸에 나누기

/** 서버 점검 코드 → 키트 폴더 번호 */
export function folderOfCode(code: string, kit: KitFolder[]): number | null {
  if (code.startsWith("receipt-") || code === "settle-cross-receipt") return roleNo(kit, "receipts");
  if (code.startsWith("card-")) return roleNo(kit, "ledger");
  if (code.startsWith("settle-") || code === "recalc") return roleNo(kit, "settle");
  if (code.startsWith("form-")) return roleNo(kit, "plan");
  return null;
}

export const tag = (list: Finding[], kit: KitFinding["folder"] | KitFolder[]): KitFinding[] =>
  list.map((x) => ({ ...x, folder: Array.isArray(kit) ? folderOfCode(x.code, kit) : kit }));

const RANK: Record<Level, number> = { "위반 소지": 0, "보완 필요": 1, "확인 필요": 2 };

/** 폴더 번호별로 나누고 심각한 것부터 */
export function byFolder(list: KitFinding[]): Map<number | null, KitFinding[]> {
  const out = new Map<number | null, KitFinding[]>();
  for (const x of [...list].sort((a, b) => RANK[a.level] - RANK[b.level])) out.set(x.folder, [...(out.get(x.folder) ?? []), x]);
  return out;
}

/** 출납부 엑셀이 여럿(자치비 카드·기금 카드)이면 거래를 합친다 */
export type CardTxn = { date: string; amount: number; merchant: string; cancelled: boolean };
export type CardLog = { txns: CardTxn[]; found: boolean; truncated: boolean };
export function mergeCards(logs: CardLog[]): CardLog | null {
  if (!logs.length) return null;
  const txns = logs.flatMap((l) => l.txns);
  return { txns: txns.slice(0, 3000), found: logs.some((l) => l.found), truncated: logs.some((l) => l.truncated) || txns.length > 3000 };
}
