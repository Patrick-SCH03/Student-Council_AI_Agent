// 정기감사 대비 — 영수증 파일 자동 정리 제안 (네트워크 없음, 단위 테스트가 바로 불러 쓴다).
// '사업별 폴더 밖 영수증'·'사업번호-분류번호가 아닌 이름'을 영수증철 표(감사 자료 양식)에 맞춰 'N 사업명/N-k.jpg'로 옮길 안을 만든다.
// 짝은 ① 이미 번호가 맞는 이름 ② 사진에서 읽은 금액이 영수증철 한 줄과만, 그 금액의 사진도 하나뿐일 때 ③ 남은 파일 수와 남은 줄 수가
// 같을 때 이름 순서로만 정한다. ③과 짝을 못 찾은 것은 사용자가 직접 고른다 — 반영은 항목마다 확인한 것만 (2026-12-11 사용자 결정).

import { IMAGE_EXT, type SlotFile, type SlotPart, extOf, receiptId, squash, stem } from "./auditkit-model.ts";

export type BookLite = { number: number | null; name: string; rows: { no: string; amount: number | null }[] };
export type PlanLite = { no: number; name: string };
/** 영수증철 표의 한 줄 = 파일 하나가 가야 할 자리 */
export type Target = { id: string; biz: number; seq: number; amount: number | null };
/**
 * folder: 이름의 번호와 들어 있는 사업 폴더 번호가 다르다 — 어느 쪽이 맞는지 몰라 기본 체크하지 않는다.
 * absent: 이름이 번호 꼴이지만 영수증철 표에 없는 번호다('12-25.jpg' 같은 촬영일일 수 있다) — 기본 체크하지 않는다
 */
export type Why = "named" | "folder" | "absent" | "amount" | "order" | "none";
/** to가 빈 문자열이면 짝을 못 찾았다 */
export type Move = { path: string; from: string; to: string; target: string; why: Why };

// '1 사업'·'01.사업'·'(1) 사업' — 구분자 뒤가 숫자면 날짜('12.25 송년회')·번호('3-1 영수증')라 사업 폴더로 보지 않는다
const BIZ_SEG = /^[([]?0*(\d{1,3})(?:\s*[.)\]_\-]\s*|\s+)(?!\d)(\S.*)$/;
/** 이름 순서 — '영수증 (2)'가 '(10)'보다 앞에 */
const natural = (a: string, b: string) => a.localeCompare(b, "ko", { numeric: true });
/** 이름 순서로 자리를 줄 수 있는 파일 — 사진과 PDF만 (엑셀·한글 파일은 영수증 한 장이 아니다) */
const isScan = (rel: string) => IMAGE_EXT.includes(extOf(rel)) || extOf(rel) === "pdf";
/** 같은 자리에 둘째 장 이상은 '(2)'~'(99)' — receiptId가 두 자리까지 읽는다 */
const MAX_COPIES = 99;

/** 분류번호 칸 '3'·'1-3'·'3번' → 3. 못 읽거나 999를 넘으면 null */
function seqOf(no: string): number | null {
  const nums = no.match(/\d+/g);
  const n = nums ? Number(nums[nums.length - 1]) : NaN;
  return n >= 1 && n <= 999 ? n : null;
}

export function targetsOf(books: BookLite[]): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const b of books) {
    if (b.number === null) continue;
    const seqs = b.rows.map((r) => seqOf(r.no));
    const used = new Set(seqs.filter((s): s is number => s !== null));
    b.rows.forEach((r, i) => {
      let seq = seqs[i];
      if (seq === null) {
        // 빈 칸은 줄 순서, 그 번호를 다른 줄이 쓰면 그 사업에서 아직 안 쓴 다음 번호
        seq = i + 1;
        while (used.has(seq)) seq++;
        used.add(seq);
      }
      const id = `${b.number}-${seq}`;
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, biz: b.number!, seq, amount: r.amount });
    });
  }
  return out;
}

/** 사업 번호 → 이름 (영수증철 표 먼저, 없으면 전체 사업계획서) */
function bizNames(plan: PlanLite[], books: BookLite[]): Map<number, string> {
  const names = new Map<number, string>();
  for (const b of books) if (b.number !== null && b.name.trim()) names.set(b.number, b.name.trim());
  for (const p of plan) if (!names.has(p.no) && p.name.trim()) names.set(p.no, p.name.trim());
  return names;
}

/** 사업명을 폴더 이름으로 — '/'·윈도우 금지 글자·줄바꿈을 지우고 끝의 점·공백을 뗀다. 남는 게 없으면 null */
export function safeFolderName(name: string): string | null {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "")
    .slice(0, 60)
    .trim();
  return s && !/^\.+$/.test(s) ? s : null;
}

/**
 * 폴더·파일 이름에 사업명(또는 사업명의 낱말)이 들어 있으면 그 사업 — '간식드리미 (3).jpg' → '기말고사 간식드리미'.
 * 맞은 글자 수가 가장 많은 사업 하나, 같은 점수가 둘이면 모른다
 */
function guessBiz(text: string, names: Map<number, string>): number | null {
  const t = squash(text);
  let best: number | null = null;
  let score = 0;
  let tie = false;
  for (const [no, name] of names) {
    const whole = squash(name);
    const s = whole.length >= 2 && t.includes(whole) ? whole.length * 2 : name.split(/\s+/).filter((w) => w.length >= 2 && t.includes(w)).reduce((n, w) => n + w.length, 0);
    if (!s) continue;
    if (s > score) [best, score, tie] = [no, s, false];
    else if (s === score) tie = true;
  }
  return tie ? null : best;
}

/** 읽은 금액(양수인 수)만 — NaN·0·음수·문자열은 짝을 짓지 않는다 */
const wonOf = (amounts: Record<string, number | null>, path: string): number | null => {
  const v = amounts[path];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
};

/**
 * 영수증 칸의 파일들 → 옮길 안. amounts: 파일 열쇠(path) → 사진에서 읽은 금액(못 읽으면 null).
 * 이미 'N 사업명/N-k'로 맞는 파일은 안에 넣지 않는다.
 */
export function planMoves(part: SlotPart, plan: PlanLite[], books: BookLite[], amounts: Record<string, number | null> = {}): Move[] {
  const names = bizNames(plan, books);
  const targets = targetsOf(books);
  const byBiz = new Map<number, Target[]>();
  for (const t of targets) byBiz.set(t.biz, [...(byBiz.get(t.biz) ?? []), t]);

  const taken = new Set<string>();
  const moves: Move[] = [];
  const pending = new Map<number, SlotFile[]>(); // 사업은 알지만 번호를 못 정한 파일
  const lost: SlotFile[] = [];

  for (const file of part.files) {
    const segs = file.rel.split("/");
    const top = segs.length > 1 ? segs[0] : null;
    const topNo = top ? BIZ_SEG.exec(top.trim()) : null;
    const id = receiptId(file.rel);
    if (id) {
      const biz = Number(id.split("-")[0]);
      if (topNo && Number(topNo[1]) === biz && segs.length === 2) {
        taken.add(id); // 이미 제자리
        continue;
      }
      taken.add(id);
      // 다른 사업 폴더 안의 '1-1.jpg' — 폴더 안에서 순번만 매긴 것일 수 있다
      const why: Why = topNo && Number(topNo[1]) !== biz ? "folder" : targets.length && !targets.some((t) => t.id === id) ? "absent" : "named";
      moves.push({ path: file.path, from: file.rel, to: "", target: id, why });
      continue;
    }
    const biz = topNo ? Number(topNo[1]) : (guessBiz(top ?? "", names) ?? guessBiz(stem(file.rel), names));
    if (biz !== null && byBiz.has(biz)) pending.set(biz, [...(pending.get(biz) ?? []), file]);
    else lost.push(file);
  }

  /** 금액이 남은 줄 하나와만 같고, 같은 금액의 사진도 이 묶음에 하나뿐일 때만 짝 */
  const byAmount = (files: SlotFile[], free: () => Target[]) => {
    const count = new Map<number, number>();
    for (const f of files) {
      const won = wonOf(amounts, f.path);
      if (won !== null) count.set(won, (count.get(won) ?? 0) + 1);
    }
    const left: SlotFile[] = [];
    for (const file of files) {
      const won = wonOf(amounts, file.path);
      const hits = won !== null && count.get(won) === 1 ? free().filter((t) => t.amount === won) : [];
      if (hits.length === 1) {
        taken.add(hits[0].id);
        moves.push({ path: file.path, from: file.rel, to: "", target: hits[0].id, why: "amount" });
      } else left.push(file);
    }
    return left;
  };

  for (const [biz, files] of pending) {
    const free = () => (byBiz.get(biz) ?? []).filter((t) => !taken.has(t.id));
    const left = byAmount(files, free);
    // ③ 남은 사진 수 = 남은 줄 수면 이름 순서대로 (확인 전엔 체크하지 않는다)
    const rest = free();
    const scans = left.filter((f) => isScan(f.rel)).sort((a, b) => natural(a.rel, b.rel));
    const others = left.filter((f) => !isScan(f.rel));
    if (scans.length && scans.length === rest.length) {
      scans.forEach((file, i) => {
        taken.add(rest[i].id);
        moves.push({ path: file.path, from: file.rel, to: "", target: rest[i].id, why: "order" });
      });
    } else others.unshift(...scans);
    for (const file of others.sort((a, b) => natural(a.rel, b.rel))) moves.push({ path: file.path, from: file.rel, to: "", target: "", why: "none" });
  }
  // 사업을 모르는 파일도 금액이 남은 줄 하나와만 같으면 짝 (폴더 밖에 흩어진 사진)
  const loose = byAmount([...lost].sort((a, b) => natural(a.rel, b.rel)), () => targets.filter((t) => !taken.has(t.id)));
  for (const file of loose) moves.push({ path: file.path, from: file.rel, to: "", target: "", why: "none" });

  return withPaths(moves, part, folderNamer(part, plan, books));
}

/** 고른 자리(target)로 새 경로를 채운다 — 같은 자리에 둘째 장이면 'N-k(2)', 99장을 넘으면 옮기지 않는다 */
export function withPaths(moves: Move[], part: SlotPart, folder: (biz: number) => string | null): Move[] {
  const moving = new Set(moves.map((m) => m.path));
  // 확장자가 달라도 같은 번호면 같은 영수증 자리다 ('1-1.jpg'가 있으면 '1-1.png'는 둘째 장)
  const noExt = (p: string) => p.replace(/\.[^./]+$/, "");
  const used = new Set(part.files.filter((f) => !moving.has(f.path)).map((f) => noExt(f.rel)));
  return moves.map((m) => {
    if (!m.target) return { ...m, to: "" };
    const [biz, seq] = m.target.split("-").map(Number);
    const ext = extOf(m.from);
    const dir = folder(biz);
    if (!dir) return { ...m, to: "" }; // 사업 이름을 모르면 폴더를 지어내지 않는다 (양식을 읽기 전)
    let name = `${dir}/${biz}-${seq}`;
    for (let n = 2; used.has(name); n++) {
      if (n > MAX_COPIES) return { ...m, to: "" };
      name = `${dir}/${biz}-${seq}(${n})`;
    }
    used.add(name);
    return { ...m, to: ext ? `${name}.${ext}` : name };
  });
}

/** 사업 번호 → 폴더 이름. 이미 있는 'N 이름' 폴더 우선, 없으면 'N 사업명', 사업명을 모르면 null */
export function folderNamer(part: SlotPart, plan: PlanLite[], books: BookLite[]): (biz: number) => string | null {
  const names = bizNames(plan, books);
  const own = new Map<number, string>();
  for (const d of part.dirs) {
    const m = BIZ_SEG.exec(d.trim());
    if (m && !own.has(Number(m[1]))) own.set(Number(m[1]), d);
  }
  return (biz) => {
    const mine = own.get(biz);
    if (mine) return mine;
    const name = safeFolderName(names.get(biz) ?? "");
    return name ? `${biz} ${name}` : null;
  };
}

/** 확인한 것만 칸에 반영 — 파일 열쇠(path)는 그대로, 칸 안 경로(rel)만 바꾼다. 비게 된 옛 폴더는 뺀다 */
export function applyMoves(part: SlotPart, chosen: Move[]): SlotPart {
  const to = new Map(chosen.filter((m) => m.to).map((m) => [m.path, m.to]));
  const files = part.files.map((f) => (to.has(f.path) ? { ...f, rel: to.get(f.path)! } : f));
  const tops = (fs: SlotFile[]) => new Set(fs.filter((f) => f.rel.includes("/")).map((f) => f.rel.split("/")[0]));
  const hadFiles = tops(part.files);
  const now = tops(files);
  const dirs = [...new Set([...part.dirs.filter((d) => !hadFiles.has(d) || now.has(d)), ...now])];
  return { ...part, files, dirs };
}

/** 금액을 읽어 볼 사진 — 사업은 알지만 번호가 없는 것 (이미 번호가 있으면 읽지 않는다) */
export const photosToRead = (moves: Move[]) => moves.filter((m) => (m.why === "order" || m.why === "none") && IMAGE_EXT.includes(extOf(m.from)));
