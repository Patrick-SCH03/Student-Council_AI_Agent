"""파일 하나를 읽고 끝나는 자식 프로세스 (app/review/isolate.py가 부른다): 표준 입력 = 이름(JSON 한 줄) + 원본, 표준 출력 = JSON."""

import json
import logging
import os
import sys
import warnings


def _limit() -> None:
    """파서를 부르기 전에 스스로 상한을 건다. resource는 리눅스·맥에만 있다(윈도우 개발 PC는 시간 상한만)."""
    try:
        import resource
    except ImportError:
        return
    memory = int(os.environ.get("PARSE_MEMORY_MB", "1536")) << 20
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))  # 파일을 쓰지 않는다 (파이프는 해당 없음)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def main() -> int:
    _limit()
    logging.disable(logging.CRITICAL)  # 깨진 파일에서 파서가 쏟는 경고가 부모 메모리(stderr 파이프)에 쌓이지 않게
    warnings.simplefilter("ignore")
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)  # 라이브러리가 print해도 답(JSON)에 섞이지 않게
    from app.review.extract import UnsupportedFile, extract_file, extract_grid

    head = json.loads(sys.stdin.buffer.readline())  # 이름(문자열) 또는 {"name", "mode": "grid"}
    try:
        if isinstance(head, dict) and head.get("mode") == "grid":
            answer = extract_grid(str(head.get("name", "")), sys.stdin.buffer.read())
        else:
            got = extract_file(head, sys.stdin.buffer.read())
            answer = {"kind": got.kind, "text": got.text, "pages": got.pages, "findings": [f.model_dump() for f in got.findings]}
    except UnsupportedFile as e:
        answer = {"error": str(e)}
    except (MemoryError, RecursionError):
        return 3
    out.write(json.dumps(answer, ensure_ascii=True).encode())
    out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
