// 글자 크기 토큰(styles.css 의 `--text-ui-*`, 19-v1-plan V1-44 · 10-ui 「원칙」 원칙 4)의 실브라우저 검사. happy-dom 은 CSS 를 계산하지
// 않아 클래스가 실제로 몇 px · 어떤 줄 높이가 되는지는 진짜 브라우저에서만 보인다.
//
// - 토큰 넷(`text-ui-xs` · `sm` · `base` · `lg`)을 그려 계산된 `font-size` 가 11 · 12 · 13 · 15px 인지, xs · sm · base 의 줄 높이가
//   물려받은 본문 줄 높이(1.5 배)인지 — 옛 `text-[Npx]` 처럼 줄 높이를 걸지 않는지 — , lg 가 20px(옛 `text-sm` 의 줄 높이)인지 본다.
//   토큰의 CSS 변수(`--text-ui-sm` 등)가 문서 루트에 있는지도 본다 — 에디터 안 팝업(CodeMirror 테마)이 `var(--text-ui-sm)` 으로
//   읽는다. Tailwind 는 쓰이는 테마 변수만 내보내므로 클래스 쓰임이 사라지면 변수도 빠진다
// - `?scene=<이름>`(아래 `SCENES`)이면 그 장면을 그리고, 글이 든 요소마다 계산된 `font-size` · `line-height` 를 적는다. 전 · 후를
//   견줄 때 쓴다(같은 페이지를 바꾸기 전 소스에 놓고 빌드한다). 장면의 글자 크기가 네 토큰 밖이면 실패로 적는다
//
// 결과는 `window.__fontCheck` 와 페이지 제목(`done ok` · `done FAIL`)에 남는다. 만들기는 공용 단추 검사 페이지와 같다 —
// `pnpm --filter @pitwall/desktop exec vite build perf/font-check --config perf/button-check/vite.config.ts --outDir <폴더>
// --emptyOutDir --base ./`(키맵 제공자 대역이 든 설정). 열기는 perf/run-headless.cjs(전역 이름 `__fontCheck`). `mise run test` 에
// 들지 않는다 — 저장소에 브라우저 · playwright 의존성이 없다. 글자 크기 토큰이나 그 줄 높이를 고쳤으면 돌린다.
//
// 보지 않는 것: 앱 창(툴바 · 툴 윈도우 · 웰컴)은 Host 가 있어야 그려져 여기에 없다 — 그 화면은 개발 앱의 스크린숏으로 본다.

import "../bench.css";

import { LocalizationProvider } from "@fluent/react";
import { type ReactNode, StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { useTransactionPrompt } from "../../src/db/console/transaction-dialog";
import { useUnsavedPrompt } from "../../src/editor/unsaved-dialog";
import { GitStatusMark } from "../../src/git/git-status-mark";
import { GitConfirmDialog as ConfirmDialog } from "../../src/git/dialogs/git-dialogs";
import { bundledLocalization } from "../../src/i18n/testing";
import { RunCloseDialog } from "../../src/run/run-close";
import { StatusBar, StatusBarProvider, useStatusBarItem } from "../../src/status-bar/status-bar";
import { RemoteCloseDialog } from "../../src/terminal/remote-close";
import { documentThemeApplier } from "../../src/theme/adapters";
import { parseTheme } from "../../src/theme/tokens";

declare global {
  interface Window {
    __fontCheck?: unknown;
  }
}

const theme = parseTheme(defaultTheme);
const params = new URLSearchParams(location.search);
documentThemeApplier(document.documentElement)(theme, "light");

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

function Branch() {
  return <span>main</span>;
}

function StatusLine() {
  useStatusBarItem({ id: "branch", side: "right", order: 0, component: Branch });
  return <StatusBar label="status" />;
}

const letters = new Proxy({}, { get: (_t, key) => String(key) }) as never;

const SCENES: Record<string, () => ReactNode> = {
  unsaved: () => <UnsavedAsk />,
  "git-reset": () => (
    <ConfirmDialog
      question={{ title: "main 을 HEAD~1 로 리셋", confirm: "리셋", danger: true }}
      onAnswer={() => {}}
    />
  ),
  transaction: () => <TransactionAsk />,
  "run-close": () => <RunCloseDialog runs={[]} onAnswer={() => {}} />,
  "remote-close": () => (
    <RemoteCloseDialog question={{ title: "원격 터미널 닫기", keep: true }} onAnswer={() => {}} />
  ),
  "status-bar": () => (
    <StatusBarProvider>
      <div className="flex items-center gap-2">
        <span>src/main.rs</span>
        <GitStatusMark decoration={{ letter: "M", tone: "modified" } as never} strings={letters} />
      </div>
      <StatusLine />
    </StatusBarProvider>
  ),
};

const TOKENS: [string, number][] = [
  ["text-ui-xs", 11],
  ["text-ui-sm", 12],
  ["text-ui-base", 13],
  ["text-ui-lg", 15],
];
const ALLOWED = new Set(TOKENS.map(([, px]) => `${px}px`));

/** 글이 바로 든 요소마다 계산된 글자 크기 · 줄 높이. */
function measure(): { text: string; tag: string; fontSize: string; lineHeight: string }[] {
  const out = [];
  for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? "")
      .join("")
      .trim();
    if (own === "" || el.closest("script, style")) continue;
    const s = getComputedStyle(el);
    out.push({
      text: own.slice(0, 40),
      tag: el.tagName.toLowerCase(),
      fontSize: s.fontSize,
      lineHeight: s.lineHeight,
    });
  }
  return out;
}

function tokens(root: HTMLElement, failures: string[]) {
  const reactRoot = createRoot(root);
  flushSync(() =>
    reactRoot.render(
      <div>
        {TOKENS.map(([cls]) => (
          <p key={cls} className={cls} data-token={cls}>
            {cls}
          </p>
        ))}
      </div>,
    ),
  );
  const seen: Record<string, { fontSize: string; lineHeight: string }> = {};
  for (const [cls, px] of TOKENS) {
    const s = getComputedStyle(root.querySelector(`[data-token=${cls}]`)!);
    seen[cls] = { fontSize: s.fontSize, lineHeight: s.lineHeight };
    if (s.fontSize !== `${px}px`) failures.push(`${cls} font-size ${s.fontSize} != ${px}px`);
    const line = cls === "text-ui-lg" ? 20 : px * 1.5;
    // WebKit 은 비율로 적은 줄 높이를 19.999998px 처럼 낸다.
    if (Math.abs(parseFloat(s.lineHeight) - line) > 0.01)
      failures.push(`${cls} line-height ${s.lineHeight} != ${line}px`);
  }
  reactRoot.unmount();
  const rootStyle = getComputedStyle(document.documentElement);
  for (const [cls, px] of TOKENS) {
    const value = rootStyle.getPropertyValue(`--${cls}`).trim();
    if (value !== `${px}px`) failures.push(`:root --${cls} ${JSON.stringify(value)} != ${px}px`);
  }
  return seen;
}

const root = document.getElementById("root")!;
const scene = params.get("scene");
const failures: string[] = [];
if (scene) {
  document.body.className = "bg-ui-background text-ui-foreground";
  createRoot(root).render(
    <StrictMode>
      <LocalizationProvider l10n={bundledLocalization("ko")}>
        {SCENES[scene]!()}
      </LocalizationProvider>
    </StrictMode>,
  );
  setTimeout(() => {
    const rows = measure();
    for (const r of rows)
      if (!ALLOWED.has(r.fontSize)) failures.push(`${scene} "${r.text}" ${r.fontSize}`);
    window.__fontCheck = { scene, failures, rows };
    document.title = failures.length === 0 ? "done ok" : "done FAIL";
  }, 300);
} else {
  const seen = tokens(root, failures);
  window.__fontCheck = { failures, seen, scenes: Object.keys(SCENES) };
  document.title = failures.length === 0 ? "done ok" : "done FAIL";
}
