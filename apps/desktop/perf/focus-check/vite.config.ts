// 포커스 검사 페이지의 빌드 설정(focus-check.tsx 머리 주석). 앱 설정에 키맵 제공자 대역만 더한다 — 툴바(layout/project-toolbar.tsx)가
// 키맵 레지스트리에서 단추 이름 · 단축키를 읽는다.
import { fileURLToPath } from "node:url";

import { defineConfig, mergeConfig } from "vite";

import app from "../../vite.config";

export default defineConfig((env) =>
  mergeConfig(app(env), {
    resolve: {
      alias: [
        {
          find: /^(\.\.\/)+keymap\/keymap-provider$/,
          replacement: fileURLToPath(new URL("./keymap-stub.tsx", import.meta.url)),
        },
      ],
    },
  }),
);
