import type { NextConfig } from "next";

// API 호출은 NEXT_PUBLIC_API_URL로 지정한 백엔드에 직접 보낸다.
// (스트리밍 응답이 프록시 계층의 타임아웃에 걸리지 않도록 함)
const API_ORIGIN = new URL(process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").origin;
const isDev = process.env.NODE_ENV === "development";

// Next 16 문서의 'Without Nonces' 형태. 페이지가 정적 생성이라 요청마다 nonce를 넣으려면
// 모든 페이지를 동적 렌더링으로 바꿔야 해서(문서가 성능 비용을 명시) 인라인 스크립트는
// 허용하되, 외부 스크립트 로드와 백엔드 외 주소로의 통신(유출 경로)은 막는다.
// 예외는 Google 로그인(GIS) 한 곳 — Google 문서가 요구하는 /gsi/ 경로만 연다.
const GSI = "https://accounts.google.com/gsi/";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} ${GSI}client`,
  `style-src 'self' 'unsafe-inline' ${GSI}style`,
  `frame-src ${GSI}`,
  "img-src 'self' blob: data:",
  "font-src 'self'",
  `connect-src 'self' ${API_ORIGIN} ${GSI}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(API_ORIGIN.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
].join("; ");

const nextConfig: NextConfig = {
  // exceljs가 끌어오는 unzipper 0.12(보안 권고로 올림)는 S3에서 zip을 여는 함수 안에서만 '@aws-sdk/client-s3'를
  // require한다. 우리는 쓰기(writeBuffer)만 하므로 그 패키지를 깔지 않고 빈 모듈로 대신한다.
  turbopack: {
    resolveAlias: {
      "@aws-sdk/client-s3": "./src/lib/empty-module.ts",
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: CSP },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // 다른 사이트가 연 창·팝업이 우리 창을 붙잡지 못하게(탭 바꿔치기·XS-Leaks). Google 로그인 팝업이 결과를
          // 돌려줘야 해서 same-origin이 아니라 allow-popups — Google 문서가 FedCM을 안 쓸 때 권하는 값
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default nextConfig;
