"""관리자 토큰을 실어 배포 서버를 부르는 CLI 공용: https만, 리디렉션은 따르지 않는다.

urllib은 다른 호스트로 리디렉션될 때도 Authorization을 그대로 싣는다 — 주소 오타·옛 도메인이면 토큰이 남에게 간다.
"""

import urllib.error
import urllib.parse
import urllib.request

_LOCAL = {"localhost", "127.0.0.1", "::1"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "리디렉션은 따르지 않습니다 (주소를 확인하세요)", headers, fp)


_opener = urllib.request.build_opener(_NoRedirect)


def open_remote(req: urllib.request.Request, timeout: float):
    parts = urllib.parse.urlsplit(req.full_url)
    if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in _LOCAL):
        raise SystemExit("https:// 주소만 쓸 수 있습니다 (토큰이 평문으로 나가지 않도록)")
    return _opener.open(req, timeout=timeout)
