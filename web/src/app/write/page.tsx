"use client";

// 행정 서식 작성: 양식을 고르고 칸을 채우면 미리보기·검산·복사·인쇄. 이름·학번·서명 칸은 비워 두고 손으로 채운다.

import { Fragment, useEffect, useState } from "react";

import { Area, Form, INPUT, Num, Output, Text, UsageScope } from "@/components/form/Fields";
import { blocksText } from "@/lib/office/blocks";
import { docName, excelBlob, fileName, word } from "@/lib/office/download";
import {
  appointBlocks,
  changeBlocks,
  incidentBlocks,
  letterBlocks,
  meetingBlocks,
  paymentBlocks,
  pledgeBlocks,
  scholarBlocks,
} from "@/lib/office/forms";
import RequireLogin from "@/components/auth/RequireLogin";
import { useAuth } from "@/components/auth/AuthProvider";
import PageHeader from "@/components/shell/PageHeader";
import LedgerPanel from "@/components/write/LedgerPanel";
import MinutesForm from "@/components/write/MinutesForm";
import { loadLetterhead, loadProfile, rememberLetterhead, setProfileOrg } from "@/lib/profile";
import { parseWon } from "@/lib/review-model";
import { type ProjectSummary, parseBudgets, parseSpends, settle, settleIssues, settleTsv } from "@/lib/settle";
import { BTN_GHOST, BTN_SM, PAGE } from "@/lib/ui";
import { WRITE_FORMS, type WriteFormId } from "@/lib/write-forms";
import {
  type AppointInput,
  CAUSES,
  appointChecks,
  appointText,
  headOf,
  type ChangeInput,
  type Check,
  type IncidentInput,
  type ItemRow,
  type LetterInput,
  type Letterhead,
  OPEN_KINDS,
  type PaymentInput,
  changeChecks,
  changeText,
  incidentChecks,
  incidentText,
  letterChecks,
  localToday,
  MEETING_LEVELS,
  type MeetingInput,
  type MeetingItem,
  type MeetingLevel,
  meetingChecks,
  meetingHead,
  paymentChecks,
  paymentText,
  type PledgeInput,
  pledgeChecks,
  type ScholarInput,
  type ScholarRow,
  scholarChecks,
} from "@/lib/writer";

function PaymentSheet({ p }: { p: PaymentInput }) {
  const per = p.unit * p.times;
  const cell = "border border-slate-300 px-2 py-2 print:border-black";
  return (
    <div className="mt-4 rounded-2xl bg-white p-4 text-[14px] text-slate-800 ring-1 ring-slate-200 print:p-0 print:ring-0">
      <h3 className="text-center text-[20px] font-extrabold tracking-[0.3em]">지급 확인서</h3>
      <dl className="mt-4 grid grid-cols-[6rem_1fr] gap-y-1">
        <dt className="text-slate-500">행사명</dt>
        <dd>{p.event || "○○ 행사"}</dd>
        <dt className="text-slate-500">지급 사유</dt>
        <dd>
          {p.reason || "○○"} (1인 {per.toLocaleString("ko-KR")}원)
        </dd>
        <dt className="text-slate-500">지급 방법</dt>
        <dd>{p.method}</dd>
        <dt className="text-slate-500">합계</dt>
        <dd className="font-bold">
          {(per * p.people).toLocaleString("ko-KR")}원 ({p.people}명)
        </dd>
      </dl>
      <table className="mt-4 w-full border-collapse text-center text-[13px]">
        <thead>
          <tr>
            {["번호", "성명", "학과(소속)", "연락처", "금액", "서명"].map((h) => (
              <th key={h} className={`${cell} bg-slate-50 font-semibold`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: Math.max(p.people, 1) }, (_, i) => (
            <tr key={i}>
              <td className={cell}>{i + 1}</td>
              <td className={cell} />
              <td className={cell} />
              <td className={cell} />
              <td className={`${cell} text-right tabular-nums`}>{per.toLocaleString("ko-KR")}원</td>
              <td className={cell} />
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-4 text-center">위 금액을 정히 수령하였음을 확인합니다.</p>
      <p className="mt-2 text-center tracking-[0.4em]">20　.　.　.</p>
    </div>
  );
}

/** owner: 로그인한 계정(이 브라우저에 계정별로 기억하는 값의 열쇠) */
type OrgProps = { org: string; owner?: string | null };

function PaymentForm({ org }: OrgProps) {
  const [p, setP] = useState<PaymentInput>({ event: "", reason: "심판 수당", method: "계좌이체", people: 5, unit: 20_000, times: 1 });
  return (
    <>
      <Form title="지급 확인서">
        <Text label="행사명" value={p.event} placeholder="학과 체육대회" onChange={(event) => setP({ ...p, event })} />
        <Text label="지급 사유" value={p.reason} placeholder="심판 수당·상금·강사 사례금" onChange={(reason) => setP({ ...p, reason })} />
        <Num label="1회 단가" value={p.unit} onChange={(unit) => setP({ ...p, unit })} />
        <Num label="횟수(경기 수 등)" value={p.times} unit="회" onChange={(times) => setP({ ...p, times })} />
        <Num label="받는 사람 수" value={p.people} unit="명" onChange={(people) => setP({ ...p, people })} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">지급 방법</span>
          <select
            value={p.method}
            onChange={(e) => setP({ ...p, method: e.target.value as PaymentInput["method"] })}
            className={`mt-1 ${INPUT}`}
          >
            {["계좌이체", "상품권", "현금"].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
      </Form>
      <Output
        text={paymentText(p)}
        checks={paymentChecks(p)}
        preview={<PaymentSheet p={p} />}
        file={word(docName("지급 확인서", `${p.event} ${p.reason}`, org), () => paymentBlocks(p, org))}
      />
    </>
  );
}

function IncidentForm({ org }: OrgProps) {
  const [c, setC] = useState<IncidentInput>({
    date: "",
    what: "",
    causes: [],
    rows: [{ name: "", qty: 1, unit: 0 }],
    stated: null,
    followUp: "",
  });
  const setRow = (i: number, patch: Partial<ItemRow>) => setC({ ...c, rows: c.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <>
      <Form title="경위서">
        <Text label="발생일" value={c.date} placeholder="2026. 3. 7." onChange={(date) => setC({ ...c, date })} />
        <Num label="문서에 적을 금액(검산용)" value={c.stated ?? 0} onChange={(v) => setC({ ...c, stated: v || null })} />
        <Area
          label="무엇이 있었나요"
          value={c.what}
          placeholder="온라인 주문 물품 일부를 환불받았어요."
          onChange={(what) => setC({ ...c, what })}
        />
        <div className="sm:col-span-2">
          <span className="text-[12px] font-semibold text-slate-500">원인</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {CAUSES.map((cause) => {
              const on = c.causes.includes(cause);
              return (
                <button
                  key={cause}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setC({ ...c, causes: on ? c.causes.filter((x) => x !== cause) : [...c.causes, cause] })}
                  className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${on ? "bg-slate-950 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}
                >
                  {cause}
                </button>
              );
            })}
          </div>
        </div>
        <div className="sm:col-span-2">
          <span className="text-[12px] font-semibold text-slate-500">금액표</span>
          {c.rows.map((r, i) => (
            <div key={i} className="mt-2 grid grid-cols-[1fr_5rem_7rem] gap-2">
              <input
                aria-label="품목"
                value={r.name}
                placeholder="품목"
                onChange={(e) => setRow(i, { name: e.target.value })}
                className={INPUT}
              />
              <input
                aria-label="수량"
                inputMode="numeric"
                value={r.qty || ""}
                placeholder="수량"
                onChange={(e) => setRow(i, { qty: parseWon(e.target.value) ?? 0 })}
                className={`${INPUT} text-right`}
              />
              <input
                aria-label="단가"
                inputMode="numeric"
                value={r.unit ? r.unit.toLocaleString("ko-KR") : ""}
                placeholder="단가"
                onChange={(e) => setRow(i, { unit: parseWon(e.target.value) ?? 0 })}
                className={`${INPUT} text-right`}
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() => setC({ ...c, rows: [...c.rows, { name: "", qty: 1, unit: 0 }] })}
            className={`mt-2 ${BTN_SM} ${BTN_GHOST}`}
          >
            + 줄 추가
          </button>
        </div>
        <Area
          label="후속 조치"
          value={c.followUp}
          placeholder="주문 전 수량을 두 사람이 확인해요."
          onChange={(followUp) => setC({ ...c, followUp })}
        />
      </Form>
      <Output text={incidentText(c)} checks={incidentChecks(c)} file={word(docName("경위서", "", org), () => incidentBlocks(c, org), c.date)} />
    </>
  );
}

function ChangeForm({ org }: OrgProps) {
  const [c, setC] = useState<ChangeInput>({ item: "", approved: 0, spent: 0, reserve: 0, budgetTotal: 0, reason: "" });
  return (
    <>
      <Form title="예산 변경 사유서">
        <Text label="항목" value={c.item} placeholder="숙박비" wide onChange={(item) => setC({ ...c, item })} />
        <Num label="인준 금액" value={c.approved} onChange={(approved) => setC({ ...c, approved })} />
        <Num label="실제 집행 금액" value={c.spent} onChange={(spent) => setC({ ...c, spent })} />
        <Num label="예비비 편성액" value={c.reserve} onChange={(reserve) => setC({ ...c, reserve })} />
        <Num label="사업 예산 총액(10% 확인용)" value={c.budgetTotal} onChange={(budgetTotal) => setC({ ...c, budgetTotal })} />
        <Area
          label="변경 사유"
          value={c.reason}
          placeholder="참가 인원이 늘어 숙박비가 올랐어요."
          onChange={(reason) => setC({ ...c, reason })}
        />
      </Form>
      <Output
        text={changeText(c)}
        checks={changeChecks(c)}
        file={word(docName("예산 변경 사유서", c.item, org), () => changeBlocks(c, org))}
      />
    </>
  );
}

function LetterForm({ org, owner }: OrgProps) {
  const today = localToday();
  const [l, setL] = useState<LetterInput>({ number: "", date: today, to: "", cc: "", title: "", body: "", attachments: "", from: "" });
  // 끝 칸 연락처는 기구마다 같으니 계정별로 이 브라우저에 기억해 두고 다음에 채운다
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 하이드레이션 안전을 위한 마운트 후 복원
    if (owner) setL((prev) => ({ ...loadLetterhead(owner), ...prev }));
  }, [owner]);
  const head = (key: keyof Letterhead) => (v: string) => {
    const next = { ...l, [key]: v };
    setL(next);
    if (owner) rememberLetterhead(owner, next);
  };
  // 발신 명의를 비워 두면 '우리 기구'의 대표 직함으로 채운다
  const filled = { ...l, from: l.from.trim() || headOf(org) };
  return (
    <>
      <Form title="공문">
        <Text
          label="문서번호"
          value={l.number}
          placeholder={`가나다학과-${today.slice(0, 4)}-0001`}
          onChange={(number) => setL({ ...l, number })}
        />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">시행일자</span>
          <input type="date" value={l.date} onChange={(e) => setL({ ...l, date: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <Text label="수신 (여럿이면 쉼표로)" value={l.to} placeholder="인하대학교 총대의원회 의장" onChange={(to) => setL({ ...l, to })} />
        <Text label="참조" value={l.cc} placeholder="(선택)" onChange={(cc) => setL({ ...l, cc })} />
        <Text label="제목" value={l.title} placeholder="1학기 사업 자료 제출" wide onChange={(title) => setL({ ...l, title })} />
        <Area
          label="본문"
          value={l.body}
          placeholder="2026학년도 1학기 사업계획서와 예산안을 붙임과 같이 제출합니다."
          onChange={(body) => setL({ ...l, body })}
        />
        <Area
          label="붙임 (한 줄에 하나)"
          value={l.attachments}
          placeholder={"사업계획서 1부\n예산안 1부"}
          onChange={(attachments) => setL({ ...l, attachments })}
        />
        <Text label="발신 명의" value={l.from} placeholder={headOf(org) || "가나다학과 학생회장"} onChange={(from) => setL({ ...l, from })} />
        <Text label="결재권자 이름 (선택)" value={l.approver ?? ""} placeholder="홍길동" onChange={(approver) => setL({ ...l, approver })} />
        <Text label="기안자 (선택)" value={l.drafter ?? ""} placeholder="수석집행국장 홍길동" onChange={(drafter) => setL({ ...l, drafter })} />
        <Text label="검토자 (선택)" value={l.reviewer ?? ""} placeholder="사무국장 홍길동" onChange={(reviewer) => setL({ ...l, reviewer })} />
        <Text label="협조자 (선택)" value={l.coop ?? ""} placeholder="(선택)" onChange={(coop) => setL({ ...l, coop })} />
        <p className="pt-2 text-[12px] font-semibold text-slate-500 sm:col-span-2">아래쪽 연락처 — 이 계정에 기억해 두고 다음에 채워요</p>
        <Text label="우편번호" value={l.post ?? ""} placeholder="22212" onChange={head("post")} />
        <Text label="주소" value={l.address ?? ""} placeholder="인천광역시 미추홀구 인하로 100, ○○호" onChange={head("address")} />
        <Text label="홈페이지 (선택)" value={l.web ?? ""} placeholder="https://…" onChange={head("web")} />
        <Text label="전자우편" value={l.email ?? ""} placeholder="학생회 대표 전자우편" onChange={head("email")} />
        <Text label="전화" value={l.tel ?? ""} placeholder="032-860-0000" onChange={head("tel")} />
        <Text label="전송 (팩스, 선택)" value={l.fax ?? ""} placeholder="(선택)" onChange={head("fax")} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">공개 구분</span>
          <select value={l.open || "공개"} onChange={(e) => head("open")(e.target.value)} className={`mt-1 ${INPUT}`}>
            {OPEN_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
      </Form>
      <Output
        text={blocksText(letterBlocks(filled))}
        checks={letterChecks(l)}
        file={word(docName(l.title.trim() ? "" : "공문", l.title, l.number.trim() ? `[${l.number.replace(/[[\]]/g, "").trim()}]` : ""), () => letterBlocks(filled), l.date)}
      />
      <LedgerPanel date={l.date} title={l.title} recipient={l.to} onNumber={(number) => setL((prev) => ({ ...prev, number }))} />
    </>
  );
}

function AppointForm({ org }: OrgProps) {
  const [a, setA] = useState<AppointInput>({ org: "", date: "", head: "", rows: [{ kind: "임명", role: "", name: "" }] });
  const setRow = (i: number, patch: Partial<AppointInput["rows"][number]>) =>
    setA({ ...a, rows: a.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <>
      <Form title="사령 공고">
        <Text label="기구 이름" value={a.org} placeholder={org || "가나다학과 학생회"} onChange={(o) => setA({ ...a, org: o })} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">효력 발생일</span>
          <input type="date" value={a.date} onChange={(e) => setA({ ...a, date: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <div className="sm:col-span-2">
          <span className="text-[12px] font-semibold text-slate-500">임면 사항</span>
          {a.rows.map((r, i) => (
            <div key={i} className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-[6rem_1fr_4.5rem_1fr_1.2fr]">
              <select
                aria-label="임면 구분"
                value={r.kind}
                onChange={(e) => setRow(i, { kind: e.target.value as AppointInput["rows"][number]["kind"] })}
                className={INPUT}
              >
                <option>임명</option>
                <option>면직</option>
                <option>사의수리</option>
              </select>
              <input
                aria-label="학과"
                value={r.dept ?? ""}
                placeholder="학과"
                onChange={(e) => setRow(i, { dept: e.target.value })}
                className={INPUT}
              />
              <input
                aria-label="학년"
                value={r.grade ?? ""}
                placeholder="학년"
                inputMode="numeric"
                onChange={(e) => setRow(i, { grade: e.target.value })}
                className={INPUT}
              />
              <input
                aria-label="이름"
                value={r.name}
                placeholder="이름"
                onChange={(e) => setRow(i, { name: e.target.value })}
                className={INPUT}
              />
              <input
                aria-label="직책"
                value={r.role}
                placeholder="직책 (예: 사무국 재무과장)"
                onChange={(e) => setRow(i, { role: e.target.value })}
                className={`col-span-2 sm:col-span-1 ${INPUT}`}
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() => setA({ ...a, rows: [...a.rows, { kind: "임명", role: "", name: "" }] })}
            className={`mt-2 ${BTN_SM} ${BTN_GHOST}`}
          >
            + 사람 추가
          </button>
        </div>
        <Text label="공고하는 사람" value={a.head} placeholder={headOf(a.org || org) || "가나다학과 학생회장"} wide onChange={(head) => setA({ ...a, head })} />
      </Form>
      <Output text={appointText(a, org)} checks={appointChecks(a, org)} file={word(docName("사령 공고", "", a.org || org), () => appointBlocks(a, org), a.date)} />
    </>
  );
}

function PledgeForm({ org }: OrgProps) {
  const [p, setP] = useState<PledgeInput>({ org: "", role: "", name: "", dept: "", history: "", body: "", date: localToday() });
  return (
    <>
      <Form title="결의서">
        <Text label="기구 이름" value={p.org} placeholder={org || "가나다학과 학생회"} onChange={(o) => setP({ ...p, org: o })} />
        <Text label="결의하는 직책" value={p.role} placeholder="기획국장 · 1학년 과대표 · 학생회장 권한대행" onChange={(role) => setP({ ...p, role })} />
        <Text label="이름" value={p.name} placeholder="홍길동" onChange={(name) => setP({ ...p, name })} />
        <Text label="학과" value={p.dept} placeholder="가나다학과" onChange={(dept) => setP({ ...p, dept })} />
        <Area
          label="약력 (한 줄에 하나)"
          value={p.history}
          placeholder={"2026-1 가나다학과 학생회 기획국원\n2025 가나다학과 1학년 과대표"}
          onChange={(history) => setP({ ...p, history })}
        />
        <Area
          label="결의 내용"
          rows={5}
          value={p.body}
          placeholder="맡을 일과 각오를 몇 문장으로 적어요."
          onChange={(body) => setP({ ...p, body })}
        />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">작성일</span>
          <input type="date" value={p.date} onChange={(e) => setP({ ...p, date: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <p className="self-end pb-2 text-[12px] text-slate-500">학번은 Word에서 손으로 채워요.</p>
      </Form>
      <Output
        text={blocksText(pledgeBlocks(p, org))}
        checks={pledgeChecks(p, org)}
        file={word(docName("결의서", `${p.role} ${p.name}`, p.org || org), () => pledgeBlocks(p, org), p.date)}
      />
    </>
  );
}

/** 표 수 칸 — 비우면 null (0명과 구분) */
function Count({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      value={value ?? ""}
      placeholder={label}
      onChange={(e) => onChange(e.target.value.trim() ? Math.max(0, parseWon(e.target.value) ?? 0) : null)}
      className={`${INPUT} text-right tabular-nums`}
    />
  );
}

function MeetingForm({ org }: OrgProps) {
  const blank: MeetingItem = { title: "", rule: "normal", yes: null, no: null, abstain: null };
  const [m, setM] = useState<MeetingInput>({
    kind: "notice",
    level: "college",
    body: "",
    name: "",
    when: "",
    place: "",
    posted: localToday(),
    seats: null,
    present: null,
    items: [blank],
    head: "",
  });
  const setItem = (i: number, patch: Partial<MeetingItem>) => setM({ ...m, items: m.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const result = m.kind === "result";
  return (
    <>
      <Form title="회의 공고">
        <div className="flex gap-2 sm:col-span-2" role="radiogroup" aria-label="공고 종류">
          {(
            [
              ["notice", "개회 공고"],
              ["result", "결과 공고"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={m.kind === k}
              onClick={() => setM({ ...m, kind: k })}
              className={`rounded-full px-3 py-1.5 text-[13px] font-semibold transition ${m.kind === k ? "bg-slate-950 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <label>
          <span className="text-[12px] font-semibold text-slate-500">회의 종류 (정족수 기준)</span>
          <select value={m.level} onChange={(e) => setM({ ...m, level: e.target.value as MeetingLevel })} className={`mt-1 ${INPUT}`}>
            {MEETING_LEVELS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <Text label="여는 기구" value={m.body} placeholder={org || "가나다대학 대의원회"} onChange={(body) => setM({ ...m, body })} />
        <Text label="회의 이름" value={m.name} placeholder="2학기 3차 정기총회" onChange={(name) => setM({ ...m, name })} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">일시</span>
          <input type="datetime-local" value={m.when} onChange={(e) => setM({ ...m, when: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <Text label="장소" value={m.place} placeholder="하이테크관 ○○○호" onChange={(place) => setM({ ...m, place })} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">공고일</span>
          <input type="date" value={m.posted} onChange={(e) => setM({ ...m, posted: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        {result && (
          <div>
            <span className="text-[12px] font-semibold text-slate-500">재적 · 출석</span>
            <div className="mt-1 grid grid-cols-2 gap-2">
              <Count label="재적" value={m.seats} onChange={(seats) => setM({ ...m, seats })} />
              <Count label="출석" value={m.present} onChange={(present) => setM({ ...m, present })} />
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <span className="text-[12px] font-semibold text-slate-500">안건{result && " · 표결 (찬성·반대·기권)"}</span>
          {m.items.map((it, i) => (
            <div key={i} className={`mt-2 grid gap-2 ${result ? "grid-cols-3 sm:grid-cols-[1fr_9rem_4.5rem_4.5rem_4.5rem]" : "grid-cols-1 sm:grid-cols-[1fr_9rem]"}`}>
              <input
                aria-label="안건"
                value={it.title}
                placeholder="2학기 사업계획서 및 예산안 인준의 건"
                onChange={(e) => setItem(i, { title: e.target.value })}
                className={`${result ? "col-span-3 sm:col-span-1" : ""} ${INPUT}`}
              />
              <select
                aria-label="의결 기준"
                value={it.rule}
                onChange={(e) => setItem(i, { rule: e.target.value as MeetingItem["rule"] })}
                className={`${result ? "col-span-3 sm:col-span-1" : ""} ${INPUT}`}
              >
                <option value="normal">출석 과반 찬성</option>
                <option value="absolute">재적 과반 찬성</option>
              </select>
              {result && (
                <>
                  <Count label="찬성" value={it.yes} onChange={(yes) => setItem(i, { yes })} />
                  <Count label="반대" value={it.no} onChange={(no) => setItem(i, { no })} />
                  <Count label="기권" value={it.abstain} onChange={(abstain) => setItem(i, { abstain })} />
                </>
              )}
            </div>
          ))}
          <button type="button" onClick={() => setM({ ...m, items: [...m.items, blank] })} className={`mt-2 ${BTN_SM} ${BTN_GHOST}`}>
            + 안건 추가
          </button>
          <p className="mt-2 text-[12px] text-slate-500">권한대행 결정·부총학생회장 인준처럼 재적 과반수의 찬성이 필요한 안건은 &lsquo;재적 과반 찬성&rsquo;을 골라요.</p>
        </div>
        <Text label="공고하는 사람" value={m.head} placeholder={meetingHead(m, org)} wide onChange={(head) => setM({ ...m, head })} />
      </Form>
      <Output
        text={blocksText(meetingBlocks(m, org))}
        checks={meetingChecks(m)}
        file={word(docName(result ? "결과 공고" : "개회 공고", m.name, m.body || org), () => meetingBlocks(m, org), m.posted)}
      />
    </>
  );
}

/** 등록금 대비 비율 칸 — 소수('12.5')를 치는 도중에도 점이 사라지지 않게 친 글을 따로 들고 있는다 */
function Percent({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(value ? String(value) : "");
  return (
    <input
      aria-label="지급 비율"
      inputMode="decimal"
      value={text}
      placeholder="비율 %"
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d.]/g, "");
        setText(t);
        onChange(Number.parseFloat(t) || 0);
      }}
      className={`${INPUT} text-right tabular-nums`}
    />
  );
}

function ScholarForm({ org }: OrgProps) {
  const blank: ScholarRow = { name: "", dept: "", year: "", role: "", amount: 0, agree: true };
  const [s, setS] = useState<ScholarInput>({ org: "", term: "", paid: "", posted: localToday(), unit: "원", rows: [blank], head: "" });
  const setRow = (i: number, patch: Partial<ScholarRow>) => setS({ ...s, rows: s.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <>
      <Form title="봉사장학금 수령자 명단 공개">
        <Text label="기구 이름" value={s.org} placeholder={org || "가나다학과 학생회"} onChange={(o) => setS({ ...s, org: o })} />
        <Text label="학기" value={s.term} placeholder="2026학년도 2학기" onChange={(term) => setS({ ...s, term })} />
        <label>
          <span className="text-[12px] font-semibold text-slate-500">장학금 지급일</span>
          <input type="date" value={s.paid} onChange={(e) => setS({ ...s, paid: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <label>
          <span className="text-[12px] font-semibold text-slate-500">공개일</span>
          <input type="date" value={s.posted} onChange={(e) => setS({ ...s, posted: e.target.value })} className={`mt-1 ${INPUT}`} />
        </label>
        <label>
          <span className="text-[12px] font-semibold text-slate-500">수령액 표기 (한 명단에서 섞지 않아요)</span>
          <select value={s.unit} onChange={(e) => setS({ ...s, unit: e.target.value as ScholarInput["unit"] })} className={`mt-1 ${INPUT}`}>
            <option value="원">금액 (원)</option>
            <option value="%">등록금 대비 비율 (%)</option>
          </select>
        </label>
        <div className="sm:col-span-2">
          <span className="text-[12px] font-semibold text-slate-500">수령자 — 이름은 공고문에서 한 글자를 *로 가려요</span>
          {s.rows.map((r, i) => (
            <div key={i} className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1.2fr_5rem_1.2fr_7rem_auto]">
              <input aria-label="이름" value={r.name} placeholder="이름" onChange={(e) => setRow(i, { name: e.target.value })} className={INPUT} />
              <input aria-label="학과" value={r.dept} placeholder="학과" onChange={(e) => setRow(i, { dept: e.target.value })} className={INPUT} />
              <input
                aria-label="입학연도"
                value={r.year}
                placeholder="입학연도"
                inputMode="numeric"
                onChange={(e) => setRow(i, { year: e.target.value })}
                className={INPUT}
              />
              <input aria-label="직책" value={r.role} placeholder="직책" onChange={(e) => setRow(i, { role: e.target.value })} className={INPUT} />
              {s.unit === "%" ? (
                <Percent value={r.amount} onChange={(amount) => setRow(i, { amount })} />
              ) : (
                <input
                  aria-label="수령액"
                  inputMode="numeric"
                  value={r.amount ? r.amount.toLocaleString("ko-KR") : ""}
                  placeholder="수령액"
                  onChange={(e) => setRow(i, { amount: Math.max(0, parseWon(e.target.value) ?? 0) })}
                  className={`${INPUT} text-right tabular-nums`}
                />
              )}
              <label className="flex items-center gap-1.5 text-[13px] text-slate-600">
                <input type="checkbox" checked={r.agree} onChange={(e) => setRow(i, { agree: e.target.checked })} />
                공개 동의
              </label>
            </div>
          ))}
          <button type="button" onClick={() => setS({ ...s, rows: [...s.rows, blank] })} className={`mt-2 ${BTN_SM} ${BTN_GHOST}`}>
            + 사람 추가
          </button>
        </div>
        <Text label="공개하는 사람" value={s.head} placeholder={headOf(s.org || org) || "가나다학과 학생회장"} wide onChange={(head) => setS({ ...s, head })} />
      </Form>
      <Output
        text={blocksText(scholarBlocks(s, org))}
        checks={scholarChecks(s)}
        file={word(docName("봉사장학금 수령자 명단", s.term, s.org || org), () => scholarBlocks(s, org), s.posted)}
      />
    </>
  );
}

function SettleSheet({ summary }: { summary: ProjectSummary[] }) {
  const cell = "border border-slate-300 px-2 py-1.5 print:border-black";
  return (
    <div className="mt-4 overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200 print:ring-0">
      <table className="w-full min-w-[560px] border-collapse text-[13px] text-slate-800">
        <thead>
          <tr>
            {["월", "일", "사업명", "상세내용", "금액", "영수증번호"].map((h) => (
              <th key={h} className={`${cell} bg-slate-50 font-semibold`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {summary.map((p) => (
            <Fragment key={p.project}>
              {p.rows.map((r) => (
                <tr key={r.receipt}>
                  <td className={`${cell} text-center tabular-nums`}>{r.month}</td>
                  <td className={`${cell} text-center tabular-nums`}>{r.day}</td>
                  <td className={cell}>{p.project}</td>
                  <td className={cell}>{r.detail}</td>
                  <td className={`${cell} text-right tabular-nums`}>{r.amount.toLocaleString("ko-KR")}</td>
                  <td className={`${cell} text-center tabular-nums`}>{r.receipt}</td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-semibold">
                <td className={cell} colSpan={4}>
                  {p.project} 합계{p.budget != null && ` (예산 ${p.budget.toLocaleString("ko-KR")})`}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{p.spent.toLocaleString("ko-KR")}</td>
                <td className={`${cell} text-center tabular-nums ${p.diff != null && p.diff < 0 ? "text-rose-600" : ""}`}>
                  {p.diff == null
                    ? "예산 없음"
                    : p.diff === 0
                      ? "일치"
                      : `${p.diff > 0 ? "잔액" : "초과"} ${Math.abs(p.diff).toLocaleString("ko-KR")}`}
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettleForm({ org }: OrgProps) {
  const [unit, setUnit] = useState("");
  const [budgetText, setBudgetText] = useState("");
  const [spendText, setSpendText] = useState("");
  const { spends, bad } = parseSpends(spendText);
  const { budgets, bad: badBudgets } = parseBudgets(budgetText);
  const summary = settle(unit, spends, budgets);
  const checks: Check[] = [
    ...(badBudgets.length ? [{ ok: false, text: `인준 예산 ${badBudgets.join(", ")}번째 줄을 읽지 못했어요 (사업명·금액 확인)` }] : []),
    ...(bad.length ? [{ ok: false, text: `지출 내역 ${bad.join(", ")}번째 줄을 읽지 못했어요 (날짜·사업명·금액 확인)` }] : []),
    ...settleIssues(summary, spends).map((i) => ({ ok: false, text: i.text })),
  ];
  if (spends.length && !checks.length) checks.push({ ok: true, text: "사업별 결산이 인준 예산과 맞아요" });
  return (
    <>
      <Form title="정산표">
        <Text label="단위 약칭 (영수증 번호 앞자리)" value={unit} placeholder="가나다" onChange={setUnit} />
        <div className="hidden sm:block" />
        <Area
          label="인준 예산 — 엑셀에서 '사업명 · 금액' 두 열을 복사해 붙여 넣기"
          value={budgetText}
          placeholder={"간식드리미\t385,000\n체육대회\t1,500,000"}
          onChange={setBudgetText}
        />
        <Area
          label="지출 내역 — '날짜 · 사업명 · 상세내용 · 금액 · (계정)' 열을 붙여 넣기"
          rows={6}
          value={spendText}
          placeholder={"5/28\t간식드리미\t싸이버거 50개\t385,000"}
          onChange={setSpendText}
        />
      </Form>
      {spends.length > 0 && (
        <Output
          text={settleTsv(summary)}
          checks={checks}
          preview={<SettleSheet summary={summary} />}
          file={{
            label: "엑셀로 받기",
            name: fileName(docName("사업별 정산서", "", org || unit), "xlsx"),
            make: () => excelBlob(unit, summary, settleIssues(summary, spends)),
          }}
        />
      )}
    </>
  );
}

const FORMS: Record<WriteFormId, (props: OrgProps) => React.ReactNode> = {
  payment: PaymentForm,
  incident: IncidentForm,
  change: ChangeForm,
  letter: LetterForm,
  appoint: AppointForm,
  pledge: PledgeForm,
  meeting: MeetingForm,
  scholar: ScholarForm,
  settle: SettleForm,
  minutes: MinutesForm,
};
const KINDS = WRITE_FORMS.map((k) => ({ ...k, Form: FORMS[k.id] }));

export default function WritePage() {
  const [kind, setKind] = useState(KINDS[0].id);
  const [org, setOrg] = useState("");
  const Active = (KINDS.find((k) => k.id === kind) ?? KINDS[0]).Form;
  const { user } = useAuth();
  const owner = user ? user.email : null;
  // 기구 이름은 계정별로 이 브라우저에만 기억한다 (Word 문서 머리·파일 이름에 들어감). 사업계획서 작성에서 적은 기구도 같이 쓴다.
  // 하이드레이션이 어긋나지 않게 마운트 후 읽고, 계정이 바뀌면 그 계정 값으로 바꾼다
  useEffect(() => {
    try {
      localStorage.removeItem("write-org"); // 계정을 가리지 않던 옛 값 — 같은 브라우저의 다음 사람에게 보였다
    } catch {
      // 저장소 차단 환경은 무시
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 하이드레이션 안전을 위한 마운트 후 복원
    setOrg(owner ? (loadProfile(owner)?.org ?? "") : "");
  }, [owner]);
  return (
    <div className={PAGE}>
      <div className="print:hidden">
        <PageHeader title="행정 서식 작성" desc="양식을 채우면 숫자를 검산하고 Word·엑셀 파일로 만들어요." />
      </div>
      <RequireLogin>
        <div
          role="tablist"
          className="-mx-4 mt-5 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 print:hidden"
        >
          {KINDS.map((k) => (
            <button
              key={k.id}
              role="tab"
              aria-selected={k.id === kind}
              onClick={() => setKind(k.id)}
              className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-[14px] font-semibold transition ${
                k.id === kind ? "bg-slate-950 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-950"
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
        <label className="mt-4 flex max-w-md items-center gap-3 print:hidden">
          <span className="shrink-0 text-[13px] font-semibold text-slate-500">우리 기구</span>
          <input
            value={org}
            onChange={(e) => setOrg(e.target.value)}
            // 다 적고 칸을 벗어날 때만 기억한다 — 치는 도중의 조각이 남지 않게
            onBlur={(e) => owner && setProfileOrg(owner, e.target.value)}
            placeholder="가나다학과 학생회"
            maxLength={40}
            className={INPUT}
          />
        </label>
        {/* 계정이 바뀌면 양식을 새로 — 앞 계정의 연락처가 다음 계정 열쇠로 저장되지 않게 */}
        {/* Word·엑셀 받기를 양식 종류별로 센다(내용 없음) — 관리자 패널 '메뉴별 사용 현황' */}
        <UsageScope.Provider value={`write-${kind}`}>
          <Active key={`${kind}:${owner ?? ""}`} org={org} owner={owner} />
        </UsageScope.Provider>
      </RequireLogin>
    </div>
  );
}
