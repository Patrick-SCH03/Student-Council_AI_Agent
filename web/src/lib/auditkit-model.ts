// 정기감사 대비 — 제출 폴더 구성 점검과 서버 결과 묶기 (네트워크 없음 — 단위 테스트가 바로 불러 쓴다).
// 기준은 감사특별위원회가 준 빈 폴더 양식(키트): 'N) 이름' 폴더들. 키트를 안 올리면 소융대 26-1 12종을 쓴다.
// 공문(26-1): 제출은 키트와 똑같이 정리한 zip 하나, 빈 폴더는 이름 옆에 '자료 없음',
// 보궐선거로 직무대행과 현 회장이 다르면 제출 폴더 안을 '직무대행 폴더'·'현 학생회 폴더'로 나눈다.

import { josa } from "./format.ts";
import { type Finding, type Level } from "./review-model.ts";
import { type Store, browserStore } from "./storage.ts";

export type KitFolder = { no: number; name: string };
export type KitFinding = Finding & { folder: number | null };
/** 제출 자료 안의 파일·폴더 하나 (경로는 '/'로 나눔) */
export type Item = { path: string; dir: boolean; size: number };

/** 기본 키트 — 번호로 맞춘다(이름은 화면 표시용). 키트를 올리면 그 이름까지 비교한다 */
export const DEFAULT_KIT: KitFolder[] = [
  { no: 1, name: "사업계획서 및 평가서" },
  { no: 2, name: "회의록" },
  { no: 3, name: "영수증철" },
  { no: 4, name: "금전출납부 원본" },
  { no: 5, name: "통장 사본" },
  { no: 6, name: "정산서" },
  { no: 7, name: "계약서" },
  { no: 8, name: "홍보물" },
  { no: 9, name: "발송공문" },
  { no: 10, name: "수령공문" },
  { no: 11, name: "명단" },
  { no: 12, name: "기타 필요하다고 판단되는 자료" },
];

const BASIS = "정기감사 공문·메뉴얼";
// '1) 이름'이 양식이지만 '1. 이름'·'1_이름'·'01 이름'도 같은 폴더로 본다 (파일럿 12-03) — 끝의 (?!\d)로 '2026 결산'은 빼고
const KIT_SEG = /^0*(\d{1,2})(?!\d)\s*(\)|[.．_\-]|\s)\s*(.*)$/;
const NONE_HEAD = /^[([]\s*자료\s*없음\s*[)\]]\s*[-_]?\s*/;
const NONE_MARK = /자료\s*없음/;
const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/i;

export const squash = (s: string) => s.replace(/\s+/g, "");
const base = (p: string) => p.split("/").pop() ?? p;
const parent = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const extOf = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();
const stem = (p: string) => base(p).replace(/\.[^.]+$/, "");

export function cleanItems(items: Item[]): Item[] {
  return items.filter((i) => i.path && !JUNK.test(i.path));
}

/** 폴더 고르기·끌어 놓기로 읽을 파일 수 상한 (zip은 zip.ts의 MAX_ZIP_ENTRIES) — 큰 폴더를 실수로 놓아 탭이 멈추지 않게 */
export const MAX_PICK_FILES = 5000;

/** 'N) 이름 (자료 없음)'·'(자료 없음) N) 이름' → 번호·이름. strict: 번호 뒤가 양식대로 ')'인가 */
export function kitSeg(seg: string): (KitFolder & { strict: boolean }) | null {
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

/** 빈 키트(zip·폴더)에서 'N) 이름' 폴더 목록을 읽는다 — 가장 얕은 층의 것만, 3개 미만이면 키트가 아니다 */
export function parseKit(items: Item[]): KitFolder[] {
  const found = new Map<number, { depth: number; name: string }>();
  let shallowest = Infinity;
  for (const d of dirsOf(cleanItems(items))) {
    const k = kitSeg(base(d));
    if (!k) continue;
    const depth = d.split("/").length;
    if (depth < shallowest) {
      shallowest = depth;
      found.clear();
    }
    if (depth === shallowest && !found.has(k.no) && k.name) found.set(k.no, { depth, name: k.name });
  }
  const kit = [...found].map(([no, v]) => ({ no, name: v.name })).sort((a, b) => a.no - b.no);
  return kit.length >= 3 ? kit : [];
}

// ---------------------------------------------------------------- 키트 기억 (계정별, 이 브라우저에만)

const kitKey = (owner: string) => `audit-kit:${owner}`;

export function loadKit(owner: string, store: Store | null = browserStore()): KitFolder[] | null {
  if (!store) return null;
  try {
    const raw = JSON.parse(store.getItem(kitKey(owner)) ?? "null") as unknown;
    if (!Array.isArray(raw)) return null;
    const kit = raw
      .filter((k): k is KitFolder => !!k && typeof k.no === "number" && typeof k.name === "string")
      .map((k) => ({ no: Math.trunc(k.no), name: k.name.slice(0, 80) }))
      .filter((k) => k.no >= 1 && k.no <= 99)
      .slice(0, 40);
    return kit.length >= 3 ? kit : null;
  } catch {
    return null;
  }
}

export function saveKit(owner: string, kit: KitFolder[] | null, store: Store | null = browserStore()): void {
  if (!store) return;
  try {
    store.setItem(kitKey(owner), JSON.stringify(kit ?? null));
  } catch {
    // 용량 초과 등은 무시
  }
}

// ---------------------------------------------------------------- 제출 단위·폴더 찾기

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

export type Unit = { root: string; label: string; folders: FolderState[]; extra: string[] };

/** 번호 없는 폴더가 키트 이름을 담았는가 ('정산서 (자료 없음)'·'영수증철_소융대') */
const nameHit = (seg: string, k: KitFolder) => k.name.length >= 2 && squash(seg.replace(NONE_HEAD, "")).includes(squash(k.name));

/** 키트 폴더 자신인가 — 번호를 뗀 이름이 키트 이름으로 시작('3) 영수증철'·'영수증철_소융대'). '26-1 정산서 및 감사자료' 같은 제출 폴더는 아니다 */
function isKitDir(seg: string, kit: KitFolder[]): boolean {
  const name = squash(kitSeg(seg)?.name ?? seg.replace(NONE_HEAD, ""));
  return kit.some((k) => k.name.length >= 2 && name.startsWith(squash(k.name)));
}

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
    const folders = kit.map((k): FolderState => {
      const byNo = kids.find((d) => !used.has(d) && kitSeg(base(d))?.no === k.no);
      const byName = byNo ?? kids.find((d) => !used.has(d) && !kitSeg(base(d)) && nameHit(base(d), k));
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
    return { root, label: root ? base(root) : "제출 자료", folders, extra };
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
  folders: FolderIndex[]; // 영수증 사업 폴더 (서버 대조용 — 이름 규칙에 맞는 파일만)
  receipts: ReceiptFile[]; // 사진으로 읽을 영수증
  formFile: Item | null;
  settleFile: Item | null;
  cardFiles: Item[];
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
const label = (k: KitFolder) => `${k.no}) ${k.name}`;

/**
 * 폴더 구성 점검. dirsListed: 빈 폴더까지 보이는가(zip·끌어 놓기) — '폴더 고르기'는 빈 폴더가 안 보여 '없음'을 확인 필요로 낮춘다.
 * customKit: 올린 키트 기준이면 폴더 이름도 비교한다.
 */
export function checkStructure(unit: Unit, kit: KitFolder[], dirsListed: boolean, customKit: boolean): Structure {
  const out: KitFinding[] = [];
  const no = (r: Role) => roleNo(kit, r);
  for (const s of unit.folders) {
    const k = s.kit;
    if (!s.path) {
      out.push(
        dirsListed
          ? f("kit-folder-missing", "보완 필요", `‘${label(k)}’ 폴더가 없어요`,
              "받은 폴더 양식과 똑같이 모든 폴더를 두고, 낼 자료가 없으면 폴더 이름 옆에 ‘자료 없음’을 적어요.", k.no)
          : f("kit-folder-missing", "확인 필요", `‘${label(k)}’ 폴더가 보이지 않아요`,
              "폴더 고르기로는 빈 폴더가 보이지 않아요. 빈 폴더라면 이름 옆에 ‘자료 없음’을 적었는지 확인해요 — 제출할 zip을 올리면 정확히 볼 수 있어요.", k.no),
      );
      continue;
    }
    if (!s.files.length && !s.marked)
      out.push(f("kit-folder-empty", "보완 필요", `‘${s.seg}’ 폴더가 비었는데 ‘자료 없음’ 표시가 없어요`,
        `낼 자료가 없으면 폴더 이름을 ‘${label(k)} (자료 없음)’처럼 바꿔요.`, k.no, s.seg));
    if (s.files.length && s.marked)
      out.push(f("kit-folder-marked", "확인 필요", `‘${s.seg}’ 폴더에 ‘자료 없음’ 표시가 있는데 파일이 ${s.files.length}개 있어요`,
        "자료가 있으면 ‘자료 없음’을 지워요.", k.no, s.seg));
    const got = kitSeg(s.seg);
    if (customKit && got && squash(got.name) !== squash(k.name))
      out.push(f("kit-folder-name", "확인 필요", `‘${s.seg}’ 폴더 이름이 양식과 달라요`, `받은 양식의 이름은 ${josa(`‘${label(k)}’`, "이에요", "예요")}.`, k.no, s.seg));
    if (!got)
      out.push(f("kit-folder-name", "확인 필요", `‘${s.seg}’ 폴더에 번호가 없어요`, `양식처럼 ${josa(`‘${label(k)}’`, "으로", "로")} 이름을 맞춰요.`, k.no, s.seg));
  }
  const loose = unit.folders.filter((s) => s.path && kitSeg(s.seg) && !kitSeg(s.seg)!.strict).map((s) => s.seg);
  if (loose.length)
    out.push(f("kit-folder-sep", "확인 필요", `폴더 이름 ${loose.length}개의 번호 뒤를 ‘)’로 맞춰 주세요`,
      `${listing(loose)} — 받은 양식처럼 ‘3) 영수증철’ 꼴로 적어요. 번호는 맞게 읽었어요.`, null, unit.label));
  if (unit.extra.length)
    out.push(f("kit-extra", "확인 필요", `양식에 없는 폴더·파일 ${unit.extra.length}개가 있어요`,
      `${listing(unit.extra)} — 맞는 번호 폴더 안으로 옮기거나, 따로 낼 자료면 ‘기타’ 폴더에 넣어요.`, null, unit.label));

  // 영수증: 사업별 폴더 'N 사업명' 안에 'N-k' 파일
  const folders: FolderIndex[] = [];
  const receipts: ReceiptFile[] = [];
  const rec = unit.folders.find((s) => s.kit.no === no("receipts"));
  if (rec?.path) {
    const loose: string[] = [];
    const badNames: string[] = [];
    const unread: string[] = [];
    const oddSep: string[] = [];
    const biz = new Map<string, FolderIndex>();
    const bizOf = (seg: string) => {
      if (!biz.has(seg)) {
        const m = BIZ_SEG.exec(seg.trim());
        biz.set(seg, { number: m ? Number(m[1]) : null, name: (m ? m[2] : seg).trim(), files: [] });
      }
      return biz.get(seg)!;
    };
    for (const d of rec.dirs) bizOf(d); // 빈 사업 폴더도 '있음'으로 (파일이 없다는 지적은 서버 대조가 한다)
    for (const file of rec.files) {
      const rel = file.path.slice(rec.path.length + 1);
      const seg = rel.split("/");
      if (seg.length < 2) {
        loose.push(rel);
        continue;
      }
      const folder = bizOf(seg[0]);
      const id = receiptId(rel);
      if (!id) {
        badNames.push(rel);
        continue;
      }
      if (!HYPHEN_STEM.test(stem(rel).trim())) oddSep.push(rel);
      if (!folder.files.includes(id)) folder.files.push(id);
      if (IMAGE_EXT.includes(extOf(rel))) receipts.push({ id, path: file.path, size: file.size });
      else unread.push(rel);
    }
    folders.push(...[...biz.values()].slice(0, 100).map((x) => ({ ...x, files: x.files.slice(0, 500) })));
    const r = rec.kit.no;
    if (loose.length)
      out.push(f("receipt-loose", "보완 필요", `영수증철 폴더 바로 아래 파일 ${loose.length}개`,
        `${listing(loose)} — 사업별 폴더(‘1 사업명’) 안에 넣어요.`, r, rec.seg));
    if (badNames.length)
      out.push(f("receipt-file-name", "보완 필요", `영수증 파일 이름 ${badNames.length}개가 ‘사업번호-분류번호’가 아니에요`,
        `${listing(badNames)} — ‘2-1.jpg’처럼 영수증철 표의 번호로 이름을 바꿔요.`, r, rec.seg));
    if (oddSep.length)
      out.push(f("receipt-file-dash", "확인 필요", `영수증 파일 이름 ${oddSep.length}개가 ‘-’ 대신 다른 기호로 나뉘었어요`,
        `${listing(oddSep)} — 번호는 맞게 읽었어요. 양식처럼 ‘2-1.jpg’로 맞추면 좋아요.`, r, rec.seg));
    if (unread.length)
      out.push(f("receipt-unread", "확인 필요", `사진이 아니라 금액을 읽지 않은 영수증 ${unread.length}개`,
        `${listing(unread)} — PDF·HEIC는 금액 대조에서 빠져요. 번호 대조는 그대로 해요.`, r, rec.seg));
  }

  // 서버로 읽을 파일 고르기
  const inFolder = (r: Role) => unit.folders.find((s) => s.kit.no === no(r))?.files ?? [];
  const docs = inFolder("plan").filter((i) => ["hwp", "hwpx", "docx"].includes(extOf(i.path)));
  const formFile = docs.find((i) => /양식|감사/.test(base(i.path))) ?? docs[0] ?? null;
  if (!formFile && inFolder("plan").some((i) => extOf(i.path) === "pdf"))
    out.push(f("form-pdf-only", "확인 필요", "감사 자료 양식이 PDF뿐이라 칸을 읽지 못했어요",
      "한글(.hwp) 원본을 같은 폴더에 함께 넣으면 사업계획서·영수증철 표까지 점검해요.", no("plan")));
  const sheets = inFolder("settle").filter((i) => ["xlsx", "xlsm"].includes(extOf(i.path)));
  const settleFile = sheets.find((i) => /정산/.test(base(i.path))) ?? sheets[0] ?? null;
  const ledger = inFolder("ledger");
  const cardFiles = ledger.filter((i) => ["xlsx", "xlsm"].includes(extOf(i.path))).slice(0, 4);
  const xls = [...ledger, ...inFolder("settle")].filter((i) => extOf(i.path) === "xls");
  if (xls.length)
    out.push(f("kit-old-xls", "확인 필요", `예전 엑셀 형식(.xls) ${xls.length}개는 읽지 못했어요`,
      "엑셀에서 ‘다른 이름으로 저장 → .xlsx’ 한 파일을 함께 넣으면 대조해요. 원본 .xls는 그대로 둬요.", no("ledger"), listing(xls.map((i) => base(i.path)))));
  return { findings: out, folders, receipts: receipts.slice(0, 1000), formFile, settleFile, cardFiles };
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
