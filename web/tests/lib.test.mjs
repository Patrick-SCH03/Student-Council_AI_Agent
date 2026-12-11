// 서버·브라우저 없이 도는 프론트 순수 로직 테스트 (Node 내장 테스트 러너 + 타입 제거 실행)
import assert from "node:assert/strict";
import { test } from "node:test";

import { ChatBlockedError, streamChat } from "../src/lib/api.ts";
import { fmt, usd } from "../src/lib/format.ts";
import { answerLabel, questionTypeLabel } from "../src/lib/answer.ts";
import { LIMIT_MAX, parseLimit } from "../src/lib/limits.ts";

test("parseLimit: 빈 값·소수·음수·문자·상한 초과는 저장하지 않는다 (빈 칸이 0=무제한이 되지 않게)", () => {
  for (const bad of ["", "  ", "1.5", "-1", "abc", "1e3", String(LIMIT_MAX.daily_limit_total + 1)]) {
    assert.equal(parseLimit(bad, LIMIT_MAX.daily_limit_total), null, JSON.stringify(bad));
  }
  assert.equal(parseLimit(" 300 ", LIMIT_MAX.daily_limit_total), 300);
  assert.equal(parseLimit("0", LIMIT_MAX.daily_limit_total), 0);
  assert.equal(parseLimit(String(LIMIT_MAX.cache_ttl_hours), LIMIT_MAX.cache_ttl_hours), 720);
});

/** 주어진 조각 그대로 흘려보내는 SSE 응답으로 fetch를 바꿔 끼운다. */
function withFetch(response, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => response;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

async function collect(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}

test("streamChat: 조각 경계·한글 멀티바이트가 잘려 와도 이벤트를 온전히 복원하고, 깨진 이벤트는 건너뛴다", async () => {
  const event = 'data: {"type": "token", "content": "규정 검토"}\n\n';
  const bytes = new TextEncoder().encode(event);
  // 한글 글자 중간에서 바이트를 자른다
  const cut = bytes.findIndex((b) => b >= 0x80) + 1; // '규'(3바이트)의 첫 바이트 뒤
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.enqueue(encoder.encode('data: {깨진 JSON\n\n: keep-alive\n\ndata: {"type": "result", "risk_level": "낮음"}\n\n'));
      controller.close();
    },
  });
  const events = await withFetch(new Response(body, { status: 200 }), () => collect(streamChat("질문")));
  assert.deepEqual(events, [
    { type: "token", content: "규정 검토" },
    { type: "result", risk_level: "낮음" },
  ]);
});

test("streamChat: 마지막 이벤트가 여러 조각으로 나뉘어 와도 하나로 합친다", async () => {
  const events = await withFetch(
    sseResponse(['data: {"type": "st', 'age", "label": "분석 중"}', "\n", "\n"]),
    () => collect(streamChat("질문")),
  );
  assert.deepEqual(events, [{ type: "stage", label: "분석 중" }]);
});

test("streamChat: 429는 서버가 준 사유로 ChatBlockedError, 그 밖의 실패는 상태 코드를 알린다", async () => {
  const blocked = new Response(JSON.stringify({ detail: "오늘 한도를 다 썼어요." }), { status: 429 });
  await assert.rejects(
    withFetch(blocked, () => collect(streamChat("질문"))),
    (e) => e instanceof ChatBlockedError && e.message === "오늘 한도를 다 썼어요.",
  );
  await assert.rejects(
    withFetch(new Response("x", { status: 502 }), () => collect(streamChat("질문"))),
    /서버 오류 \(502\)/,
  );
});

test("usd: 달러로만 표기하고, 1달러 미만은 소수 넷째 자리까지 보인다", () => {
  assert.equal(usd(0), "$0");
  assert.equal(usd(0.0053), "$0.0053");
  assert.equal(usd(9.1311), "$9.13");
  assert.equal(usd(1234.5), "$1,234.50");
  assert.equal(fmt(12345), "12,345");
});

test("answerLabel: 행위 질문·옛 답변은 위험도, 규정 안내·기록 조회는 질문 유형 — 단 위험도가 낮음이 아니면 숨기지 않는다", () => {
  const label = (question_type, risk_level) =>
    answerLabel({ risk_level, reviewer: question_type === undefined ? null : { question_type } });
  assert.equal(label(undefined, "낮음"), "위험도 낮음"); // question_type 없는 옛 답변
  assert.equal(label("행위", "보통"), "위험도 보통");
  assert.equal(label("기준·절차", "낮음"), "규정 안내");
  assert.equal(label("기록 조회", "낮음"), "감사 기록 조회");
  // 규정 검토는 기준·절차로 봤지만 감사 분석이 처분 가능성을 높게 본 경우 (운영 실제 사례)
  assert.equal(label("기준·절차", "높음"), "위험도 높음");
  assert.equal(label("알 수 없음", "낮음"), "위험도 낮음");
  assert.equal(answerLabel({ risk_level: null, reviewer: null }), null); // 범위 밖 안내
  assert.equal(questionTypeLabel({ question_type: "기준·절차" }, "보통"), null);
  assert.equal(questionTypeLabel({ question_type: "기록 조회" }, "낮음"), "감사 기록 조회");
});

import { nameWarnings } from "../src/lib/audit.ts";
import { consentText } from "../src/lib/checklists.ts";
import { addFiles, fileProblem, fileSize, parseWon, reportText } from "../src/lib/review-model.ts";

test("파일 이름 위생: 비속어·비밀번호·전화·학번·계좌는 잡고, 날짜·일반 이름은 지나간다", () => {
  const bad = ["현금영수증 (ㅆㅂ).pdf", "경품 pw 1234.xlsx", "연락처 010-1234-5678.txt", "12201234 결의서.pdf", "환불 110-123-456789.png"];
  for (const f of bad) assert.ok(nameWarnings([f]).length > 0, f);
  const good = ["2025-11-13 회의록.pdf", "20250713 정산서.xlsx", "5. 영수증철.pdf", "사업계획서(최종).pdf"];
  for (const f of good) assert.deepEqual(nameWarnings([f]), [], f);
  assert.deepEqual(nameWarnings(["명단 010-1234-5678.xlsx"]).map((w) => w.reason), ["전화번호가 있어요"]); // 계좌로 또 세지 않는다
});

test("동의 문구: 개인정보 보호법 제15조 제2항의 네 가지가 모두 들어간다", () => {
  const t = consentText({ org: "가나다학과 학생회", purpose: "MT 신청", items: "이름, 학과", keep: "행사 후 파기", refuse: "참가가 어렵습니다" });
  for (const part of ["목적: MT 신청", "항목: 이름, 학과", "보관 기간: 행사 후 파기", "거부할 수 있으며"]) assert.ok(t.includes(part), part);
});

test("문서 검토 화면 도우미: 파일 거르기·금액 입력·결과 글", () => {
  const file = (name, size = 10) => ({ name, size });
  assert.equal(fileProblem(file("사업안.hwp")), null);
  assert.equal(fileProblem(file("사업안.HWPX")), null);
  assert.equal(fileProblem(file("a.docx")), null);
  assert.match(fileProblem(file("a.xls")), /예전 형식/);
  assert.match(fileProblem(file("a.zip")), /PDF·한글·워드·엑셀/);
  assert.match(fileProblem(file("a.pdf", 20 * 1024 * 1024)), /15MB/);
  assert.equal(fileProblem(file("예산안.XLSX")), null);
  assert.equal(parseWon("1,200,000원"), 1200000);
  assert.equal(parseWon(""), null);
  assert.equal(parseWon("-50,000"), -50000);
  const text = reportText("일일호프", [{ code: "reserve", level: "위반 소지", title: "예비비 초과", detail: "", basis: "「재정·회계 세칙」 제16조", where: "" }]);
  assert.match(text, /1\. \[위반 소지\] 예비비 초과/);
  assert.match(text, /근거: 「재정·회계 세칙」 제16조/);
});

import { changeChecks, changeNumbers, incidentChecks, letterChecks, paymentChecks, rowsTotal } from "../src/lib/writer.ts";

test("문서 작성 검산: 예비비 잔액(실제 1원 오류 사례)·경위서 금액표·현금 한도·공문 연도", () => {
  // 드라이브의 예산 변경 사유서: 초과 113,735원 → 예비비 250,000 − 113,735 = 136,265 (문서에는 136,264로 적힘)
  const c = { item: "숙박", approved: 39_440, spent: 153_175, reserve: 250_000, budgetTotal: 0, reason: "" };
  assert.deepEqual(changeNumbers(c), { over: 113_735, reserveLeft: 136_265 });
  assert.ok(changeChecks({ ...c, reserve: 100_000 }).some((x) => !x.ok && /예비비를/.test(x.text)));
  // 환불 경위서 금액표: 37,850 + 47,200×4 + 18,960×4 = 302,490
  const rows = [{ name: "a", qty: 1, unit: 37_850 }, { name: "b", qty: 4, unit: 47_200 }, { name: "c", qty: 4, unit: 18_960 }];
  assert.equal(rowsTotal(rows), 302_490);
  assert.ok(incidentChecks({ date: "", what: "", causes: [], rows, stated: 302_000, followUp: "x" }).some((x) => !x.ok));
  assert.ok(paymentChecks({ event: "", reason: "심판 수당", method: "현금", people: 2, unit: 200_000, times: 1 }).some((x) => !x.ok && /제31조/.test(x.text)));
  const letter = { number: "가나다-2025-0003", date: "2026-03-09", to: "", cc: "", title: "자료 제출", body: "2025. 3. 9. 회의 결과", attachments: "", from: "" };
  const msgs = letterChecks(letter).filter((x) => !x.ok).map((x) => x.text).join(" ");
  assert.match(msgs, /문서번호 연도/);
  assert.match(msgs, /지난 연도/);
});

import { localToday } from "../src/lib/writer.ts";

test("오늘 날짜는 브라우저 시간대 기준이다 (UTC로 하루 밀리지 않게)", () => {
  assert.equal(localToday(new Date(2026, 10, 28, 1, 30)), "2026-11-28");
  assert.equal(localToday(new Date(2026, 0, 5)), "2026-01-05");
});

import { draftTotal, inputProblem, toEdit } from "../src/lib/plan-model.ts";

test("기획 도우미: 고친 안에는 계산 결과를 빼고 보내며, 입력 문제를 먼저 알려 준다", () => {
  const plan = {
    request: { title: "간식", purpose: "응원", start: "2026-04-20", end: null },
    intent: "의도",
    steps: [],
    expected: [],
    cautions: [],
    lines: [{ item: "기프티콘", unit_price: 7700, qty: 50, unit: "개", basis: "", amount: 385000, evidence_kind: "x", evidence: [], checklist: null }],
    reserve: 15000,
    expense_total: 400000,
    over_cap: 0,
    method: "ai",
  };
  const edit = toEdit(plan);
  assert.deepEqual(edit.lines, [{ item: "기프티콘", unit_price: 7700, qty: 50, unit: "개", basis: "" }]);
  assert.equal("expense_total" in edit || "over_cap" in edit, false);
  assert.equal(draftTotal(edit.lines, edit.reserve), 400000);
  const input = { title: "간식", purpose: "응원", start: "2026-04-20", end: "2026-04-19" };
  assert.match(inputProblem(input), /시작일보다 빨라요/);
  assert.equal(inputProblem({ ...input, end: null }), null);
  assert.match(inputProblem({ ...input, title: " " }), /사업명/);
});

import { parseBudgets, parseMonthDay, parseSpends, settle, settleIssues, settleTsv } from "../src/lib/settle.ts";

test("정산 도우미: 붙여 넣은 표를 읽어 사업별로 묶고, 영수증 번호를 단위-사업-순서로 매긴다", () => {
  assert.deepEqual(parseMonthDay("2025-05-28"), [5, 28]);
  assert.deepEqual(parseMonthDay("25.05.28"), [5, 28]);
  assert.deepEqual(parseMonthDay("5/3"), [5, 3]);
  assert.deepEqual(parseMonthDay("5월 3일"), [5, 3]);
  assert.equal(parseMonthDay("13/40"), null);

  const { spends, bad } = parseSpends(
    [
      "날짜\t사업명\t상세내용\t금액",
      "5/28\t간식드리미\t싸이버거 11개\t80,300원",
      "5/20\t간식드리미\t싸이버거 39개\t284,700",
      "5/30\t체육대회\t공 구매\t30,000",
      "5/30\t체육대회\t공 구매\t30,000",
      "날짜없음\t체육대회\t\t1000",
    ].join("\n"),
  );
  assert.equal(spends.length, 4);
  assert.deepEqual(bad, [6]);

  const parsed = parseBudgets("사업명\t금액\n간식드리미\t385,000\n체육대회,50,000\n멘토링 100,000원\n금액없음\t");
  const budgets = parsed.budgets;
  assert.deepEqual(budgets.map((b) => [b.project, b.amount]), [["간식드리미", 385000], ["체육대회", 50000], ["멘토링", 100000]]);
  assert.deepEqual(parsed.bad, [5]); // 빈 금액을 0원짜리 사업으로 만들지 않는다
  // 탭으로 열이 나뉘었는데 금액이 비면 사업명 끝 숫자를 금액으로 읽지 않는다
  assert.deepEqual(parseBudgets("사업명\t금액\n축제 2026\t"), { budgets: [], bad: [2] });
  const summary = settle("컴공", spends, budgets);
  assert.deepEqual(summary.map((p) => p.project), ["간식드리미", "체육대회", "멘토링"]);
  assert.deepEqual(summary[0].rows.map((r) => [r.day, r.receipt]), [[20, "컴공-1-1"], [28, "컴공-1-2"]]);
  assert.equal(summary[0].diff, 20_000);
  assert.equal(summary[1].diff, -10_000);

  const issues = settleIssues(summary, spends).map((i) => i.text).join("\n");
  assert.match(issues, /'간식드리미'는 예산보다 20,000원 적게/);
  assert.match(issues, /'체육대회' 지출이 예산보다 10,000원 많아요/);
  assert.match(issues, /'멘토링' 지출 기록이 없어요/);
  assert.match(issues, /5\.30 30,000원 지출이 2번/);

  const tsv = settleTsv(summary).split("\n");
  assert.equal(tsv[0], "계정\t월\t일\t사업명\t상세내용\t금액\t영수증번호");
  assert.equal(tsv[1], "사업비\t5\t20\t간식드리미\t싸이버거 39개\t284700\t컴공-1-1");
});

import { josa } from "../src/lib/format.ts";

test("조사: 받침 있으면 '은', 없으면 '는' (따옴표 건너뜀)", () => {
  assert.equal(josa("'간식드리미'", "은", "는"), "'간식드리미'는");
  assert.equal(josa("'멘토링'", "은", "는"), "'멘토링'은");
  assert.equal(josa("MT", "은", "는"), "MT는");
});

import { minutesChecks, todoTopic } from "../src/lib/minutes-model.ts";
import { topicFor } from "../src/lib/review-model.ts";

test("회의록 정리: 담당·기한 빈칸을 알리고, 개인정보·주류 할 일은 점검표로 잇는다 ('기술'은 주류가 아님)", () => {
  const base = { title: "회의", held_on: "2026-02-11", place: "", attendees: null, agenda: [], decisions: [], next_agenda: [] };
  const todos = [
    { task: "신청 폼 개인정보 동의 문구 수정", owner: "", due: null },
    { task: "견적 받기", owner: "재무팀장", due: "2026-02-13" },
  ];
  const checks = minutesChecks({ ...base, todos }).map((c) => c.text);
  assert.deepEqual(checks, ["담당이 정해지지 않은 할 일이 1건 있어요.", "기한이 없는 할 일이 1건 있어요."]);
  assert.deepEqual(minutesChecks({ ...base, todos: [todos[1]] }), []); // 문제가 없으면 아무 줄도 띄우지 않는다
  assert.equal(todoTopic(todos[0]), "privacy");
  assert.equal(topicFor("뒤풀이 맥주 예산"), "liquor");
  assert.equal(topicFor("기술 세미나 준비"), null);
  assert.equal(topicFor("축제 먹거리 부스 조리 인원"), "liquor");
  assert.equal(topicFor("영화 상영회 대관"), "copyright");
  assert.equal(topicFor("과잠 공동구매"), "groupbuy");
});

import { KEEP_DAYS, MAX_ITEMS, deleteWork, listWork, saveWork } from "../src/lib/workspace.ts";

test("내 작업함: 계정별로 따로 남고, 30일이 지나면 안 보이며, 50건까지만 둔다", () => {
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const now = Date.parse("2026-03-01T00:00:00Z");
  const a = saveWork("a@inha.edu", { kind: "plan", title: "간식", text: "초안" }, now, store);
  saveWork("b@inha.edu", { kind: "minutes", title: "회의", text: "회의록" }, now, store);
  assert.equal(listWork("a@inha.edu", now, store).length, 1);
  assert.equal(listWork("a@inha.edu", now + (KEEP_DAYS + 1) * 86_400_000, store).length, 0);
  for (let i = 0; i < MAX_ITEMS + 5; i++) saveWork("a@inha.edu", { kind: "review", title: `t${i}`, text: "" }, now + i, store);
  const items = listWork("a@inha.edu", now + 100, store);
  assert.equal(items.length, MAX_ITEMS);
  assert.equal(items[0].title, `t${MAX_ITEMS + 4}`);
  assert.equal(deleteWork("b@inha.edu", "nope", now, store).length, 1);
  // 만료된 원문은 목록에서만 빠지는 게 아니라 저장소에서도 지워진다
  listWork("b@inha.edu", now + (KEEP_DAYS + 1) * 86_400_000, store);
  assert.equal(JSON.parse(mem.get("workspace:b@inha.edu")).length, 0);
  assert.equal(listWork("a@inha.edu", now, null).length, 0); // 저장소를 못 쓰면 빈 목록
  assert.ok(a?.id);
});

test("정산 도우미: 2학기처럼 해를 넘기면 1·2월 지출을 뒤로 보내 영수증 번호를 날짜순으로 매긴다", () => {
  const { spends } = parseSpends("1/10\t축제\t정산\t10,000\n9/20\t축제\t준비\t20,000\n12/1\t축제\t진행\t30,000");
  const [p] = settle("가", spends, []);
  assert.deepEqual(p.rows.map((r) => [r.month, r.receipt]), [[9, "가-1-1"], [12, "가-1-2"], [1, "가-1-3"]]);
  const withYears = parseSpends("2026-01-10\t축제\t정산\t10,000\n2025-09-20\t축제\t준비\t20,000").spends;
  const rows = settle("", withYears, [])[0].rows;
  assert.deepEqual(rows.map((r) => [r.month, r.receipt]), [[9, "1-1"], [1, "1-2"]]);
  // 다른 사업의 연도 없는 지출이 이 사업의 번호를 바꾸지 않는다
  const mixed = [...withYears, ...parseSpends("5/1\t다른사업\t구매\t3,000").spends];
  assert.deepEqual(settle("", mixed, [])[0].rows.map((r) => r.receipt), ["1-1", "1-2"]);
  assert.equal(settle("", mixed, [])[0].rows[0].month, 9);
});

test("공지: 닫은 공지는 숨기고, 고쳐 다시 올린 공지(새 id)는 다시 보이며, 저장소가 막혀도 공지는 보인다", async () => {
  const { visibleNotice, dismissNotice } = await import("../src/lib/notice.ts");
  const map = new Map();
  const store = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  const first = { id: "2026-11-28T01:00:00", text: "방침 변경", href: "/privacy", until: null };
  assert.equal(visibleNotice(first, store), first);
  dismissNotice(first, store);
  assert.equal(visibleNotice(first, store), null);
  const edited = { ...first, id: "2026-11-28T02:00:00" };
  assert.equal(visibleNotice(edited, store), edited);
  assert.equal(visibleNotice(null, store), null);
  const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(visibleNotice(first, blocked), first);
  dismissNotice(first, blocked); // 던지지 않는다
});

test("제출 zip 읽기: 목록만 먼저 읽고 필요한 파일만 푼다 — UTF-8·cp949 이름, 맥 자모 이름, 빈 폴더", async () => {
  const { zipSync, strToU8 } = await import("fflate");
  const { decodeName, listZip, readZipEntry } = await import("../src/lib/zip.ts");
  const nfd = "3) 영수증철".normalize("NFD");
  const bytes = zipSync({
    "감사/1) 사업계획서 및 평가서/양식.hwp": strToU8("한글 문서".repeat(50)),
    "감사/2) 회의록 (자료 없음)/": new Uint8Array(0),
    [`감사/${nfd}/1 여론조사/1-1.jpg`]: [new Uint8Array([1, 2, 3]), { level: 0 }],
    "__MACOSX/._x": new Uint8Array(1),
  });
  const blob = new Blob([bytes]);
  const entries = await listZip(blob);
  const paths = entries.map((e) => e.path);
  assert.ok(paths.includes("감사/2) 회의록 (자료 없음)"));
  assert.ok(entries.find((e) => e.path === "감사/2) 회의록 (자료 없음)").dir);
  assert.ok(paths.includes("감사/3) 영수증철/1 여론조사/1-1.jpg"), "NFD → NFC");
  const doc = entries.find((e) => e.path.endsWith("양식.hwp"));
  assert.equal(new TextDecoder().decode(await readZipEntry(blob, doc)), "한글 문서".repeat(50));
  const jpg = entries.find((e) => e.path.endsWith("1-1.jpg"));
  assert.deepEqual([...(await readZipEntry(blob, jpg))], [1, 2, 3]);
  // 윈도우 '압축 폴더'의 cp949 이름 (UTF-8 표시 없음)
  const cp949 = new Uint8Array([51, 41, 32, 191, 181, 188, 246, 193, 245, 195, 182, 47, 49, 45, 49, 46, 106, 112, 103]);
  assert.equal(decodeName(cp949, false), "3) 영수증철/1-1.jpg");
  await assert.rejects(listZip(new Blob([new Uint8Array(100)])), /zip 파일을 읽지 못했어요/);
});

import { KIT, byFolder, checkSlots, emptySlots, findUnits, folderOfCode, intoSlot, receiptId, slotFolder, submissionZip, tag, unitSlots } from "../src/lib/auditkit-model.ts";

const file = (path, size = 100) => ({ path, dir: false, size });
const dir = (path) => ({ path, dir: true, size: 0 });
const K = (no) => KIT[no - 1];
const slotsFrom = (parts) => KIT.map((kit) => ({ kit, ...(parts.get(kit.no) ?? { files: [], dirs: [], none: false }) }));

test("제출 자료 12칸: 정기감사 공고의 12종으로 고정이다", () => {
  assert.deepEqual(KIT.map((k) => `${k.no}) ${k.name}`), [
    "1) 사업계획서 및 평가서", "2) 회의록", "3) 영수증철", "4) 금전출납부 원본", "5) 통장원본", "6) 정산서",
    "7) 계약서", "8) 홍보물 및 간행물", "9) 발송공문철", "10) 수령공문철", "11) 명단", "12) 기타 필요하다고 판단되는 자료",
  ]);
});

test("칸에 넣기: 칸 폴더('3) 영수증철')·감싼 폴더는 벗기고 사업 폴더는 남긴다, '자료 없음' 폴더는 표시로", () => {
  const rec = intoSlot([file("3) 영수증철/1 여론조사/1-1.jpg"), file("3) 영수증철/떠돌이.jpg"), dir("3) 영수증철/2 MT")], K(3));
  assert.deepEqual(rec.files.map((f) => f.rel), ["1 여론조사/1-1.jpg", "떠돌이.jpg"]);
  assert.deepEqual([...rec.dirs].sort(), ["1 여론조사", "2 MT"]);
  assert.equal(rec.files[0].path, "3) 영수증철/1 여론조사/1-1.jpg"); // 읽을 때는 원래 경로
  assert.deepEqual(intoSlot([file("1 여론조사/1-1.jpg")], K(3)).files.map((f) => f.rel), ["1 여론조사/1-1.jpg"]); // 사업 폴더 하나는 그대로
  const wrapped = intoSlot([file("영수증 모음/2 MT/2-1.jpg"), file("영수증 모음/1 여론조사/1-1.jpg")], K(3));
  assert.deepEqual(wrapped.files.map((f) => f.rel).sort(), ["1 여론조사/1-1.jpg", "2 MT/2-1.jpg"]); // 바로 아래 파일 없는 감싼 폴더
  assert.deepEqual(intoSlot([file("정산서.xlsx")], K(6)).files.map((f) => f.rel), ["정산서.xlsx"]);
  assert.deepEqual(intoSlot([dir("2) 회의록 (자료 없음)")], K(2)), { files: [], dirs: [], none: true });
  assert.equal(intoSlot([file("7) 계약서 (자료 없음)/대관.pdf")], K(7)).none, false); // 파일이 있으면 '자료 없음'이 아니다
  assert.deepEqual(intoSlot([file("__MACOSX/._a.pdf"), file("a.pdf")], K(7)).files.map((f) => f.rel), ["a.pdf"]);
});

test("리뷰(12-03 L3): 영수증 칸의 사업 폴더는 이름에 '영수증'이 있거나 하위 폴더만 있거나 비어도 벗기지 않는다", () => {
  assert.deepEqual(intoSlot([file("1 영수증/1-1.jpg")], K(3)).files.map((f) => f.rel), ["1 영수증/1-1.jpg"]);
  assert.deepEqual(intoSlot([file("1 여론조사/사진/1-1.jpg")], K(3)).files.map((f) => f.rel), ["1 여론조사/사진/1-1.jpg"]);
  assert.deepEqual(intoSlot([dir("1 여론조사")], K(3)), { files: [], dirs: ["1 여론조사"], none: false });
  // 영수증 칸이 아니면 바로 아래 파일 없는 감싼 폴더만 벗기고, 파일이 든 폴더는 남긴다
  assert.deepEqual(intoSlot([file("모음/2026/회의록.hwp")], K(2)).files.map((f) => f.rel), ["2026/회의록.hwp"]);
});

const submission = (root = "제출") => [
  file(`${root}/1) 사업계획서 및 평가서/감사 자료 양식.hwp`),
  dir(`${root}/2) 회의록 (자료 없음)`),
  file(`${root}/3) 영수증철/1 여론조사/1-1.jpg`),
  file(`${root}/3) 영수증철/1 여론조사/01-2.PNG`),
  file(`${root}/3) 영수증철/1 여론조사/편의점 영수증.jpg`),
  file(`${root}/3) 영수증철/2 소융대 MT/2-1(2).jpg`),
  file(`${root}/3) 영수증철/2 소융대 MT/2-3.pdf`),
  dir(`${root}/3) 영수증철/3 빈 사업`),
  file(`${root}/3) 영수증철/떠돌이.jpg`),
  file(`${root}/4) 금전출납부 원본/자치비 카드.xls`),
  file(`${root}/4) 금전출납부 원본/자치비 카드.xlsx`),
  dir(`${root}/5) 통장 사본`), // 비었는데 '자료 없음' 없음 (옛 양식 이름 — 번호로 맞춘다)
  file(`${root}/6) 정산서/정산서.xlsx`),
  file(`${root}/7) 계약서 (자료 없음)/대관 계약서.pdf`),
  ...[8, 9, 10, 11].map((n) => dir(`${root}/${n}) ${KIT[n - 1].name} (자료 없음)`)),
  file(`${root}/메모.txt`),
];

test("정리한 zip 한 번에 넣기 → 12칸: 빈 칸·자료 없음·영수증 이름 규칙·서버로 읽을 파일", () => {
  const items = submission();
  const [unit] = findUnits(items, KIT);
  assert.equal(unit.root, "제출");
  assert.deepEqual(unit.extra, ["메모.txt"]);
  const slots = slotsFrom(unitSlots(items, unit));
  assert.deepEqual(emptySlots(slots).map((s) => s.kit.no), [5, 12]); // 빈 통장 폴더(표시 없음)·없는 기타
  assert.ok(slots[1].none && slots[7].none);
  assert.ok(!slots[6].none && slots[6].files.length === 1);
  const s = checkSlots(slots);
  const titles = s.findings.map((f) => `${f.level}|${f.title}`);
  const has = (re) => assert.ok(titles.some((t) => re.test(t)), `${re} 없음: ${titles.join(" / ")}`);
  has(/^보완 필요\|사업별 폴더 밖의 영수증 1개/);
  has(/^보완 필요\|영수증 파일 이름 1개가/);
  has(/^확인 필요\|사진이 아니라 금액을 읽지 않은 영수증 1개/);
  has(/^확인 필요\|예전 엑셀 형식\(\.xls\) 1개/);
  assert.ok(s.findings.every((f) => f.folder !== null), "칸별 지적은 모두 칸에 붙는다");
  assert.deepEqual(s.folders, [
    { number: 1, name: "여론조사", files: ["1-1", "1-2"], label: "1 여론조사" },
    { number: 2, name: "소융대 MT", files: ["2-1", "2-3"], label: "2 소융대 MT" },
    { number: 3, name: "빈 사업", files: [], label: "3 빈 사업" },
  ]);
  assert.deepEqual(unit.moved, []);
  assert.deepEqual(s.receipts.map((r) => r.id), ["1-1", "1-2", "2-1"]);
  assert.equal(s.formFile.path, "제출/1) 사업계획서 및 평가서/감사 자료 양식.hwp");
  assert.equal(s.settleFile.rel, "정산서.xlsx");
  assert.deepEqual(s.cardFiles.map((f) => f.rel), ["자치비 카드.xlsx"]);
  assert.equal(receiptId("3-12.jpeg"), "3-12");
  assert.equal(receiptId("영수증 3.jpg"), null);
});

test("보궐선거·파일럿 이름(12-03): 단위를 골라 넣고, '1. '·'3_'·번호 없는 '정산서'·'(자료 없음) 2) 회의록'도 칸에 맞춘다", () => {
  const items = [
    file("감사/직무대행 폴더/1. 사업계획서 및 평가서/감사 자료 양식.hwpx"),
    dir("감사/직무대행 폴더/(자료 없음) 2) 회의록"),
    file("감사/직무대행 폴더/3_영수증철/1_여론조사/1_1.jpg"),
    file("감사/직무대행 폴더/3_영수증철/(2) 소융대 MT/2–1.jpg"),
    file("감사/직무대행 폴더/3_영수증철/2026 결산/3-1.jpg"),
    ...[4, 5, 7, 8, 9, 10, 11, 12].map((n) => dir(`감사/직무대행 폴더/${n}) ${KIT[n - 1].name} (자료 없음)`)),
    file("감사/직무대행 폴더/정산서/정산서.xlsx"), // 번호 없이 이름만
    file("감사/현 학생회 폴더/1) 사업계획서 및 평가서/감사 자료 양식.hwp"),
    file("감사/현 학생회 폴더/6) 정산서/정산서.xlsx"),
  ];
  const units = findUnits(items, KIT);
  assert.deepEqual(units.map((u) => u.label), ["직무대행 폴더", "현 학생회 폴더"]);
  const slots = slotsFrom(unitSlots(items, units[0]));
  assert.deepEqual(emptySlots(slots), []);
  const s = checkSlots(slots);
  assert.equal(s.settleFile.rel, "정산서.xlsx");
  // 사업번호 없는 폴더는 서버에 이름을 보내지 않는다(label은 화면용) (리뷰 M4)
  assert.deepEqual(s.folders.map((x) => [x.number, x.name, x.files, x.label]), [
    [1, "여론조사", ["1-1"], "1_여론조사"],
    [2, "소융대 MT", ["2-1"], "(2) 소융대 MT"],
    [null, "", ["3-1"], "2026 결산"],
  ]);
  assert.ok(s.findings.some((f) => f.code === "receipt-file-dash" && /2개가/.test(f.title)));
  assert.deepEqual(emptySlots(slotsFrom(unitSlots(items, units[1]))).map((x) => x.kit.no), [2, 3, 4, 5, 7, 8, 9, 10, 11, 12]);
  assert.equal(receiptId("2_1.jpg"), "2-1");
  assert.equal(receiptId("2026.jpg"), null);
});

test("리뷰(12-03): 제출 폴더 이름에 칸 낱말('정산서 및 감사자료')이 있어도 그 폴더를 제출 단위로 본다", () => {
  const root = "26-1 컴공 정산서 및 감사자료";
  const items = submission(root);
  const units = findUnits(items, KIT);
  assert.deepEqual(units.map((u) => u.root), [root]);
  const s = checkSlots(slotsFrom(unitSlots(items, units[0])));
  assert.equal(s.settleFile.path, `${root}/6) 정산서/정산서.xlsx`);
});

test("리뷰(12-03 M3): 번호와 이름이 다른 칸 폴더('5) 정산서')는 이름에 맞는 칸으로 넣고 알린다", () => {
  const items = submission().filter((i) => !i.path.includes("5) 통장") && !i.path.includes("6) 정산서"));
  items.push(file("제출/5) 정산서/정산서.xlsx"));
  const [unit] = findUnits(items, KIT);
  assert.deepEqual(unit.moved, ["5) 정산서"]);
  const slots = slotsFrom(unitSlots(items, unit));
  assert.deepEqual(emptySlots(slots).map((s) => s.kit.no), [5, 12]);
  assert.equal(checkSlots(slots).settleFile.rel, "정산서.xlsx"); // 정산서 칸으로 가서 서버가 읽는다
});

test("제출용 zip: 칸 이름 그대로, 빈 칸은 '(자료 없음)', 빈 사업 폴더도 남기고 한글 이름에 UTF-8 표시를 단다", async () => {
  const { listZip, readZipEntry } = await import("../src/lib/zip.ts");
  const items = submission();
  const slots = slotsFrom(unitSlots(items, findUnits(items, KIT)[0]));
  assert.equal(slotFolder(slots[1]), "2) 회의록 (자료 없음)");
  assert.equal(slotFolder(slots[2]), "3) 영수증철");
  const blob = await submissionZip(slots, async (f) => new TextEncoder().encode(f.rel));
  assert.ok(blob instanceof Blob);
  const data = new Uint8Array(await blob.arrayBuffer());
  const entries = await listZip(blob);
  const paths = entries.map((e) => (e.dir ? `${e.path}/` : e.path));
  for (const p of ["1) 사업계획서 및 평가서/감사 자료 양식.hwp", "2) 회의록 (자료 없음)/", "3) 영수증철/1 여론조사/1-1.jpg", "3) 영수증철/3 빈 사업/", "5) 통장원본 (자료 없음)/", "12) 기타 필요하다고 판단되는 자료 (자료 없음)/"])
    assert.ok(paths.includes(p), `${p} 없음: ${paths.join(" / ")}`);
  const one = entries.find((e) => e.path === "3) 영수증철/1 여론조사/1-1.jpg");
  assert.equal(new TextDecoder().decode(await readZipEntry(new Blob([data]), one)), "1 여론조사/1-1.jpg");
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < data.length - 4; i++) if (dv.getUint32(i, true) === 0x02014b50) assert.ok(dv.getUint16(i + 8, true) & 0x800, "윈도우가 한글 이름을 깨지 않게");
});

test("서버 점검 결과를 칸에 나눈다 — 양식은 1), 영수증철 표·대조는 3), 카드는 4), 정산서는 6)", () => {
  assert.equal(folderOfCode("form-rating", KIT), 1);
  assert.equal(folderOfCode("receipt-seq", KIT), 3);
  assert.equal(folderOfCode("settle-cross-receipt", KIT), 3);
  assert.equal(folderOfCode("card-unmatched-settle", KIT), 4);
  assert.equal(folderOfCode("recalc", KIT), 6);
  assert.equal(folderOfCode("other", KIT), null);
  const x = (code, level) => ({ code, level, title: code, detail: "", basis: "", where: "" });
  const grouped = byFolder(tag([x("settle-diff", "확인 필요"), x("settle-total", "보완 필요"), x("form-rating", "보완 필요")], KIT));
  assert.deepEqual(grouped.get(6).map((f) => f.code), ["settle-total", "settle-diff"]); // 보완 필요 먼저
  assert.deepEqual(tag([x("a", "확인 필요")], 4)[0].folder, 4);
});

test("다가오는 일정: D-day·내일·오늘·지난 날, 날짜에 요일을 붙인다", async () => {
  const { dday, dateLabel } = await import("../src/lib/events.ts");
  assert.equal(dday("2026-12-05", "2026-11-28"), "D-7");
  assert.equal(dday("2026-11-29", "2026-11-28"), "내일");
  assert.equal(dday("2026-11-28", "2026-11-28"), "오늘");
  assert.equal(dday("2026-11-25", "2026-11-28"), "3일 전");
  assert.equal(dday("2027-01-01", "2026-12-31"), "내일"); // 해를 넘긴다
  assert.equal(dateLabel("2026-12-05"), "12월 5일 (토)");
});

test("Word 파일: 양식이 열리는 .docx가 되고, 첫 쪽에 인하대 마크·기관명, 공문은 수신자·시행 칸이 맞춰지고, 결재란은 없다", async () => {
  const { Packer } = await import("docx");
  const JSZip = (await import("jszip")).default;
  const { blocksToDocument } = await import("../src/lib/office/docx.ts");
  const f = await import("../src/lib/office/forms.ts");
  const { readFileSync } = await import("node:fs");
  const emblem = new Uint8Array(readFileSync(new URL("../public/emblem.png", import.meta.url)));
  const xml = async (blocks) => {
    const buf = await Packer.toBuffer(blocksToDocument(blocks, { emblem }));
    assert.equal(buf.subarray(0, 2).toString(), "PK");
    const zip = await JSZip.loadAsync(buf);
    assert.ok(Object.keys(zip.files).some((n) => n.startsWith("word/media/")), "마크 이미지");
    return zip.file("word/document.xml").async("string");
  };
  const letter = await xml(
    f.letterBlocks({ number: "컴공-2026-0017", date: "2026-11-28", to: "총대의원회 의장", cc: "", title: "자료 제출", body: "붙임과 같이 제출합니다.", attachments: "사업계획서 1부\n예산안 1부", from: "컴퓨터공학과 학생회장" }),
  );
  for (const want of ["인하대학교 컴퓨터공학과 학생회", "수신자", "총대의원회 의장", "(경유)", "1. 우리 학교의 무궁한 발전을 기원합니다.", "2. 붙임과 같이 제출합니다.", "붙임", "1. 사업계획서 1부", "2. 예산안 1부  끝.", "인하대학교 컴퓨터공학과 학생회장", "시행", "컴공-2026-0017 (2026. 11. 28.)", "접수", "협조자", "학생회장", "공개", "바탕", "맑은 고딕", 'w:jc w:val="distribute"', 'w:color="D9D9D9"']) {
    assert.ok(letter.includes(want), want);
  }
  assert.ok(!letter.includes("결재"));
  const pay = await xml(f.paymentBlocks({ event: "체육대회", reason: "심판 수당", method: "계좌이체", people: 5, unit: 20000, times: 3 }, "컴퓨터공학과 학생회"));
  assert.equal((pay.match(/60,000원/g) || []).length, 5 + 1); // 지급 사유의 1인 금액 + 5명 줄 (빈 줄 3개는 금액 없음)
  assert.ok(pay.includes("300,000원 (5명)") && pay.includes("컴퓨터공학과 학생회") && !pay.includes("결재"));
  const minutes = await xml(
    f.minutesBlocks({ title: "정기 회의", held_on: "2026-11-18", place: "학생회실", attendees: 6, agenda: [{ title: "간식드리미", discussion: "60명 선착순", result: "가결" }], decisions: ["진행"], todos: [{ task: "신청서", owner: "기획국장", due: "2026-11-20" }], next_agenda: [] }),
  );
  assert.ok(minutes.includes("기획국장") && minutes.includes("2026. 11. 20."));
  assert.equal(f.orgOf("컴퓨터공학과 학생회장"), "컴퓨터공학과 학생회");
  assert.equal(f.orgOf("총대의원회 의장"), "총대의원회");
  // '- 아 래 -' 문단은 번호 없이 앞 문단에 붙는다
  assert.deepEqual(f.letterParagraphs("첫 문단입니다.\n\n- 아 래 -\n가. 일시"), [
    "1. 우리 학교의 무궁한 발전을 기원합니다.",
    "2. 첫 문단입니다.\n\n- 아 래 -\n가. 일시",
  ]);
});

test("공문 기안문 꼴: 끝 표시·수신자 참조·결재권자 직위·단계 들여쓰기·연락처 칸", async () => {
  const f = await import("../src/lib/office/forms.ts");
  const { outlineLevel, isNoticeLine, blocksText } = await import("../src/lib/office/blocks.ts");
  const base = { number: "총학-2026-0049", date: "2026-05-08", to: "인하대학교 총장", cc: "", title: "공고 요청의 건", body: "공고문을 게시하여 주시기 바랍니다.", attachments: "", from: "총학생회장 권한대행" };
  // 붙임이 없으면 본문 끝에, 하나면 번호 없이 그 끝에 '  끝.'
  const [plain] = f.letterBlocks(base);
  assert.equal(plain.paragraphs.at(-1), "2. 공고문을 게시하여 주시기 바랍니다.  끝.");
  const [one] = f.letterBlocks({ ...base, attachments: "공고문 1부." });
  assert.deepEqual(one.attachments, ["공고문 1부.  끝."]);
  assert.ok(!one.paragraphs.at(-1).includes("끝."));
  // 수신이 여럿이면 머리는 '수신자 참조', 목록은 발신 명의 아래
  const [many] = f.letterBlocks({ ...base, to: "총장, 학생지원처장" });
  assert.equal(many.to, "수신자 참조");
  assert.deepEqual(many.recipients, ["총장", "학생지원처장"]);
  // 결재권자 직위는 발신 명의에서, 기안자는 '직위 이름'
  assert.equal(f.approverTitle("총학생회장 권한대행"), "총학생회장 권한대행");
  assert.equal(f.approverTitle("인하대학교 컴퓨터공학과 학생회장"), "학생회장");
  assert.equal(f.approverTitle("총대의원회 의장"), "의장");
  assert.deepEqual(f.splitTitle("수석집행국장 홍길동"), { title: "수석집행국장", name: "홍길동" });
  assert.deepEqual(plain.signers, [{ title: "담당자", name: "" }, { title: "총학생회장 권한대행", name: "" }]);
  assert.equal(plain.issue, "총학-2026-0049 (2026. 5. 8.)");
  assert.equal(plain.org, "인하대학교 총학생회");
  // 항목 단계: 1. → 가. → 1) → 가) → (1) → (가) — 날짜 줄·'네.'·'끝.'은 글머리가 아니다
  assert.deepEqual(["1. a", "가. a", "1) a", "가) a", "(1) a", "(가) a", "※ a", "그냥"].map(outlineLevel), [0, 1, 2, 3, 4, 5, -1, -1]);
  assert.deepEqual(["5. 8.(금) 14:00", "12. 17.(목) ~", "네. 알겠습니다", "끝. 다음", "1. 2026년 행사"].map(outlineLevel), [-1, -1, -1, -1, 0]);
  // 끝 표시는 한 번만: 본문을 '끝.'으로 맺고 붙임도 있으면 붙임 끝에만
  const [twice] = f.letterBlocks({ ...base, body: "공고문을 게시하여 주시기 바랍니다.  끝.", attachments: "공고문 1부." });
  assert.ok(!twice.paragraphs.at(-1).includes("끝.") && twice.attachments.at(-1).endsWith("끝."));
  // 괄호 안 쉼표는 한 수신자
  assert.deepEqual(f.recipientsOf("총장(학생지원처장, 학생지원팀장)"), []);
  assert.deepEqual(f.recipientsOf("총장(학생지원처장, 팀장), 기획처장"), ["총장(학생지원처장, 팀장)", "기획처장"]);
  // 쪽 채움: 깊은 단계 줄·긴 발신 명의·긴 주소는 빈 높이를 줄인다
  const fillOf = (o) => f.letterBlocks({ ...base, ...o })[0].fill;
  const deep = Array.from({ length: 6 }, () => "  (가) 아주 긴 항목 설명이 이어지는 줄로 한 줄에 다 들어가지 않을 만큼 길게 적은 문장입니다").join("\n");
  const shallow = Array.from({ length: 6 }, () => "가. 아주 긴 항목 설명이 이어지는 줄로 한 줄에 다 들어가지 않을 만큼 길게 적은 문장입니다").join("\n");
  assert.ok(fillOf({ body: deep }) <= fillOf({ body: shallow }));
  assert.ok(fillOf({ from: "소프트웨어융합대학 인공지능공학과 학생회 비상대책위원회 위원장 권한대행" }) < fillOf({}));
  assert.ok(fillOf({ address: "인천광역시 미추홀구 인하로 100 인하대학교 하이테크센터 지하 1층 학생자치공간 ○○호 옆 사무실", web: "https://example.com/very/long/path/for/council" }) < fillOf({}));
  // Word: 직위는 작게, 결재권자 이름은 굵게, 끝 칸에 탭(<w:tab/>)으로 칸을 맞춘다
  const { blocksToDocument } = await import("../src/lib/office/docx.ts");
  const { Packer } = await import("docx");
  const JSZip = (await import("jszip")).default;
  const xml = await (await JSZip.loadAsync(await Packer.toBuffer(blocksToDocument(f.letterBlocks({ ...base, approver: "가나다", drafter: "사무국장 라마바" }))))).file("word/document.xml").async("string");
  assert.match(xml, /<w:sz w:val="15"\/>[\s\S]{0,200}총학생회장 권한대행/);
  assert.match(xml, /<w:b\/>[\s\S]{0,200}가나다/);
  assert.ok(xml.includes("사무국장") && xml.includes("라마바") && xml.includes("<w:tab/>") && !/<w:t[^>]*>[^<]*\t/.test(xml));
  assert.ok(isNoticeLine("- 아   래 -") && isNoticeLine("-다음-") && !isNoticeLine("- 일시"));
  // 복사용 글에도 끝 칸이 기안문 순서로
  const text = blocksText(f.letterBlocks({ ...base, post: "22212", address: "인천광역시 미추홀구 인하로 100", email: "a@b.c", tel: "032-000-0000" }));
  for (const want of ["수신자 : 인하대학교 총장", "제  목 : 공고 요청의 건", "인하대학교 총학생회장 권한대행", "시행  총학-2026-0049 (2026. 5. 8.)", "우  22212  인천광역시 미추홀구 인하로 100", "전화 032-000-0000  / a@b.c  / 공개"])
    assert.ok(text.includes(want), want);
  // 연락처를 안 적으면 칸 이름만 남은 줄을 두지 않는다
  const bare = blocksText(f.letterBlocks(base));
  assert.ok(!/\n우\n/.test(bare) && bare.trimEnd().endsWith("\n공개"), bare);
});

test("공문 연락처는 계정별로 기억한다", async () => {
  const { loadLetterhead, rememberLetterhead } = await import("../src/lib/profile.ts");
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  rememberLetterhead("a@inha.edu", { post: " 22212 ", email: "x@y.z", bogus: "no" }, store);
  assert.deepEqual(loadLetterhead("a@inha.edu", store), { post: "22212", email: "x@y.z" });
  assert.deepEqual(loadLetterhead("b@inha.edu", store), {});
  // 고를 수 없는 공개 구분은 버린다
  mem.set("letterhead:c@inha.edu", JSON.stringify({ open: "아무거나", tel: "1" }));
  assert.deepEqual(loadLetterhead("c@inha.edu", store), { tel: "1" });
  // 계정 정리 때 연락처도 지운다
  const { forgetLocal } = await import("../src/lib/profile.ts");
  forgetLocal("a@inha.edu", store);
  assert.deepEqual(loadLetterhead("a@inha.edu", store), {});
});

test("문서 쪽 채우기: 공문의 시행 칸이 한 쪽 안에서 아래로 내려가고, 넘치면 빈 줄을 두지 않는다 · 복사용 글은 '이름 : 내용'", async () => {
  const { PAGE_BODY, fillGap, roughHeight, blocksText } = await import("../src/lib/office/blocks.ts");
  const f = await import("../src/lib/office/forms.ts");
  const base = { number: "", date: "", to: "의장", cc: "", title: "제출", attachments: "", from: "가나다학과 학생회장" };
  const short = f.letterBlocks({ ...base, body: "붙임과 같이 제출합니다." });
  assert.ok(short[0].fill > 3000, "짧은 공문은 발신 명의·끝 칸을 쪽 아래로");
  assert.ok(short[0].fill < PAGE_BODY - 6000, "머리·발신 명의·끝 칸 자리는 남긴다");
  assert.equal(roughHeight(short), PAGE_BODY - short[0].fill);
  const long = f.letterBlocks({ ...base, body: Array.from({ length: 40 }, (_, i) => `문단 ${i}`).join("\n\n") });
  assert.equal(long[0].fill, 0, "넘치면 채우지 않는다");
  // 본문이 한 줄씩 늘면 빈 높이는 늘지 않는다(단조)
  const fills = [1, 4, 8, 12].map((n) => f.letterBlocks({ ...base, body: Array.from({ length: n }, (_, i) => `문단 ${i}`).join("\n\n") })[0].fill);
  assert.ok(fills.every((x, i) => i === 0 || x <= fills[i - 1]), String(fills));
  assert.deepEqual(fillGap([{ t: "gap", lines: 100 }], []), { t: "gap", lines: 0 });
  const text = blocksText(short);
  assert.ok(text.includes("수신자 : 의장") && text.includes("(경유)\n") && !text.includes("(경유) :"), text);
});

test("엑셀 정산표: 사업별 정산서·예산 대비 두 시트, 금액은 숫자 칸(천 단위 서식), 사업 합계 줄", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const { settleWorkbook } = await import("../src/lib/office/xlsx.ts");
  const { parseSpends, settle, settleIssues } = await import("../src/lib/settle.ts");
  const { spends } = parseSpends("10/02\t물품대여\t우산 15개\t37,500\n10/05\t물품대여\t충전기\t30,000\n12/12\t송년회\t다과\t80,000");
  const summary = settle("컴공", spends, [{ project: "물품대여", amount: 121638 }]);
  const wb = await settleWorkbook("컴공", summary, settleIssues(summary, spends));
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await wb.xlsx.writeBuffer());
  const ws = back.getWorksheet("사업별 정산서");
  assert.deepEqual(ws.getRow(1).values.slice(1), ["계정", "월", "일", "사업명", "상세내용", "금액", "영수증번호"]);
  assert.equal(ws.getRow(2).getCell(6).value, 37500);
  assert.equal(ws.getRow(2).getCell(6).numFmt, "#,##0");
  assert.equal(ws.getRow(2).getCell(7).value, "컴공-1-1");
  assert.equal(ws.getRow(4).getCell(4).value, "물품대여 합계");
  assert.equal(ws.getRow(4).getCell(6).value, 67500);
  const vs = back.getWorksheet("예산 대비");
  assert.deepEqual(vs.getRow(2).values.slice(1, 5), ["물품대여", 121638, 67500, 54138]);
  assert.equal(vs.getRow(3).getCell(2).value, "예산 없음");
});

test("파일 이름: 쓸 수 없는 글자를 빼고 한국 날짜를 붙인다", async () => {
  const { fileName } = await import("../src/lib/office/download.ts");
  assert.equal(fileName('공문 "자료/제출"?', "docx", new Date("2026-11-28T00:30:00Z")), "공문 자료 제출_2026-11-28.docx");
  assert.equal(fileName("   ", "xlsx", new Date("2026-11-28T00:30:00Z")), "문서_2026-11-28.xlsx");
  // 문서가 가진 날짜(회의일·효력 발생일)가 있으면 오늘 대신 그 날짜를 붙인다
  assert.equal(fileName("회의록", "docx", new Date("2026-12-02T00:00:00Z"), "2026-11-30"), "회의록_2026-11-30.docx");
  assert.equal(fileName("회의록", "docx", new Date("2026-12-02T00:00:00Z"), "어제"), "회의록_2026-12-02.docx");
  assert.equal(fileName("경위서", "docx", new Date("2026-12-02T00:00:00Z"), "2026. 3. 7."), "경위서_2026-03-07.docx");
  assert.equal(fileName("경위서", "docx", new Date("2026-12-02T00:00:00Z"), "2026-13-45"), "경위서_2026-12-02.docx"); // 없는 날짜
});

test("파일 이름: '기구 주제 문서종류' 순서, 길어도 문서 종류는 남긴다", async () => {
  const { docName } = await import("../src/lib/office/download.ts");
  assert.equal(docName("지급 확인서", "체육대회  심판 수당", "컴퓨터공학과 학생회"), "컴퓨터공학과 학생회 체육대회 심판 수당 지급 확인서");
  assert.equal(docName("사령 공고", "", ""), "사령 공고");
  assert.equal(docName("", "2학기 자료 제출 요청", "[컴공-12]"), "[컴공-12] 2학기 자료 제출 요청");
  const long = docName("예산 변경 사유서", "가".repeat(80), "소프트웨어융합대학 학생회");
  assert.ok(long.endsWith("예산 변경 사유서") && long.startsWith("소프트웨어융합대학 학생회") && [...long].length <= 60, long);
  const tiny = docName("예산 변경 사유서", "나".repeat(80), "다".repeat(50));
  assert.ok(tiny.endsWith("예산 변경 사유서") && [...tiny].length <= 60, tiny);
});

test("파일럿 반영: 공문 기관명은 직책에서 바르게, 검증 오류는 한국어, 예산 변경 사유서에 -0원·음수 예비비가 없다", async () => {
  const { orgOf } = await import("../src/lib/office/forms.ts");
  const cases = {
    총학생회장: "총학생회",
    동아리연합회장: "동아리연합회",
    중앙선거관리위원장: "중앙선거관리위원회",
    "공과대학 비상대책위원장": "공과대학 비상대책위원회",
    "컴퓨터공학과 부학생회장": "컴퓨터공학과 학생회",
    "제45대 총학생회장 권한대행": "제45대 총학생회",
    "총대의원회 의장": "총대의원회",
  };
  for (const [from, org] of Object.entries(cases)) assert.equal(orgOf(from), org, from);

  const { validationText } = await import("../src/lib/validation.ts");
  assert.equal(validationText({ type: "string_too_long", loc: ["body", "title"], ctx: { max_length: 60 }, msg: "String should have at most 60 characters" }), "사업명은 60자까지 적을 수 있어요.");
  assert.equal(validationText({ type: "string_too_long", loc: ["body", "org"], ctx: { max_length: 40 } }), "기구는 40자까지 적을 수 있어요.");
  assert.equal(validationText({ type: "value_error", msg: "Value error, 끝나는 날이 시작일보다 빨라요" }), "끝나는 날이 시작일보다 빨라요");
  assert.ok(!/[A-Za-z]/.test(validationText({ type: "weird", msg: "Input should be a valid integer" })));

  const w = await import("../src/lib/writer.ts");
  const base = { item: "MT", approved: 1_000_000, spent: 1_000_000, reserve: 100_000, budgetTotal: 1_100_000, reason: "" };
  assert.ok(w.changeText(base).includes("남은 금액: 0원") && !w.changeText(base).includes("-0"));
  assert.ok(w.changeText({ ...base, spent: 1_270_000 }).includes("예비비 초과 170,000원"));
});

test("교차 리뷰 반영: 띄어 쓴 직책('○○위원회 위원장'·'○○ 학생회 부회장')도 기관명으로, 숫자가 아닌 금액은 —", async () => {
  const { orgOf } = await import("../src/lib/office/forms.ts");
  assert.equal(orgOf("졸업준비위원회 위원장"), "졸업준비위원회");
  assert.equal(orgOf("총학생회 비상대책위원회 위원장"), "총학생회 비상대책위원회");
  assert.equal(orgOf("간호학과 학생회 부회장"), "간호학과 학생회");
  assert.equal(orgOf("학생복지위원회 부위원장"), "학생복지위원회");
  const { won } = await import("../src/lib/format.ts");
  assert.equal(won(Number.NaN), "—");
  assert.equal(won(-0), "0원");
});

test("정산표: '60만원'·'1만 5천원'도 금액으로 읽고, 없는 날짜(11/31)는 읽지 못한 줄로 알린다", async () => {
  const { parseSpends } = await import("../src/lib/settle.ts");
  assert.deepEqual(parseSpends("11/20\t체육대회\t상금\t60만원").spends.map((s) => s.amount), [600_000]);
  assert.deepEqual(parseSpends("11/20\t체육대회\t상금\t1만 5천원").spends.map((s) => s.amount), [15_000]);
  assert.deepEqual(parseSpends("머리글\n11/31\t체육대회\t다과\t1,000").bad, [2]);
  assert.equal(parseSpends("2/29\t체육대회\t다과\t1,000").spends.length, 1);
  // '3만5'는 35,000인지 30,005인지 알 수 없다 — 지어 읽지 않고 못 읽은 줄로 알린다. 세 자리 이상·환불(-)은 읽는다
  assert.deepEqual(parseSpends("11/20\t체육대회\t상금\t3만5").bad, [1]);
  assert.deepEqual(parseSpends("11/20\t체육대회\t상금\t1만500원\n11/21\t체육대회\t환불\t-5만원").spends.map((s) => s.amount), [10_500, -50_000]);
  const { parseBudgets } = await import("../src/lib/settle.ts");
  assert.deepEqual(parseBudgets("간식 60만원").budgets, [{ project: "간식", amount: 600_000 }]);
  // 소수점은 만 앞에서만 — '1.500원'·'5.28'을 2원·5원으로 읽지 않는다
  assert.deepEqual(parseBudgets("사업 예산\n간식 1.500원\n행사 5.28\n축제 2.5만원"), { budgets: [{ project: "축제", amount: 25_000 }], bad: [2, 3] });
});

test("지급확인서: 추첨 경품만 5만 원 원천징수 안내, 대회 시상 경품은 상금 규칙(25만 원)을 따른다", async () => {
  const { paymentChecks } = await import("../src/lib/writer.ts");
  const base = { event: "체육대회", method: "상품권", people: 3, unit: 60_000, times: 1 };
  const says = (reason, unit = 60_000) => paymentChecks({ ...base, reason, unit }).filter((c) => !c.ok).map((c) => c.text).join(" ");
  assert.match(says("경품 추첨"), /추첨으로 주는 경품/);
  assert.match(says("경품"), /추첨으로 주는 경품/);
  assert.match(says("체육대회 경품"), /추첨으로 주는 경품/); // 대회에서 주는 경품도 대부분 추첨
  assert.doesNotMatch(says("대회 시상 경품"), /추첨/);
  assert.match(says("대회 시상 경품", 300_000), /대회 상금/);
  assert.doesNotMatch(says("대회 시상 경품", 300_000), /추첨/);
});

test("사령 공고: 동의가 필요한 직책을 임명하면 근거 조항으로 알리고, 사의수리·일반 직책엔 목록만 보인다", async () => {
  const { appointChecks } = await import("../src/lib/writer.ts");
  const texts = (rows) => appointChecks({ org: "", date: "2026-03-02", head: "", rows }).map((c) => c.text).join("\n");
  const one = (kind, role) => texts([{ kind, role, name: "김인하" }]);
  assert.doesNotMatch(one("임명", "총무국장"), /사전 동의가 필요한 직책/); // 목록 안내는 뺐다(2026-12-02)
  assert.match(one("임명", "학생복지위원장"), /학생복지위원장은 대의원총회의 동의를 얻어 임명할 수 있어요\(총학생회 조직 구성에 관한 세칙 제17조 제1항\)/);
  assert.match(one("임명", "2학년 과대"), /학년별 과대표는 단과대학 대의원회의 동의를 받아/);
  assert.match(one("임명", "수석집행국장"), /중앙학생회칙 제57조 제2항/);
  assert.doesNotMatch(one("사의수리", "수석집행국장"), /제57조/);
  assert.doesNotMatch(texts([]), /게시한 곳/);
  // 국장: 기구 이름으로 총학생회·단과대학을 가르고, 학과 학생회 국장엔 동의 안내를 띄우지 않는다
  const at = (org, role) => appointChecks({ org, date: "2026-03-02", head: "", rows: [{ kind: "임명", role, name: "김인하" }] }).map((c) => c.text).join("\n");
  assert.match(at("공과대학 학생회", "총무국장"), /단과대학 국장급 임원은 단과대학 대의원총회의 인준을 받아/);
  assert.match(at("총학생회", "총무국장"), /제57조 제2항/);
  assert.doesNotMatch(at("정보통신공학과 학생회", "총무국장"), /인준을 받아|제57조 제2항/);
  assert.match(appointChecks({ org: "", date: "", head: "", rows: [{ kind: "임명", role: "기획국장", name: "김" }] }, "문과대학 학생회").map((c) => c.text).join(), /단과대학 대의원총회/);
});

test("사업계획서 Word: 회의 이름은 총회 공고 꼴로, 파일 이름은 '연도 회의 기구 사업명 사업계획서'", async () => {
  const { meetingTitle, planFileName } = await import("../src/lib/office/forms.ts");
  assert.equal(meetingTitle("2학기 6차 정기총회", "2026-12-03"), "2026년도 2학기 6차 중앙 정기총회");
  assert.equal(meetingTitle("6차  정기 총회", "2026-12-03"), "2026년도 2학기 6차 중앙 정기총회");
  assert.equal(meetingTitle("상임위원회", "2027-01-10"), "2026년도 2학기 상임위원회"); // 1월은 전년도 2학기
  assert.equal(meetingTitle("2026년도 2학기 5차 중앙 정기총회", "2026-11-30"), "2026년도 2학기 5차 중앙 정기총회");
  assert.equal(meetingTitle("1차 정기 대의원총회", "2026-04-01"), "2026년도 1학기 1차 정기 대의원총회"); // 대의원총회엔 '중앙'을 넣지 않는다
  assert.equal(meetingTitle("", "2026-04-01"), "2026년도 1학기");
  assert.equal(
    planFileName({ org: "컴퓨터공학과 학생회", title: "체육대회", meeting: "2학기 6차 정기총회", start: "2026-12-03" }),
    "2026 2학기 6차 중앙 정기총회 컴퓨터공학과 학생회 체육대회 사업계획서",
  );
});

test("사업계획서 Word: 표지 → 목차 → (쪽 번호 1부터) 기구표 → Ⅱ → 세부 → Ⅲ → 세부 예산, 장마다 새 쪽", async () => {
  const { planDocBlocks } = await import("../src/lib/office/forms.ts");
  const server = [
    { t: "heading", text: "Ⅱ. 사업 계획서" },
    { t: "subheading", text: "1. 전체 사업 계획서" },
    { t: "subheading", text: "2. 세부 사업 계획서" },
    { t: "para", text: "체육대회" },
    { t: "heading", text: "Ⅲ. 예산운영 계획서" },
    { t: "subheading", text: "1. 전체 예산 계획서" },
    { t: "subheading", text: "2. 세부 예산 계획서 (예산 세부 내역 판단 자료)" },
  ];
  const req = { org: "컴퓨터공학과 학생회", title: "체육대회", meeting: "2학기 6차 정기총회", start: "2026-12-03", term: "제43대" };
  const out = planDocBlocks(req, server, "2026-11-28");
  const cover = out[0];
  assert.equal(cover.t, "cover");
  assert.deepEqual(cover.lines, ["2026년도 2학기 6차 중앙 정기총회", "「체육대회」 사업안 및 예산안"]);
  assert.equal(cover.signer, "제43대 컴퓨터공학과 학생회");
  assert.equal(cover.date, "2026. 11. 28."); // 공문서 날짜 꼴(마침표로 끝, 0 없음)
  const toc = out.find((b) => b.t === "toc");
  assert.deepEqual(toc.items.map((i) => `${i.text}:${i.page}`), [
    "Ⅰ. 기구표:1", "Ⅱ. 사업 계획서:2", "1. 전체 사업 계획서:2", "2. 세부 사업 계획서:3",
    "Ⅲ. 예산운영 계획서:4", "1. 전체 예산 계획서:4", "2. 세부 예산 계획서:5",
  ]);
  const seq = out.map((b) => (b.t === "heading" || b.t === "subheading" ? b.text.slice(0, 7) : b.t));
  const section = seq.indexOf("section");
  assert.ok(section > seq.indexOf("toc") && seq[section + 1] === "Ⅰ. 기구표");
  for (const head of ["Ⅱ. 사업 계", "2. 세부 사", "Ⅲ. 예산운영", "2. 세부 예"]) assert.equal(seq[seq.indexOf(head) - 1], "pagebreak", head);
  // 옛 서버 블록(나눌 곳이 없음)이어도 깨지지 않는다
  const old = planDocBlocks({ org: "", title: "간식" }, [{ t: "heading", text: "Ⅱ. 사업 계획서" }], "2026-04-02");
  assert.equal(old[0].signer, "○○ 학생회");
  assert.deepEqual(old.find((b) => b.t === "toc").items.map((i) => i.page), [1, 2]);
  const { blocksToDocument } = await import("../src/lib/office/docx.ts");
  assert.ok(blocksToDocument(out)); // 표지·목차·구역 나눔이 Word로 만들어진다
});

test("공문서 꼴: 날짜 '2026. 9. 2.', 표지 사업명은 중간에서 끊기지 않게, 이름 칸 너비는 문서 전체가 같고 세부 표는 쪽을 넘치게 늘리지 않는다", async () => {
  const { officialDate, ASM, PAGE_BODY } = await import("../src/lib/office/blocks.ts");
  const { coverTitle, planDocBlocks } = await import("../src/lib/office/forms.ts");
  assert.equal(officialDate("2026-09-02"), "2026. 9. 2.");
  assert.equal(officialDate("2026-12-17"), "2026. 12. 17.");
  assert.equal(officialDate(""), "20    .     .     .");
  assert.deepEqual(coverTitle("체육대회"), ["「체육대회」 사업안 및 예산안"]);
  assert.deepEqual(coverTitle("기말고사 간식드리미"), ["「기말고사 간식드리미」", "사업안 및 예산안"]);

  const c = (text, o = {}) => ({ text, bold: false, align: "left", span: 1, table: null, ...o });
  const L = (t) => c(t, { bold: true, align: "center" });
  const labels = (rows, widths = [16, 84]) => ({ t: "table", widths, header: [], rows });
  const budget = { t: "table", widths: [18, 46, 18, 18], header: ["구분", "세부내용(개수)", "비용", "예산 출처"], rows: [[c("간식"), c("과자"), c("10,000원"), c("학생회비")]] };
  const server = (steps) => [
    { t: "heading", text: "Ⅱ. 사업 계획서" },
    { t: "subheading", text: "1. 전체 사업 계획서" },
    labels([[L("책임자"), c("학생회장 [이름]")], [L("참여자"), c("학우")]]),
    { t: "subheading", text: "2. 세부 사업 계획서" },
    { t: "para", text: "간식", bold: true },
    labels([[L("시기"), c("2026. 12. 17.(목)")], [L("사업내용"), c(Array.from({ length: steps }, (_, i) => ` ${i + 1}) 준비 단계 ${i + 1}`).join("\n"))], [L("예산운영"), c("", { table: budget })]]),
    { t: "heading", text: "Ⅲ. 예산운영 계획서" },
    { t: "subheading", text: "2. 세부 예산 계획서" },
  ];
  const req = { org: "컴퓨터공학과 학생회", title: "간식", start: "2026-12-17" };
  const label = (out) => out.filter((b) => b.t === "table" && !b.header.length && b.widths.length === 2);
  const short = planDocBlocks(req, server(3), "2026-12-03");
  for (const t of label(short)) assert.deepEqual(t.widths, [ASM.labelPct, 100 - ASM.labelPct]);
  const fill = (out) => label(out).find((t) => t.rows.some((r) => r[0].text === "사업내용")).rows.find((r) => r[0].text === "사업내용")[1].lines ?? 0;
  const few = fill(short);
  // 짧으면 늘려 쪽을 채우되, 늘린 높이(줄 × 330)가 쪽 본문을 넘지 않는다
  assert.ok(few > 3 && few * 330 < PAGE_BODY, few);
  // 이미 쪽을 넘칠 만큼 길면 늘리지 않는다 (앞 쪽 아래가 비고 뒤 줄이 밀리던 문제)
  assert.equal(fill(planDocBlocks(req, server(60), "2026-12-03")), 0);
});

test("사령: 인사명령 꼴 — 학과·학년·성명·직책, 任命/免職/辭意受理 표시, 다섯 명씩 쪽을 나누고 날짜·명의는 쪽마다", async () => {
  const { appointBlocks, orderRole, gradeOf } = await import("../src/lib/office/forms.ts");
  const { appointText } = await import("../src/lib/writer.ts");
  const { blocksText } = await import("../src/lib/office/blocks.ts");
  assert.equal(orderRole("사무국 재무과장"), "사무국\n재무과장");
  assert.equal(orderRole("국장"), "국장");
  assert.equal(gradeOf("3"), "3학년");
  assert.equal(gradeOf("3 학년"), "3학년");
  assert.equal(gradeOf(""), "");
  const rows = [
    { kind: "사의수리", role: "사무국 재무과장", name: "가나다", dept: "경영학과", grade: "4" },
    { kind: "임명", role: "공보국장", name: "라마바", dept: "행정학과", grade: "3학년" },
    { kind: "면직", role: "정임원", name: "사아자" },
    ...Array.from({ length: 4 }, (_, i) => ({ kind: "임명", role: "정임원", name: `차카${i}` })),
  ];
  const [order] = appointBlocks({ org: "총학생회", date: "2025-09-02", head: "", rows });
  assert.equal(order.t, "order");
  assert.deepEqual(order.pages.map((p) => p.length), [5, 2]);
  assert.equal(order.date, "2025. 9. 2.");
  assert.equal(order.signer, "인하대학교 총학생회장");
  const [quit, hire, fire] = order.pages[0];
  assert.deepEqual([quit.dept, quit.grade, quit.role, quit.pre, quit.post], ["경영학과", "4학년", "사무국\n재무과장", "", "辭意受理\n사의수리"]);
  assert.deepEqual([hire.grade, hire.pre, hire.post], ["3학년", "任命", ""]);
  assert.equal(fire.post, "免職\n면직");
  assert.match(blocksText([order]), /경영학과 {2}4학년 {2}가나다 {2}사무국 재무과장 {2}사의수리/);
  assert.match(blocksText([order]), /행정학과 {2}3학년 {2}라마바 {2}공보국장 {2}임명/); // 글에서는 처분을 한글로
  assert.match(appointText({ org: "총학생회", date: "2025-09-02", head: "", rows }), /경영학과 {2}4학년 {2}가나다 {2}사무국 재무과장 {2}사의수리[\s\S]*2025\. 9\. 2\./);
  const { blocksToDocument } = await import("../src/lib/office/docx.ts");
  const { Packer } = await import("docx");
  const JSZip = (await import("jszip")).default;
  const xml = await (await JSZip.loadAsync(await Packer.toBuffer(blocksToDocument([order])))).file("word/document.xml").async("string");
  assert.match(xml, /w:val="double"/); // 겹줄 테두리
  assert.match(xml, /辭/);
  assert.doesNotMatch(xml, /PAGE/); // 쪽 번호 없음
});

test("봉사장학금 공개: 동의한 사람만 이름 한 글자 *, 입학연도만, 비동의는 수만, 지급일 15일 기한", async () => {
  const { maskName, entryYear, scholarChecks } = await import("../src/lib/writer.ts");
  const { scholarBlocks } = await import("../src/lib/office/forms.ts");
  const { blocksText } = await import("../src/lib/office/blocks.ts");
  assert.equal(maskName("가나다"), "가*다");
  assert.equal(maskName("가나"), "가*");
  assert.equal(maskName("남궁가나"), "남*가나");
  assert.equal(maskName("가*다"), "가*다");
  assert.equal(entryYear("2023"), "2023");
  assert.equal(entryYear("23학번"), "2023");
  assert.equal(entryYear("12231234"), ""); // 학번은 싣지 않는다
  const s = {
    org: "가나다학과 학생회", term: "2026학년도 2학기", paid: "2026-09-30", posted: "2026-10-10", unit: "원", head: "",
    rows: [
      { name: "가나다", dept: "가나다학과", year: "23", role: "학생회장", amount: 1500000, agree: true },
      { name: "라마바", dept: "가나다학과", year: "12241234", role: "사무국장", amount: 800000, agree: true },
      { name: "사아자", dept: "가나다학과", year: "2024", role: "기획국장", amount: 800000, agree: false },
    ],
  };
  const text = blocksText(scholarBlocks(s));
  assert.match(text, /가\*다 \| 가나다학과 \| 2023 \| 학생회장 \| 1,500,000원/);
  assert.doesNotMatch(text, /사아자|사\*자|12241234|라마바/);
  assert.match(text, /동의하지 않은 임원: 1명/);
  const checks = scholarChecks(s);
  assert.ok(checks.some((c) => c.ok && /2026-10-15까지/.test(c.text)));
  assert.ok(checks.some((c) => !c.ok && /입학연도는/.test(c.text)));
  assert.ok(scholarChecks({ ...s, posted: "2026-10-20" }).some((c) => !c.ok && /20일째/.test(c.text)));
  assert.ok(scholarChecks({ ...s, unit: "%" }).some((c) => !c.ok && /100%를 넘는/.test(c.text)));
});

test("Fable 리뷰(12-04): 띄어 쓴 이름·괄호 속 학번·학과 칸 숫자는 공고문에 안 나간다", async () => {
  const { maskName, entryYear, scholarChecks } = await import("../src/lib/writer.ts");
  const { scholarBlocks } = await import("../src/lib/office/forms.ts");
  const { blocksText } = await import("../src/lib/office/blocks.ts");
  assert.equal(maskName("가 나다"), "가*다");
  assert.equal(maskName("가나다(12231234)"), "가*다");
  assert.equal(maskName("가나다*"), "가*다");
  assert.equal(entryYear("99"), "");
  assert.equal(entryYear("1234"), "");
  const s = {
    org: "가나다학과 학생회", term: "2026학년도 2학기", paid: "2026-09-30", posted: "2026-09-20", unit: "원", head: "",
    rows: [{ name: "가나다", dept: "가나다학과 12231234", year: "2023", role: "회장 010-1234-5678", amount: 1000000, agree: true }],
  };
  const text = blocksText(scholarBlocks(s));
  assert.doesNotMatch(text, /12231234|010-1234/);
  assert.ok(scholarChecks(s).some((c) => !c.ok && /학번·전화/.test(c.text)));
  assert.ok(scholarChecks(s).some((c) => !c.ok && /지급일보다 앞서요/.test(c.text)));
});

test("결의서: 직책에 따라 인준·권한대행·직무대행 예산 제한을 알리고, 학번은 손으로 채울 칸", async () => {
  const { pledgeChecks } = await import("../src/lib/writer.ts");
  const { pledgeBlocks } = await import("../src/lib/office/forms.ts");
  const { blocksText } = await import("../src/lib/office/blocks.ts");
  const p = { org: "가나대학 학생회", role: "기획국장", name: "가나다", dept: "가나다학과", history: "2026-1 기획국원", body: "성실히 하겠습니다.", date: "2026-09-01" };
  assert.ok(pledgeChecks(p).some((c) => /단과대학 국장급 임원은 단과대학 대의원총회의 인준/.test(c.text)));
  assert.ok(pledgeChecks({ ...p, role: "학생회장 직무대행" }).some((c) => /준예산/.test(c.text)));
  assert.ok(pledgeChecks({ ...p, role: "학생회장 권한대행" }).some((c) => /재적 대의원 과반수의 찬성/.test(c.text)));
  assert.ok(pledgeChecks({ ...p, body: "" }).some((c) => !c.ok && /결의 내용/.test(c.text)));
  const text = blocksText(pledgeBlocks(p));
  assert.match(text, /가나대학 학생회 기획국장/);
  assert.match(text, /학 {4}번 \| $/m);
  assert.match(text, /2026\. 9\. 1\./);
  assert.match(text, /결의자 : 가나다/);
});

test("작성자 정보: 계정별로 기구·대수를 기억하고, 빈 값으로 지난 값을 지우지 않는다", async () => {
  const { loadProfile, rememberProfile } = await import("../src/lib/profile.ts");
  const map = new Map();
  const store = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  assert.equal(loadProfile("a@inha.edu", store), null);
  rememberProfile("a@inha.edu", { org: " 컴퓨터공학과 학생회 ", term: "제43대" }, store);
  rememberProfile("a@inha.edu", { org: "", term: "" }, store);
  assert.deepEqual(loadProfile("a@inha.edu", store), { org: "컴퓨터공학과 학생회", term: "제43대" });
  assert.equal(loadProfile("b@inha.edu", store), null); // 다른 계정엔 보이지 않는다
  const { setProfileOrg } = await import("../src/lib/profile.ts");
  setProfileOrg("a@inha.edu", "", store); // 직접 비우면 비워지고 대수는 남는다
  assert.deepEqual(loadProfile("a@inha.edu", store), { org: "", term: "제43대" });
  map.set("profile:c@inha.edu", "{broken");
  assert.equal(loadProfile("c@inha.edu", store), null);
});

test("사업계획서 교차 리뷰 반영: 2월의 '1학기'는 그해, 연도를 적은 회의 이름은 그대로, 긴 파일 이름도 '사업계획서'로 끝난다", async () => {
  const { meetingTitle, planFileName } = await import("../src/lib/office/forms.ts");
  assert.equal(meetingTitle("1학기 3차 정기총회", "2026-02-10"), "2026년도 1학기 3차 중앙 정기총회");
  assert.equal(meetingTitle("2학기 1차 정기총회", "2027-01-15"), "2026년도 2학기 1차 중앙 정기총회");
  assert.equal(meetingTitle("1학기 1차 정기총회", "2026-10-01"), "2027년도 1학기 1차 중앙 정기총회");
  assert.equal(meetingTitle("25년 2학기 총회", "2026-12-01"), "25년 2학기 총회");
  const long = planFileName({ org: "소프트웨어융합공학과 학생회", title: "가".repeat(40), meeting: "2학기 6차 정기총회", start: "2026-12-03" });
  assert.ok(long.endsWith("사업계획서") && [...long].length <= 56 + 10, long);
});

import { handOff, takeHandOff } from "../src/lib/ask-handoff.ts";

test("질문 넘기기: 화면 안에서 고른 그 질문만 한 번 보내고, 바깥 링크의 질문은 보내지 않는다", () => {
  assert.equal(takeHandOff("남이 만든 질문"), false);
  handOff("증빙서류는?");
  assert.equal(takeHandOff("다른 질문"), false);
  assert.equal(takeHandOff("증빙서류는?"), false); // 어긋나면 비운다
  handOff(" 증빙서류는? ");
  assert.equal(takeHandOff("증빙서류는?"), true);
  assert.equal(takeHandOff("증빙서류는?"), false);
});

test("정산 붙여넣기: 수식으로 읽히는 글은 막고 칸·줄을 나누는 글자는 빼며 금액은 그대로 둔다", () => {
  const { spends } = { spends: [{ date: "3/2", project: "=축제", detail: "@SUM(A1)\t9", amount: -500, account: "사업비" }] };
  const summary = [{ project: "=축제", order: 1, budget: null, spent: -500, diff: null, rows: spends.map((x) => ({ ...x, month: 3, day: 2, receipt: "1-1" })) }];
  const lines = settleTsv(summary).split("\n");
  assert.equal(lines[1], ["사업비", 3, 2, "'=축제", "'@SUM(A1) 9", -500, "1-1"].join("\t"));
  assert.equal(lines[2].split("\t")[3], "'=축제 합계");
});

test("문서 검토 파일 고르기: 못 읽는 파일은 이유를 알리고, 같은 파일은 한 번만, 다섯 개까지 담는다", () => {
  const f = (name, size = 1000, lastModified = 1) => ({ name, size, lastModified });
  let out = addFiles([], [f("예산안.pdf"), f("옛 양식.xls"), f("예산안.pdf"), f("결산서.xlsx")]);
  assert.deepEqual(out.files.map((x) => x.name), ["예산안.pdf", "결산서.xlsx"]);
  assert.match(out.problem, /^옛 양식\.xls: 예전 형식/);
  out = addFiles(out.files, [f("예산안.pdf", 1000, 2)]); // 같은 이름이라도 다른 파일이면 담는다
  assert.equal(out.files.length, 3);
  assert.equal(out.problem, null);
  out = addFiles(out.files, [f("a.pdf"), f("b.pdf"), f("c.pdf")]);
  assert.equal(out.files.length, 5);
  assert.match(out.problem, /5개까지/);
  assert.equal(addFiles([], [f("큰.pdf", 16 * 1024 * 1024)]).files.length, 0);
  assert.equal(fileSize(500), "1KB");
  assert.equal(fileSize(1536 * 1024), "1.5MB");
});

import { applyMoves, photosToRead, planMoves, safeFolderName, targetsOf } from "../src/lib/receipt-organize.ts";

const rf = (rel, path = rel) => ({ path, rel, size: 1 });
const BOOKS = [
  { number: 1, name: "여론조사", rows: [{ no: "1", amount: 10000 }, { no: "2", amount: 25000 }] },
  { number: 2, name: "기말고사 간식드리미", rows: [{ no: "1", amount: 300000 }, { no: "2", amount: 45000 }, { no: "3", amount: 45000 }] },
];
const PLAN = [{ no: 1, name: "여론조사" }, { no: 2, name: "기말고사 간식드리미" }];

test("영수증 정리: 제자리 파일은 그대로, 폴더 밖 번호 파일은 그 사업 폴더로", () => {
  const part = { files: [rf("1 여론조사/1-1.jpg"), rf("1-2.jpg")], dirs: ["1 여론조사"], none: false };
  const moves = planMoves(part, PLAN, BOOKS);
  assert.deepEqual(moves.map((m) => [m.from, m.to, m.why]), [["1-2.jpg", "1 여론조사/1-2.jpg", "named"]]);
});

test("영수증 정리: 사진 금액이 남은 줄 하나와만 같을 때만 짝 — 같은 금액 줄이 둘이면 정하지 않는다", () => {
  const part = {
    files: [rf("2 기말고사 간식드리미/영수증a.png", "a"), rf("2 기말고사 간식드리미/영수증b.png", "b"), rf("2 기말고사 간식드리미/영수증c.png", "c"), rf("2 기말고사 간식드리미/영수증d.png", "d")],
    dirs: ["2 기말고사 간식드리미"],
    none: false,
  };
  const moves = planMoves(part, PLAN, BOOKS, { a: 300000, b: 45000 });
  const by = Object.fromEntries(moves.map((m) => [m.path, m]));
  assert.equal(by.a.target, "2-1");
  assert.equal(by.a.why, "amount");
  assert.equal(by.b.why, "none", "45,000원 줄이 둘이라 금액만으로는 못 정한다");
  assert.equal(by.d.target, "", "파일 넷·남은 줄 둘이라 순서로도 정하지 않는다");
});

test("영수증 정리: 남은 파일 수와 줄 수가 같으면 이름 순서(숫자 자연 순)로 — why는 order", () => {
  const part = { files: [rf("간식드리미 (10).jpg", "x10"), rf("간식드리미 (2).jpg", "x2"), rf("간식드리미 (1).jpg", "x1")], dirs: [], none: false };
  const moves = planMoves(part, PLAN, BOOKS);
  assert.deepEqual(moves.map((m) => [m.path, m.target, m.why]), [["x1", "2-1", "order"], ["x2", "2-2", "order"], ["x10", "2-3", "order"]]);
  assert.equal(moves[0].to, "2 기말고사 간식드리미/2-1.jpg", "폴더가 없으면 'N 사업명'으로 만든다");
});

test("영수증 정리: 사업을 모르는 파일은 금액이 전체에서 한 줄과만 같을 때 짝, 아니면 직접 고르게", () => {
  const part = { files: [rf("스캔1.jpg", "s1"), rf("스캔2.jpg", "s2")], dirs: [], none: false };
  const moves = planMoves(part, PLAN, BOOKS, { s1: 25000, s2: 45000 });
  assert.deepEqual(moves.map((m) => [m.path, m.target]), [["s1", "1-2"], ["s2", ""]]);
});

test("영수증 정리: 같은 자리 둘째 장은 (2), 반영하면 비게 된 옛 폴더는 빠지고 파일 열쇠는 그대로", () => {
  const part = { files: [rf("1 여론조사/1-1.jpg", "k1"), rf("묶음/1-1.png", "k2")], dirs: ["1 여론조사", "묶음"], none: false };
  const moves = planMoves(part, PLAN, BOOKS);
  assert.equal(moves[0].to, "1 여론조사/1-1(2).png");
  const next = applyMoves(part, moves);
  assert.deepEqual(next.files.map((f) => [f.path, f.rel]), [["k1", "1 여론조사/1-1.jpg"], ["k2", "1 여론조사/1-1(2).png"]]);
  assert.deepEqual(next.dirs, ["1 여론조사"]);
});

test("영수증 정리: 분류번호 칸 '1-3'·빈 칸은 끝 숫자·줄 순서로", () => {
  assert.deepEqual(targetsOf([{ number: 3, name: "x", rows: [{ no: "3-1", amount: 1 }, { no: "", amount: 2 }] }]).map((t) => t.id), ["3-1", "3-2"]);
});

test("영수증 정리: 사업 이름을 모르면(양식을 읽기 전·번호 폴더 없음) 폴더를 지어내지 않는다", () => {
  const part = { files: [rf("3-1.jpg")], dirs: [], none: false };
  assert.equal(planMoves(part, [], [])[0].to, "");
  const withDir = { files: [rf("3-1.jpg"), rf("3 축제/3-2.jpg")], dirs: ["3 축제"], none: false };
  assert.equal(planMoves(withDir, [], [])[0].to, "3 축제/3-1.jpg", "이미 있는 번호 폴더로는 옮긴다");
});

test("사업 점검표: 주제·항목 id가 맞고 감사 사례에 단위·학기가 없다", async () => {
  const { PROJECTS } = await import("../src/lib/projects.ts");
  const { CHECKLISTS } = await import("../src/lib/checklists.ts");
  const topics = new Set(CHECKLISTS.map((c) => c.id));
  const ids = new Set();
  const byId = new Map();
  for (const p of PROJECTS) {
    assert.ok(!ids.has(p.id), p.id);
    ids.add(p.id);
    assert.ok(p.title && p.hint && p.when, p.id);
    assert.ok(p.samples.length >= 1 && p.cases.length >= 1, p.id);
    for (const t of p.topics) assert.ok(topics.has(t), `${p.id}:${t}`);
    const seen = new Set();
    for (const it of p.items) {
      assert.ok(!seen.has(it.id), `${p.id}:${it.id}`);
      seen.add(it.id);
      // 같은 id는 같은 항목이어야 한 번 확인한 것이 다른 사업에서도 맞다
      if (byId.has(it.id)) assert.equal(byId.get(it.id), it, it.id);
      byId.set(it.id, it);
    }
    for (const c of p.cases) assert.doesNotMatch(c, /\d{2}-\d학기|\d{4}학년도|[가-힣](대학|학과|학부|위원회) /, c);
  }
});

test("영수증 정리: 같은 금액 사진이 둘이면 그 금액 줄이 하나여도 짝을 정하지 않는다", () => {
  const part = { files: [rf("1 여론조사/사진a.jpg", "a"), rf("1 여론조사/사진b.jpg", "b"), rf("1 여론조사/사진c.jpg", "c")], dirs: ["1 여론조사"], none: false };
  const moves = planMoves(part, PLAN, BOOKS, { a: 10000, b: 10000 });
  assert.ok(moves.every((m) => m.why !== "amount"), JSON.stringify(moves.map((m) => [m.path, m.why])));
});

test("영수증 정리: 사업명의 '/'·금지 글자는 폴더 이름에서 빼고, 비면 폴더를 만들지 않는다", () => {
  const books = [{ number: 3, name: "MT/엠티: \"봄\"", rows: [{ no: "1", amount: null }] }, { number: 4, name: "..", rows: [{ no: "1", amount: null }] }];
  const part = { files: [rf("3-1.jpg", "a"), rf("4-1.jpg", "b")], dirs: [], none: false };
  const by = Object.fromEntries(planMoves(part, [], books).map((m) => [m.path, m.to]));
  assert.equal(by.a, "3 MT 엠티 봄/3-1.jpg");
  assert.equal(by.b, "");
  assert.equal(safeFolderName("행사.  "), "행사");
});

test("영수증 정리: 같은 자리 사본이 99장을 넘으면 옮기지 않아 경로가 겹치지 않는다", () => {
  const files = Array.from({ length: 105 }, (_, i) => rf(`묶음${i}/1-1.jpg`, `k${i}`));
  const moves = planMoves({ files, dirs: [], none: false }, PLAN, BOOKS);
  const tos = moves.map((m) => m.to).filter(Boolean);
  assert.equal(new Set(tos).size, tos.length);
  assert.equal(tos.length, 99);
});

test("영수증 정리: 날짜·번호 꼴 폴더는 사업 폴더가 아니고, 다른 사업 폴더 안 번호 파일은 기본 체크하지 않는 'folder'", () => {
  const books = [...BOOKS, { number: 12, name: "체육대회", rows: [{ no: "1", amount: null }] }];
  const date = planMoves({ files: [rf("12.25 송년회/사진.jpg", "a")], dirs: [], none: false }, PLAN, books);
  assert.notEqual(date[0].target, "12-1", "12.25는 날짜");
  const other = planMoves({ files: [rf("2 기말고사 간식드리미/1-1.jpg", "b")], dirs: ["2 기말고사 간식드리미"], none: false }, PLAN, BOOKS);
  assert.equal(other[0].why, "folder");
  assert.equal(photosToRead(other).length, 0);
});

test("영수증 정리: 영수증철 표에 없는 번호 꼴 이름('12-25.jpg' 촬영일)은 기본 체크하지 않는 'absent'", () => {
  const moves = planMoves({ files: [rf("12-25.jpg", "a"), rf("1-1.jpg", "b")], dirs: [], none: false }, PLAN, BOOKS);
  const by = Object.fromEntries(moves.map((m) => [m.from, m.why]));
  assert.equal(by["12-25.jpg"], "absent");
  assert.equal(by["1-1.jpg"], "named");
  assert.equal(photosToRead(moves).length, 0);
  // 양식을 읽기 전(표 없음)에는 이름의 번호를 그대로 믿는다
  const before = planMoves({ files: [rf("12-25.jpg", "a")], dirs: [], none: false }, PLAN, []);
  assert.notEqual(before[0]?.why, "absent");
});

test("영수증 정리: 빈 분류번호는 안 쓴 번호, 999 넘는 번호는 줄 순서 · 엑셀은 이름 순서 자리를 받지 않음 · 확장자 없는 파일은 그대로", () => {
  assert.deepEqual(targetsOf([{ number: 1, name: "x", rows: [{ no: "2", amount: 1 }, { no: "", amount: 2 }, { no: "", amount: 3 }] }]).map((x) => x.id), ["1-2", "1-3", "1-4"]);
  assert.deepEqual(targetsOf([{ number: 1, name: "x", rows: [{ no: "1234", amount: 1 }] }]).map((x) => x.id), ["1-1"]);
  const part = { files: [rf("1 여론조사/영수증철.xlsx", "x"), rf("1 여론조사/사진.jpg", "p")], dirs: ["1 여론조사"], none: false };
  const by = Object.fromEntries(planMoves(part, PLAN, BOOKS).map((m) => [m.path, m]));
  assert.equal(by.x.target, "");
  const noExt = planMoves({ files: [rf("1-2", "n")], dirs: [], none: false }, PLAN, BOOKS);
  assert.equal(noExt[0].to, "1 여론조사/1-2");
});

import { applyFixes, evaluate, fixedName, fixedWorkbook, same } from "../src/lib/settle-fix.ts";

test("정산서 고쳐 받기: 고친 칸을 따라 계산되는 함수 결과를 새로 맞추고, 계산 못 하는 함수는 결과를 비운다", async () => {
  const v = { A1: 10, B1: 4, C1: 2 };
  const num = (a) => v[a] ?? 0;
  assert.equal(evaluate("A1-B1", num), 6);
  assert.equal(evaluate("SUM(A1:C1)*2", num), 32);
  assert.equal(evaluate("$A$1-(B1+C1)/2", num), 7);
  assert.equal(evaluate("IF(A1>1,1,0)", num), null);
  assert.equal(evaluate("SUMIF(A1:A3,\"x\",B1:B3)", num), null);
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("예산안 수입지출");
  ws.addRow(["구분", "사업명", "항목", "예산안", "수입금", "지출금", "차액", "합계"]);
  ws.addRow(["지출", "A", "x", 100, null, 60, { formula: "D2-F2", result: 40 }]);
  ws.addRow([null, "B", "y", 200, null, 50, { formula: "D3-F3", result: 150 }]);
  ws.addRow(["계", null, null, null, null, null, null, { formula: "SUM(F2:F3)", result: 110 }]);
  ws.addRow([null, null, null, null, null, null, null, { formula: "SUMIF(B:B,\"A\",F:F)", result: 60 }]);
  const other = wb.addWorksheet("요약");
  other.addRow([{ formula: "'예산안 수입지출'!H4", result: 110 }, { formula: "1+1", result: 2 }]);
  const r = applyFixes(wb, [FIX({ code: "settle-business-sum", row: 2, col: 6, cell: "F2", old: 60, value: 70, formula: "" })]);
  assert.equal(r.done.length, 1);
  assert.equal(ws.getCell("G2").value.result, 30); // 100 - 70
  assert.equal(ws.getCell("G3").value.result, 150); // 그대로
  assert.equal(ws.getCell("H4").value.result, 120); // 70 + 50
  assert.equal(ws.getCell("H5").value.result, undefined); // 열 통째 SUMIF — 비움
  assert.equal(other.getCell("A1").value.result, undefined); // 고친 시트를 가리킴 — 비움
  assert.equal(other.getCell("B1").value.result, 2); // 상관없는 함수는 그대로
});

test("정산서 고쳐 받기: 글자·비운 결과에 기대는 함수는 계산하지 않고, 배열 함수 표시와 함께 쓰는 서식은 그대로 둔다 (리뷰 12-11)", async () => {
  const vals = { A1: 10, B1: null };
  const num = (a) => (a in vals ? vals[a] : 0);
  assert.equal(evaluate("A1+B1", num), null); // 글자 칸 — 엑셀과 다른 값을 적지 않는다
  assert.equal(evaluate("SUM(A1:B1)", num), null);
  assert.equal(evaluate("A1*2", num), 20);
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("예산안 수입지출");
  ws.addRow(["구분", "사업명", "항목", "예산안", "수입금", "지출금", "차액", "합계"]);
  ws.addRow(["지출", "A", "x", 100, null, 60, 1, { formula: "SUMIF(B:B,\"A\",F:F)", result: 60 }]);
  ws.addRow([null, null, null, null, null, null, null, { formula: "H2+F2", result: 120 }]); // 비운 결과에 기댐
  ws.addRow([null, null, null, null, null, "오십", null, { formula: "F2+F4", result: 60 }]); // 글자 칸에 기댐
  ws.getCell("H5").value = { formula: "SUM(D2:D3*F2:F3)", result: 6000, shareType: "array", ref: "H5" };
  const r = applyFixes(wb, [FIX({ code: "settle-business-sum", cell: "F2", col: 6, old: 60, value: 70, formula: "" })]);
  assert.equal(r.done.length, 1);
  assert.equal(ws.getCell("H2").value.result, undefined);
  assert.equal(ws.getCell("H3").value.result, undefined); // 0으로 보고 70을 적지 않는다
  assert.equal(ws.getCell("H4").value.result, undefined);
  assert.equal(ws.getCell("H5").value.shareType, "array"); // 결과만 바꾸고 배열 함수 표시는 남긴다
  // 날짜 칸 G6·G7이 서식을 함께 써도, G6만 글자로 바꾸면 G7은 날짜 서식 그대로
  const shared = { numFmt: "d-mmm" };
  ws.getCell("G6").value = new Date(Date.UTC(2026, 1, 1));
  ws.getCell("G7").value = new Date(Date.UTC(2026, 1, 2));
  ws.getCell("G6").style = shared;
  ws.getCell("G7").style = shared;
  applyFixes(wb, [FIX({ code: "settle-txn-receipt", cell: "G6", row: 6, old: "2026-02-01", value: "2-1", formula: "", text: true })]);
  assert.equal(ws.getCell("G6").numFmt, "@");
  assert.equal(ws.getCell("G7").numFmt, "d-mmm");
  // SUM 안의 글자 칸은 엑셀처럼 건너뛴다 (+·−에 쓰면 모름)
  assert.equal(evaluate("SUM(A1:A2)", (a) => (a === "A1" ? 5 : "text")), 5);
  assert.equal(evaluate("A1+A2", (a) => (a === "A1" ? 5 : "text")), null);
  // 20단계를 넘는 사슬 — 다 못 맞추면 사슬 끝까지 옛 결과를 비운다 (재검토 N1)
  const chain = wb.addWorksheet("사슬");
  chain.getCell("B41").value = 1;
  for (let r = 40; r >= 2; r--) chain.getCell(`B${r}`).value = { formula: `B${r + 1}+1`, result: 999 };
  applyFixes(wb, [FIX({ code: "settle-diff", sheet: "사슬", cell: "B41", row: 41, col: 2, old: 1, value: 2, formula: "" })]);
  const left = [];
  for (let r = 2; r <= 40; r++) if (chain.getCell(`B${r}`).value.result === 999) left.push(r);
  assert.deepEqual(left, []);
  // 빈 칸·공백은 0과 같지 않다 (다른 파일에 잘못 적용하지 않게)
  ws.getCell("A9").value = "  ";
  assert.equal(same(ws.getCell("A9"), 0), false);
  assert.equal(same(ws.getCell("A10"), 0), false);
});

const FIX = (over) => ({ code: "settle-diff", sheet: "예산안 수입지출", row: 2, col: 7, cell: "G2", old: 99, value: 40, formula: "D2-F2", text: false, title: "", detail: "", on: true, ...over });

test("정산서 고쳐 받기: 차액은 함수로, 날짜로 바뀐 영수증번호는 글자로 · 값이 다르거나 함수 칸에 값 고치기는 건너뛴다", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("예산안 수입지출");
  ws.addRow(["구분", "사업명", "항목", "예산안", "수입금", "지출금", "차액"]);
  ws.addRow(["지출", "간식드리미", "식비", 100, null, 60, 99]); // 차액이 함수 없이 99
  ws.addRow([null, "체육대회", "상품비", 200, null, 50, { formula: "D3-F3", result: 150 }]);
  const tx = wb.addWorksheet("사업별 회계");
  tx.addRow(["구분", "연", "월", "일", "사업명", "금액", "영수증번호"]);
  tx.addRow(["출금", 2026, 3, 5, "간식드리미", 60, new Date(Date.UTC(2026, 1, 1))]);
  const fixes = [
    FIX(),
    FIX({ code: "settle-txn-receipt", sheet: "사업별 회계", row: 2, col: 7, cell: "G2", old: "2026-02-01", value: "2-1", formula: "", text: true }),
    FIX({ code: "settle-total", row: 3, col: 4, cell: "D3", old: 999, value: 1, formula: "SUM(D2:D2)" }), // 값이 달라 건너뜀
    FIX({ code: "settle-business-sum", row: 3, col: 7, cell: "G3", old: 150, value: 10, formula: "" }), // 함수 칸에 값 → 건너뜀
    FIX({ sheet: "없는 시트" }),
  ];
  assert.equal(same(tx.getCell("G2"), "2026-02-01"), true);
  const r = applyFixes(wb, fixes);
  assert.deepEqual(r.done.map((f) => f.code), ["settle-diff", "settle-txn-receipt"]);
  assert.deepEqual(r.skipped.map((s) => s.fix.cell), ["D3", "G3", "G2"]);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await wb.xlsx.writeBuffer());
  assert.deepEqual(back.getWorksheet("예산안 수입지출").getCell("G2").value, { formula: "D2-F2", result: 40 });
  const rec = back.getWorksheet("사업별 회계").getCell("G2");
  assert.equal(rec.value, "2-1");
  assert.equal(rec.numFmt, "@");
  // 한 번 고친 파일을 다시 고치면 값이 달라 건너뛴다
  assert.equal(applyFixes(back, [fixes[0]]).done.length, 0);
  assert.equal(fixedName("감사/3) 정산서/2026 정산서.XLSX"), "2026 정산서 (고침).xlsx");
});

test("정산서 고쳐 받기: 공유 함수의 기준 칸을 고쳐도 따라 쓰던 칸의 함수가 남고, 고칠 칸이 없으면 파일을 만들지 않는다", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("예산안 수입지출");
  ws.addRow(["구분", "사업명", "항목", "예산안", "수입금", "지출금", "차액"]);
  ws.addRow(["지출", "A", "x", 100, null, 60, null]);
  ws.addRow([null, "B", "y", 200, null, 50, null]);
  ws.getCell("G2").value = { formula: "D2-F2", result: 99, shareType: "shared", ref: "G2:G3" };
  ws.getCell("G3").value = { sharedFormula: "G2", result: 150 };
  const out = await fixedWorkbook(await wb.xlsx.writeBuffer(), [FIX()]);
  assert.equal(out.done.length, 1);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await out.blob.arrayBuffer());
  const s = back.getWorksheet("예산안 수입지출");
  assert.equal(s.getCell("G2").formula, "D2-F2");
  assert.equal(s.getCell("G3").formula, "D3-F3");
  const JSZip = (await import("jszip")).default; // ExcelJS는 다시 읽을 때 calcPr를 안 읽어 XML로 본다
  const xml = await (await JSZip.loadAsync(await out.blob.arrayBuffer())).file("xl/workbook.xml").async("string");
  assert.match(xml, /<calcPr[^>]*fullCalcOnLoad="1"/);
  const none = await fixedWorkbook(await wb.xlsx.writeBuffer(), [FIX({ old: 12345 })]);
  assert.equal(none.blob, null);
  assert.equal(none.skipped.length, 1);
});
// ---------------------------------------------------------------- 감사 자료 양식 고쳐 받기 (12-11)
import { applyEdits, fixedFormName, formBlocks, tableOrder } from "../src/lib/form-fix.ts";

const C = (col, text, span = 1, rows = 1) => ({ col, span, rows, text });
const FORM_DRAFT = () => ({
  tables: [
    {
      kind: "overview", cols: 3, title: "", name: "", optional: "", section: "Ⅱ. 사업계획서 및 평가서", slots: {}, needs: [], rank: null,
      rows: [[C(0, "시기"), C(1, "사업명"), C(2, "평가")], [C(0, "3.4~3.8"), C(1, "새내기 행사"), C(2, "4점")], [C(0, "4월"), C(1, "체육 대회"), C(2, "★★★☆☆")]],
    },
    {
      kind: "detail", cols: 2, title: "", name: "체육대회", optional: "", section: "Ⅱ. 사업계획서 및 평가서", needs: ["사업내용"], rank: null,
      slots: { 시기: [1, 1], 기획의도: [2, 1], 사업내용: [3, 1], 사업평가: [4, 1], 개선방향: [5, 1] },
      // 이름 칸이 두 줄을 합친 표 — 아래 줄에는 그 칸이 없다
      rows: [[C(0, "체육대회", 2)], [C(0, "시기"), C(1, "4.10")], [C(0, "기획의도"), C(1, "친목")], [C(0, "사업내용"), C(1, "진행")], [C(0, "사업평가", 1, 2), C(1, "좋음")], [C(1, "")]],
    },
    {
      kind: "receipt", cols: 2, title: "1. 새내기행사", title_no: "1", title_name: "새내기행사", name: "", optional: "", section: "Ⅲ. 영수증철", slots: {}, needs: [], rank: null,
      rows: [[C(0, "분류번호"), C(1, "지출 금액")], [C(0, "1"), C(1, "10,000")], [C(0, "3"), C(1, "5,000")]],
    },
    {
      kind: "detail", cols: 2, title: "", name: "새내기 행사", optional: "form-detail-missing:3", section: "Ⅱ. 사업계획서 및 평가서", needs: ["기획의도", "사업내용", "사업평가", "개선방향"], rank: 0,
      slots: { 시기: [1, 1], 기획의도: [2, 1], 사업내용: [3, 1], 사업평가: [4, 1], 개선방향: [5, 1] },
      rows: [[C(0, "사업명"), C(1, "새내기 행사")], [C(0, "시기"), C(1, "")], [C(0, "기획의도"), C(1, "")], [C(0, "사업내용"), C(1, "")], [C(0, "사업평가"), C(1, "")], [C(0, "개선방향"), C(1, "")]],
    },
  ],
  edits: [
    { id: "m", code: "form-overview-month", title: "", detail: "", on: true, order: [], rank: null, changes: [{ table: 0, row: 1, col: 0, before: "3.4~3.8", after: "3월" }] },
    { id: "r", code: "form-rating", title: "", detail: "", on: true, order: [], rank: null, changes: [{ table: 0, row: 1, col: 2, before: "4점", after: "★★★★☆" }] },
    { id: "u", code: "form-detail-unknown", title: "", detail: "", on: false, order: [], rank: 1, changes: [{ table: 1, row: 0, col: 0, before: "체육대회", after: "체육 대회" }] },
    { id: "form-detail-missing:3", code: "form-detail-missing", title: "", detail: "", on: true, order: [], rank: null, changes: [] },
    { id: "o", code: "form-detail-order", title: "", detail: "", on: true, order: [3, 1], rank: null, changes: [] },
    { id: "s", code: "receipt-seq", title: "", detail: "", on: true, order: [], rank: null, changes: [{ table: 2, row: 2, col: 0, before: "3", after: "2" }] },
    { id: "t", code: "receipt-name", title: "", detail: "", on: true, order: [], rank: null, changes: [{ table: 2, row: -1, col: 1, before: "새내기행사", after: "새내기 행사" }] },
    { id: "n", code: "receipt-number", title: "", detail: "", on: false, order: [], rank: null, changes: [{ table: 2, row: -1, col: 0, before: "1", after: "2" }] },
  ],
});

test("양식 고쳐 받기: 고른 칸만 바꾸고, 읽었을 때와 다른 칸은 건너뛰며, 채운 글은 그 칸에 넣는다", () => {
  const d = FORM_DRAFT();
  const all = new Set(d.edits.map((e) => e.id));
  const t = applyEdits(d, all, { 1: { 사업내용: "  운동장에서 학과 대항 경기를 했다.  ", 개선방향: "   " } });
  assert.equal(t[0].rows[1][0].text, "3월");
  assert.equal(t[0].rows[1][2].text, "★★★★☆");
  assert.equal(t[1].rows[0][0].text, "체육 대회");
  assert.equal(t[2].rows[2][0].text, "2");
  assert.equal(t[2].title, "2. 새내기 행사"); // 사업번호와 사업명을 따로 고쳐 함께 반영
  assert.equal(t[1].rows[3][1].text, "운동장에서 학과 대항 경기를 했다."); // 앞뒤 공백 정리
  assert.equal(d.tables[0].rows[1][0].text, "3.4~3.8"); // 원본 초안은 그대로
  // 고르지 않은 고치기는 안 바뀌고, before가 다르면 건너뛴다
  const none = applyEdits(d, new Set(["m"]));
  assert.equal(none[0].rows[1][2].text, "4점");
  d.edits[0].changes[0].before = "다른 값";
  assert.equal(applyEdits(d, new Set(["m"]))[0].rows[1][0].text, "3.4~3.8");
});

test("양식 고쳐 받기 리뷰 반영: 영수증철 제목의 번호·이름은 고른 것만 바뀌고, 지운 칸은 비운다", () => {
  const d = FORM_DRAFT();
  assert.equal(applyEdits(d, new Set(["n"]))[2].title, "2. 새내기행사"); // 번호만 — 이름은 그대로
  assert.equal(applyEdits(d, new Set(["t"]))[2].title, "1. 새내기 행사");
  assert.equal(applyEdits(d, new Set())[2].title, "1. 새내기행사"); // 안 고르면 원래 제목 그대로
  const raw = FORM_DRAFT();
  Object.assign(raw.tables[2], { title: "■ 새내기행사", title_no: "", title_name: "" });
  assert.equal(applyEdits(raw, new Set())[2].title, "■ 새내기행사"); // 번호 없는 제목도 남긴다
  assert.equal(applyEdits(d, new Set(), { 1: { 사업내용: "" } })[1].rows[3][1].text, ""); // 지운 칸
});

test("양식 고쳐 받기: 빈 세부 표는 고를 때만, 순서 고치기는 고른 이름 고치기의 차례까지 반영한다", () => {
  const d = FORM_DRAFT();
  // 기본 선택: 빈 표(차례 0)가 앞, 이름을 안 고친 표(차례 모름)는 뒤
  assert.deepEqual(tableOrder(d, new Set(["form-detail-missing:3", "o"])), [0, 3, 1, 2]);
  // 순서 고치기를 안 고르면 원래 세부 표 뒤에 빈 표를 붙인다
  assert.deepEqual(tableOrder(d, new Set(["form-detail-missing:3"])), [0, 1, 3, 2]);
  // 빈 표를 안 고르면 빠진다
  assert.deepEqual(tableOrder(d, new Set(["o"])), [0, 1, 2]);
  // 이름을 고치면(차례 1) 그 차례로
  d.tables[3].rank = 2;
  assert.deepEqual(tableOrder(d, new Set(["form-detail-missing:3", "o", "u"])), [0, 1, 3, 2]);
});

test("양식 고쳐 받기: 장 제목·두 갈래 제목·영수증철 제목을 넣고, 세로 병합은 Word에서 합친 칸이 된다", async () => {
  const d = FORM_DRAFT();
  const blocks = formBlocks(d, new Set(d.edits.filter((e) => e.on).map((e) => e.id)), { 3: { 사업내용: "적은 글" } });
  const heads = blocks.filter((b) => b.t === "heading" || b.t === "subheading" || b.t === "para").map((b) => b.text);
  assert.deepEqual(heads, ["Ⅱ. 사업계획서 및 평가서", "1. 전체 사업계획서 및 평가서", "2. 세부 사업계획서 및 평가서", "Ⅲ. 영수증철", "1. 새내기 행사"]);
  const tables = blocks.filter((b) => b.t === "table");
  assert.equal(tables.length, 4);
  assert.deepEqual(tables[1].widths, [18, 82]);
  assert.ok(tables[1].rows[3][1].text === "적은 글"); // 빈 표(차례 0)가 첫 세부 표
  const merged = tables[2].rows[4][0];
  assert.equal(merged.rowSpan, 2);
  assert.deepEqual(tables[2].rows[5].map((c) => c.col), [1]); // 아래 줄은 합친 칸 없이 1열부터
  const { blocksToDocument } = await import("../src/lib/office/docx.ts");
  const { Packer } = await import("docx");
  const JSZip = (await import("jszip")).default;
  const xml = await (await JSZip.loadAsync(await Packer.toBuffer(blocksToDocument(blocks)))).file("word/document.xml").async("string");
  assert.match(xml, /<w:vMerge w:val="restart"\/>/);
  assert.match(xml, /<w:vMerge w:val="continue"\/>/);
  assert.match(xml, /★★★★☆/);
  assert.equal(fixedFormName("감사/1) 사업계획서/양식.hwp"), "양식 (고침).docx");
  assert.equal(fixedFormName("양식.HWPX"), "양식 (고침).docx");
});
