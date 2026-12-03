"""올린 파일을 별도 프로세스에서 읽는다 — 시간·메모리 상한을 넘으면 그 프로세스만 끝난다.

파서(pypdf·openpyxl·expat·olefile)는 GIL을 쥔 채 오래 돌거나 메모리를 크게 쓸 수 있다. 같은 프로세스의 스레드로는
멈출 방법이 없어, 문서 한 장이 채팅까지 세웠다(보안 점검 2026-12-02). 원본은 파이프로만 넘기고 디스크에 쓰지 않는다.
막는 것은 시간과 메모리뿐이다 — 같은 사용자로 돌아 비밀을 격리하지는 않는다.
"""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from app.review.extract import Extracted, UnsupportedFile
from app.review.models import Finding

SLOW_SECONDS = 10  # 이만큼 걸려 거절된 파일은 무거운 파일로 센다 — 공짜로 되풀이해 파서 자리를 잡지 못하게
PARSE_SECONDS = 40  # 벽시계 상한. 실제 문서(오피스 198개·PDF 174개)는 대부분 1~2초
MEMORY_MB = 1536  # 주소 공간 상한 (리눅스). 컨테이너 8GB에 동시 2개
_API_ROOT = Path(__file__).resolve().parents[2]
# 자식에게는 실행에 필요한 것만 넘긴다. 키는 빈 값으로 둬서 로컬 api/.env도 읽히지 않게 한다(load_dotenv는 있는 값을 덮지 않는다)
_PASS = ("PATH", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "DATA_DIR", "LD_LIBRARY_PATH")
_BLANK = ("CLAUDE_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "VOYAGE_API_KEY", "ADMIN_TOKEN", "IP_HASH_SALT", "PRIVATE_NAMES")


class TooHeavy(Exception):
    """시간·메모리 상한을 넘었다. UnsupportedFile과 달리 하루 한도에 센다 — 공짜로 되풀이해 파서 자리를 잡지 못하게."""

    def __init__(self, message: str = "파일을 읽는 데 너무 오래 걸리거나 너무 커요. 필요한 쪽·시트만 남겨 다시 올려 주세요.") -> None:
        super().__init__(message)


class ParserCrash(Exception):
    """자식이 뜨지 못했거나 우리 코드가 죽었다. 파일 탓이 아니므로 한도에 세지 않고, 원인을 로그에 남긴다."""

    def __init__(self) -> None:
        super().__init__("지금은 파일을 읽을 수 없어요. 잠시 후 다시 시도해 주세요.")


_ERROR_LINE = re.compile(r"^([A-Za-z_][\w.]{0,80}(?:Error|Exception|Exit|Interrupt))(?::|$)", re.ASCII)
_FRAME_LINE = re.compile(r'^  File "[\w./\\: <>-]{1,300}", line \d+, in [\w<>]{1,80}$', re.ASCII)


def _where(stderr: bytes) -> str:
    """오류 종류와 마지막 위치만. 오류 문구(여러 줄일 수 있다)에는 문서 글이 섞일 수 있어, 모양이 맞는 줄만 고른다."""
    lines = stderr[-4096:].decode("utf-8", "replace").splitlines()
    kind = next((m[1] for line in reversed(lines) if (m := _ERROR_LINE.match(line))), "?")
    at = next((line.strip() for line in reversed(lines) if _FRAME_LINE.match(line)), "")
    return f"{kind} {at.replace(str(_API_ROOT), '')[:160]}".strip()


def extract_file(filename: str, data: bytes) -> Extracted:
    out = _run(json.dumps(filename), data)
    return Extracted(kind=out["kind"], text=out["text"], pages=out["pages"], findings=[Finding(**f) for f in out["findings"]])


def extract_grid(filename: str, data: bytes) -> dict:
    """표 격자(정기감사 양식·정산서·출납부). 상한·오류 처리는 extract_file과 같다."""
    return _run(json.dumps({"name": filename, "mode": "grid"}), data)


def _run(head: str, data: bytes) -> dict:
    env = {k: os.environ[k] for k in _PASS if k in os.environ}
    env.update({k: "" for k in _BLANK})
    env.update(PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1", OPENBLAS_NUM_THREADS="1", PARSE_MEMORY_MB=str(MEMORY_MB))
    started = time.monotonic()
    try:
        done = subprocess.run(  # noqa: S603 — 고정 명령, 셸 없음. 시간을 넘기면 자식을 죽인다
            [sys.executable, "-m", "app.review.worker"],
            input=head.encode() + b"\n" + data,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=PARSE_SECONDS, cwd=_API_ROOT, env=env, check=False,
        )
    except subprocess.TimeoutExpired as e:
        raise TooHeavy from e
    if done.returncode == 3 or done.returncode < 0:  # 메모리·깊이 상한, 또는 커널이 강제 종료
        raise TooHeavy
    if done.returncode != 0:
        print(f"파일 읽기 프로세스 오류 (종료 {done.returncode}): {_where(done.stderr)}", flush=True)
        raise ParserCrash
    out = json.loads(done.stdout)
    if "error" in out:
        if time.monotonic() - started > SLOW_SECONDS:
            raise TooHeavy(out["error"])
        raise UnsupportedFile(out["error"])
    return out


def self_check() -> str:
    """기동 때 한 번: 작은 엑셀을 격리 경로로 읽어 본다. 컨테이너에서 자식 프로세스·상한이 맞는지 로그로 남긴다."""
    import io

    from openpyxl import Workbook

    wb = Workbook()
    for row in (["항목", "금액"], ["점검용 간식 구매 내역", 12000], ["점검용 현수막 제작 내역", 30000]):
        wb.active.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    started = time.monotonic()
    try:
        extract_file("self-check.xlsx", buf.getvalue())
    except Exception as e:  # noqa: BLE001 — 점검 실패가 기동을 막지 않게
        return f"파일 격리 점검 실패: {type(e).__name__}"
    return f"파일 격리 점검 정상 ({time.monotonic() - started:.1f}초)"
