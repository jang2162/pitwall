// 공용 툴팁(src/ui/tooltip.tsx)의 실브라우저 검사. happy-dom 은 자리 · 색 · `:focus-visible` 을 계산하지 않아 툴팁이 창 가장자리에서
// 잘리지 않는지, 토큰 색으로 칠해지는지, 스크립트 포커스에 뜨지 않는지는 진짜 브라우저에서만 보인다. drive.cjs 가 이 페이지를 마우스 ·
// 키보드로 밟고 판정한다.
//
// `?theme=<light|dark>` 의 테마로 그린다. 놓는 것: 창 왼쪽 가장자리의 세로 바 단추(툴 윈도우 바 꼴 — 툴팁은 오른쪽), 오른쪽 위 ·
// 아래 가장자리의 아이콘 단추, 가운데 줄(단축키가 있는 단추 · 바로 옆 단추 · 꺼진 단추 · 메뉴 트리거 꼴 · 스크립트 포커스를 받는 단추).
// 그린 뒤 제목이 `ready` 이고, 토큰 색은 `window.__tooltipTokens` 에 둔다.
//
// 만들기: `pnpm --filter @pitwall/desktop exec vite build perf/tooltip-check --config perf/tooltip-check/vite.config.ts --outDir <폴더>
// --emptyOutDir --base ./`. 그 폴더를 `127.0.0.1` 정적 서버로 열고 drive.cjs 에 `index.html` 주소를 넘긴다. 이 검사는 `mise run test`
// 에 들지 않는다 — 저장소에 브라우저 · playwright 의존성이 없다. 툴팁의 모양 · 자리 · 여는 규칙을 고쳤으면 돌린다.

import "../bench.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { applyTokens, parseTheme, tokenCssVar } from "../../src/theme/tokens";
import { Button } from "../../src/ui/button";
import { Tooltip, TooltipProvider } from "../../src/ui/tooltip";

declare global {
  interface Window {
    __tooltipTokens?: Record<string, string>;
  }
}

const appearance = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
applyTokens(document.documentElement.style, parseTheme(defaultTheme).variants[appearance]!);

/** 토큰의 계산된 색(그 변수를 배경으로 둔 상자). */
function tokenColor(token: string): string {
  const box = document.createElement("div");
  box.style.background = `var(${tokenCssVar(token)})`;
  document.body.append(box);
  const color = getComputedStyle(box).backgroundColor;
  box.remove();
  return color;
}

function Page() {
  return (
    <div className="relative h-screen w-screen bg-ui-background text-ui-foreground">
      <nav className="absolute top-0 bottom-0 left-0 flex w-8 flex-col items-center gap-1 border-r border-ui-border bg-ui-panel pt-1">
        <Tooltip label="Project" shortcut="⌘1" side="right">
          <button type="button" data-check="bar" aria-label="Project" className="size-6 rounded-sm">
            ▤
          </button>
        </Tooltip>
      </nav>
      <div className="absolute top-0 right-0">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Hide the tool window"
          data-check="top-right"
        >
          —
        </Button>
      </div>
      <div className="absolute right-0 bottom-0">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Options at the corner"
          data-check="bottom-right"
        >
          ⋮
        </Button>
      </div>
      <div className="absolute top-40 left-40 flex items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Run" shortcut="⌃R" data-check="run">
          ▶
        </Button>
        <Button variant="ghost" size="icon" aria-label="Debug" data-check="next">
          🐞
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Stop"
          tooltip="Nothing is running"
          disabled
          data-check="disabled"
        >
          ■
        </Button>
        <Button variant="ghost" size="icon" aria-label="Script focus" data-check="script">
          ◎
        </Button>
        <span data-check="blank" className="ml-8 inline-block h-6 w-24">
          blank
        </span>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <Page />
    </TooltipProvider>
  </StrictMode>,
);

window.__tooltipTokens = {
  panel: tokenColor("ui.panelBackground"),
  border: tokenColor("ui.border"),
  foreground: tokenColor("ui.foreground"),
  muted: tokenColor("ui.mutedForeground"),
};
requestAnimationFrame(() => (document.title = "ready"));
