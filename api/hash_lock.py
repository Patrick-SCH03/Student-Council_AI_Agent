"""requirements-lock.txt의 고정 버전마다 PyPI 파일 해시(sha256)를 붙인다 (무료, PyPI 공개 API만 부름).

배포 이미지는 `pip install --require-hashes -r requirements-lock.txt`로 깔아, PyPI에 같은 버전의 다른 파일이
올라와도(계정 탈취·바꿔치기) 설치가 멈춘다. 잠금 파일을 갱신할 때(python:3.12 리눅스 환경의 pip freeze로 교체)
이 스크립트를 다시 돌려 해시를 붙인다:

    .venv/Scripts/python.exe hash_lock.py            # requirements-lock.txt를 제자리에서 고친다
    .venv/Scripts/python.exe hash_lock.py --check    # 해시 없는 줄이 있으면 1로 끝난다 (CI·검토용)

파이썬 3.12에서 쓸 수 있는 파일만 담는다(cp312·abi3·py3 휠과 원본 묶음). 운영체제는 가리지 않는다 —
pip이 고르는 파일이 무엇이든 해시가 있어야 해서다.
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

LOCK = Path(__file__).resolve().parent / "requirements-lock.txt"
_PIN = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)")
_HEADER_END = re.compile(r"^[A-Za-z0-9]")


def _usable(filename: str) -> bool:
    if filename.endswith((".tar.gz", ".zip")):
        return True
    if not filename.endswith(".whl"):
        return False
    # 이름-버전(-빌드)-파이썬태그-abi-플랫폼.whl
    parts = filename[:-4].split("-")
    py, abi = parts[-3], parts[-2]
    tags = py.split(".")
    return any(t in ("py3", "py2.py3", "cp312") for t in tags) or "py3" in py or (abi == "abi3" and any(
        t.startswith("cp3") and int(t[3:] or 0) <= 12 for t in tags
    ))


def hashes(name: str, version: str) -> list[str]:
    url = f"https://pypi.org/pypi/{name}/{version}/json"
    req = urllib.request.Request(url, headers={"User-Agent": "hash-lock-script"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    got = sorted({f["digests"]["sha256"] for f in data["urls"] if _usable(f["filename"])})
    if not got:
        raise SystemExit(f"{name}=={version}: 파이썬 3.12에서 쓸 수 있는 파일이 없어요")
    return got


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    text = LOCK.read_text(encoding="utf-8")
    lines = text.splitlines()
    header = []
    for ln in lines:
        if _HEADER_END.match(ln):
            break
        header.append(ln)
    pins = [(m.group(1), m.group(2)) for ln in lines if (m := _PIN.match(ln))]
    if args.check:
        missing = [n for ln in lines if (m := _PIN.match(ln)) and "--hash=" not in ln and not ln.rstrip().endswith("\\")
                   for n in [m.group(1)]]
        if missing:
            print("해시 없는 줄:", ", ".join(missing))
            return 1
        print(f"{len(pins)}개 모두 해시 있음")
        return 0
    out = list(header)
    for i, (name, version) in enumerate(pins, 1):
        hs = hashes(name, version)
        out.append(f"{name}=={version} \\")
        out += [f"    --hash=sha256:{h}" + (" \\" if j < len(hs) - 1 else "") for j, h in enumerate(hs)]
        print(f"[{i}/{len(pins)}] {name}=={version} 해시 {len(hs)}개", file=sys.stderr)
    new = "\n".join(out) + "\n"
    if len(pins) < 50 or new.count("==") != len(pins):
        raise SystemExit("고정 버전을 제대로 읽지 못했어요 — 파일을 바꾸지 않아요")
    LOCK.write_text(new, encoding="utf-8")
    print(f"{len(pins)}개 패키지에 해시를 붙였어요")
    return 0


if __name__ == "__main__":
    sys.exit(main())
