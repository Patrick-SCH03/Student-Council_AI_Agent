# 베이스 이미지는 digest로 고정한다 — 태그(3.12-slim)는 수시로 다른 이미지를 가리켜, 같은 커밋을 다시 빌드해도
# 검증하지 않은 OS 계층이 들어온다. 올릴 때는 Docker Hub의 3.12-slim digest로 바꾸고 배포본을 확인한다.
# (2026-12-19 갱신분, Python 3.12.16)
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14

WORKDIR /app

# 의존성 먼저 설치 (레이어 캐시 활용). 잠금 파일에 버전과 PyPI 파일 해시가 모두 있어, 같은 커밋을 다시
# 빌드해도 검증한 그 파일만 깔린다 — 같은 버전에 다른 파일이 올라와도(바꿔치기) 설치가 멈춘다 (hash_lock.py).
COPY requirements-lock.txt ./
RUN pip install --no-cache-dir --require-hashes -r requirements-lock.txt

COPY app ./app
COPY ingest_folder.py .

# 런타임 데이터(벡터DB/SQLite) 저장 위치.
# 이 경로에 볼륨을 마운트해야 재배포 후에도 색인이 유지된다.
#   - Railway: Volume의 Mount path를 /data 로 지정 (Docker VOLUME 지시어는 미지원)
ENV DATA_DIR=/data

# 서버 프로세스는 root가 아닌 app 사용자로 돈다 (전환은 docker-entrypoint.sh)
RUN useradd --system --no-create-home --shell /usr/sbin/nologin app
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 8000
ENTRYPOINT ["docker-entrypoint.sh"]
# --no-server-header: 응답에 서버 소프트웨어 이름(uvicorn)을 싣지 않는다
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-server-header"]
