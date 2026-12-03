// 제출용 zip을 브라우저 안에서 읽는다 — 끝의 목록(중앙 디렉터리)만 먼저 읽고, 필요한 파일만 그때 푼다.
// 사진 수백 장짜리 zip을 통째로 메모리에 올리지 않기 위해서다. 파일은 서버로 보내지 않는다.
// 윈도우 '압축 폴더'로 만든 zip은 이름이 cp949(UTF-8 표시 없음)라 UTF-8로 안 읽히면 euc-kr로 읽는다.

import { inflateSync } from "fflate";

export type ZipEntry = {
  path: string; // 폴더는 '/'로 끝나지 않게 정리한 경로
  dir: boolean;
  size: number; // 풀었을 때 크기
  csize: number;
  method: number;
  offset: number; // 로컬 머리의 위치
  encrypted: boolean;
};

export const MAX_ZIP_ENTRIES = 5000;
export const MAX_ENTRY_BYTES = 30 * 1024 * 1024; // 한 파일을 풀 때 상한 (영수증 사진·양식 문서면 충분)

type Bytes = Pick<Blob, "size" | "slice">;

async function bytesOf(blob: Bytes, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
let korean: TextDecoder | null = null;

/** 이름 글자: UTF-8 표시가 있거나 UTF-8로 읽히면 UTF-8, 아니면 cp949 */
export function decodeName(raw: Uint8Array, utf8Flag: boolean): string {
  let name: string;
  try {
    name = utf8.decode(raw);
  } catch {
    if (utf8Flag) name = new TextDecoder("utf-8").decode(raw);
    else {
      korean ??= new TextDecoder("euc-kr");
      name = korean.decode(raw);
    }
  }
  return name.normalize("NFC"); // 맥에서 만든 zip은 한글이 자모로 나뉘어 있다
}

export async function listZip(blob: Bytes): Promise<ZipEntry[]> {
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await bytesOf(blob, tailStart, blob.size);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip 파일을 읽지 못했어요. 압축을 다시 해서 올려 주세요.");
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("zip이 너무 커요. 폴더를 나눠 압축해 주세요.");
  if (count > MAX_ZIP_ENTRIES) throw new Error(`zip 안 파일이 너무 많아요(${MAX_ZIP_ENTRIES}개까지).`);
  if (cdOffset + cdSize > blob.size) throw new Error("zip 파일이 잘렸어요. 다시 압축해 올려 주세요.");

  const cd = await bytesOf(blob, cdOffset, cdOffset + cdSize);
  const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip 목록이 깨졌어요. 다시 압축해 올려 주세요.");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const raw = decodeName(cd.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0).replace(/\\/g, "/");
    p += 46 + nameLen + extraLen + commentLen;
    const dir = raw.endsWith("/");
    const path = raw.replace(/\/+$/, "");
    if (!path || path.split("/").some((s) => s === "..")) continue;
    out.push({ path, dir, size, csize, method, offset, encrypted: (flags & 1) !== 0 });
  }
  return out;
}

/** max: 풀 크기 상한 — 서버로 읽을 파일은 기본값, 제출용 zip에 그대로 옮길 때는 더 크게 */
export async function readZipEntry(blob: Bytes, e: ZipEntry, max = MAX_ENTRY_BYTES): Promise<Uint8Array> {
  if (e.dir) throw new Error("폴더는 읽을 수 없어요.");
  if (e.encrypted) throw new Error("암호가 걸린 파일이라 읽지 못했어요.");
  if (e.size > max) throw new Error("파일이 너무 커요.");
  const head = await bytesOf(blob, e.offset, e.offset + 30);
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || hv.getUint32(0, true) !== 0x04034b50) throw new Error("zip 안 파일을 읽지 못했어요.");
  const start = e.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
  const data = await bytesOf(blob, start, start + e.csize);
  let out: Uint8Array;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = inflateSync(data, { out: new Uint8Array(e.size) });
  else throw new Error("지원하지 않는 압축 방식이에요. 윈도우 '압축(ZIP) 폴더'로 다시 압축해 주세요.");
  if (out.length !== e.size) throw new Error("zip 안 파일이 깨졌어요.");
  return out;
}
