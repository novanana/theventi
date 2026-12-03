import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 현재는 모든 데이터가 브라우저(localStorage)에 있어 서버 렌더링할 데이터가 없다.
  // Supabase 연결 단계에서 cacheComponents / partialPrefetching 활성화를 다시 검토한다.
  // 모노레포 공유 패키지(TS 소스)를 직접 번들링
  transpilePackages: ["@theventi/shared", "@theventi/payroll-engine"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
