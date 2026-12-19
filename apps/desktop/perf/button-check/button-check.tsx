// 공용 단추(src/ui/button.tsx)의 실브라우저 검사(19-v1-plan V1-43). happy-dom 은 CSS 를 계산하지 않아 단추가 실제로 토큰 색으로
// 칠해지는지는 진짜 브라우저에서만 보인다.
//
// - 주소에 `dialog` 가 없으면: 라이트 · 다크마다 변형 다섯을 그리고, 계산된 색(`getComputedStyle`)이 토큰 색인지 본다 — primary 의
//   배경 · 글자(`ui.primaryBackground` · `ui.accentForeground`), neutral 의 배경 · 글자, secondary 의 배경 · 테두리 · 글자, danger 의 글자 · 테두리(`ui.danger`),
//   ghost 는 배경이 없다. 결과는 `window.__buttonCheck` 와 페이지 제목(`done ok` · `done FAIL`)에 남는다.
// - `?dialog=<이름>&theme=<light|dark>` 면 그 대화상자 하나를 그린다(스크린숏용 — 이름은 아래 `DIALOGS`). 제목은 곧바로 `done ok`.
//
// 만들기: `pnpm --filter @pitwall/desktop exec vite build perf/button-check --config perf/button-check/vite.config.ts --outDir <폴더>
// --emptyOutDir --base ./`. 그 폴더를 `127.0.0.1` 정적 서버로 열고 `index.html` 을 헤드리스 브라우저로 연다(perf/run-headless.cjs,
// 전역 이름 `__buttonCheck`). 이 검사는 `mise run test` 에 들지 않는다 — 저장소에 브라우저 · playwright 의존성이 없다. 단추의 변형
// 클래스나 그 토큰을 고쳤으면 돌린다.

import "../bench.css";

import { LocalizationProvider } from "@fluent/react";
import { type ReactNode, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { useTransactionPrompt } from "../../src/db/console/transaction-dialog";
import { useUnsavedPrompt } from "../../src/editor/unsaved-dialog";
import { ConfirmDialog } from "../../src/git/dialogs/git-dialogs";
import { bundledLocalization } from "../../src/i18n/testing";
import { RunCloseDialog } from "../../src/run/run-close";
import { RemoteCloseDialog } from "../../src/terminal/remote-close";
import { applyTokens, parseTheme, tokenCssVar } from "../../src/theme/tokens";
import { Button, type ButtonVariant } from "../../src/ui/button";

declare global {
  interface Window {
    __buttonCheck?: unknown;
  }
}

const theme = parseTheme(defaultTheme);
const params = new URLSearchParams(location.search);

function UnsavedAsk() {
  const { ask, element } = useUnsavedPrompt();
  useEffect(() => void ask(["/p/src/main.rs", "/p/README.md"]), [ask]);
  return element;
}

function TransactionAsk() {
  const { ask, element } = useTransactionPrompt();
  useEffect(
    () => void ask({ connection: { name: "prod", production: true }, failed: false }),
    [ask],
  );
  return element;
}

const DIALOGS: Record<string, () => ReactNode> = {
  unsaved: () => <UnsavedAsk />,
  "git-reset": () => (
    <ConfirmDialog
      question={{ title: "main 을 HEAD~1 로 리셋", confirm: "리셋", danger: true }}
      onAnswer={() => {}}
    />
  ),
  "git-fetch": () => (
    <ConfirmDialog
      question={{ title: "원격에서 가져오기", confirm: "가져오기" }}
      onAnswer={() => {}}
    />
  ),
  transaction: () => <TransactionAsk />,
  "run-close": () => <RunCloseDialog runs={[]} onAnswer={() => {}} />,
  "remote-close": () => (
    <RemoteCloseDialog question={{ title: "원격 터미널 닫기", keep: true }} onAnswer={() => {}} />
  ),
};

/** 토큰의 계산된 색(그 변수를 배경으로 둔 상자). */
function tokenColor(token: string): string {
  const box = document.createElement("div");
  box.style.background = `var(${tokenCssVar(token)})`;
  document.body.append(box);
  const color = getComputedStyle(box).backgroundColor;
  box.remove();
  return color;
}

const TRANSPARENT = "rgba(0, 0, 0, 0)";

function colors(root: HTMLElement) {
  const failures: string[] = [];
  const seen: Record<string, Record<string, string>> = {};
  const variants: ButtonVariant[] = ["primary", "neutral", "secondary", "ghost", "danger"];
  for (const appearance of ["light", "dark"] as const) {
    applyTokens(document.documentElement.style, theme.variants[appearance]!);
    const reactRoot = createRoot(root);
    flushSync(() =>
      reactRoot.render(
        <div className="flex gap-2 bg-ui-panel p-4 text-ui-foreground">
          {variants.map((v) => (
            <Button key={v} variant={v} data-v={v}>
              {v}
            </Button>
          ))}
        </div>,
      ),
    );
    const want = {
      primary: tokenColor("ui.primaryBackground"),
      accentForeground: tokenColor("ui.accentForeground"),
      panel: tokenColor("ui.panelBackground"),
      border: tokenColor("ui.border"),
      foreground: tokenColor("ui.foreground"),
      danger: tokenColor("ui.danger"),
    };
    const style = (v: ButtonVariant) =>
      getComputedStyle(root.querySelector<HTMLElement>(`[data-v=${v}]`)!);
    const expect = (what: string, got: string, wanted: string) => {
      (seen[appearance] ??= {})[what] = got;
      if (got !== wanted) failures.push(`${appearance} ${what}: ${got} != ${wanted}`);
    };
    expect("primary background", style("primary").backgroundColor, want.primary);
    expect("primary text", style("primary").color, want.accentForeground);
    expect(
      "neutral background",
      style("neutral").backgroundColor,
      tokenColor("ui.mutedForeground"),
    );
    expect("neutral text", style("neutral").color, tokenColor("ui.panelBackground"));
    expect("secondary background", style("secondary").backgroundColor, want.panel);
    expect("secondary border", style("secondary").borderTopColor, want.border);
    expect("secondary text", style("secondary").color, want.foreground);
    expect("ghost background", style("ghost").backgroundColor, TRANSPARENT);
    expect("ghost border width", style("ghost").borderTopWidth, "0px");
    expect("danger background", style("danger").backgroundColor, want.panel);
    expect("danger text", style("danger").color, want.danger);
    expect("danger border", style("danger").borderTopColor, want.danger);
    reactRoot.unmount();
  }
  window.__buttonCheck = { failures, seen };
  document.title = failures.length === 0 ? "done ok" : "done FAIL";
}

const root = document.getElementById("root")!;
const dialog = params.get("dialog");
if (dialog) {
  const appearance = params.get("theme") === "dark" ? "dark" : "light";
  applyTokens(document.documentElement.style, theme.variants[appearance]!);
  document.body.className = "bg-ui-background";
  document.body.style.height = "100vh";
  createRoot(root).render(
    <StrictMode>
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        {DIALOGS[dialog]!()}
      </LocalizationProvider>
    </StrictMode>,
  );
  window.__buttonCheck = { dialog, appearance };
  document.title = "done ok";
} else {
  colors(root);
}
