// `.http` 문서의 ▶ 거터 · 응답 패널(19-v1-plan V1-26). 구현은 src/http/http-runner.ts 다 — 이 모듈은 켜는 조건만 정한다: 창이
// `.http` 호스트를 넘긴 파일 탭(`context.http`, 프로젝트 창)이고 문서 언어에 실행기 기여(`[contributes.runners.*]`)가 있을 때.

import { httpRunner } from "../../http/http-runner";
import type { EditorFeature } from ".";

export const http: EditorFeature = {
  id: "http",
  extension: (c) => {
    const language = c.http?.host.runnerFor(c.language);
    return c.http && language !== undefined
      ? httpRunner(c.http.host, c.path, c.http.worktree, language)
      : [];
  },
};
