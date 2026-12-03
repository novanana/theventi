"use client";

import { createLocalBackend, type Backend } from "@theventi/shared";

/**
 * 백엔드 선택 지점.
 * 지금은 브라우저 localStorage 기반 로컬 백엔드를 사용한다.
 * 마지막 단계에서 여기만 createSupabaseBackend(...)로 바꾸면 화면 코드는 그대로 유지된다.
 */
let instance: Backend | null = null;

export function getBackend(): Backend {
  if (typeof window === "undefined") {
    throw new Error("getBackend()는 브라우저에서만 호출할 수 있습니다");
  }
  if (!instance) {
    const local = createLocalBackend(window.localStorage);
    // 다른 탭에서 데이터가 바뀌면 화면 갱신
    window.addEventListener("storage", (e) => {
      if (e.key?.startsWith("theventi:")) local.notifyExternalChange();
    });
    instance = local;
  }
  return instance;
}
