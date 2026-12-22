// 공용 툴팁(src/ui/tooltip-dom.ts)의 실브라우저 검사. happy-dom 은 자리 · 색을 계산하지 않고 WebKit 의 포커스 · 메뉴 · 자동완성을
// 흉내 내지 못한다 — 툴팁이 창 가장자리에서 잘리지 않는지, 토큰 색인지, 진짜 메뉴를 닫은 뒤 다시 뜨지 않는지, 떠 있어도 Esc 한 번에
// 대화상자 · 자동완성이 닫히는지는 여기서 본다. drive.cjs 가 이 페이지를 마우스 · 키보드로 밟고 판정한다.
//
// `?theme=<light|dark>` 의 테마로 그린다. 놓는 것(모두 앱의 것 그대로 — 대역은 글자뿐이다):
// - 창 왼쪽 가장자리의 세로 바 단추(툴 윈도우 바 꼴 — 툴팁은 오른쪽), 오른쪽 위 · 아래 모서리의 아이콘 단추
// - 가운데 줄: 단축키가 있는 단추 · 바로 옆 단추 · 꺼진 단추 · Radix `DropdownMenu` 의 ⋮ · 끌기를 받는(pointer capture) 단추
// - 검색 팝업(`SearchPopup` — Radix Dialog)과 그 안의 토글
// - CodeMirror: 자동완성 목록과, 거터에 `setTooltip` 으로 단 단추
// - DB 탐색기 행 꼴의 인증서 오류(`TlsProblemHelp compact`) 둘 — 좁은 것과, 양옆에 툴팁 자리가 없는 넓은 것(긴 드라이버 글)
// - 툴팁 글이 80줄인 단추, 테마 전환기(`ThemeSwitcher`)
// 그린 뒤 제목이 `ready` 이고, 토큰 색은 `window.__tooltipTokens` 에 둔다.
//
// 만들기: `pnpm --filter @pitwall/desktop exec vite build perf/tooltip-check --config perf/tooltip-check/vite.config.ts --outDir <폴더>
// --emptyOutDir --base ./`. 그 폴더를 `127.0.0.1` 정적 서버로 열고 drive.cjs 에 `index.html` 주소를 넘긴다. 이 검사는 `mise run test`
// 에 들지 않는다 — 저장소에 브라우저 · playwright 의존성이 없다. 툴팁의 모양 · 자리 · 여닫는 규칙을 고쳤으면 돌린다.

import "../bench.css";

import { autocompletion, startCompletion } from "@codemirror/autocomplete";
import { RangeSet } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";
import { LocalizationProvider } from "@fluent/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { dbConnectionStrings } from "../../src/db/connection/strings";
import { TlsProblemHelp } from "../../src/db/connection/tls-problem";
import { bundledLocalization, bundledTranslator } from "../../src/i18n/testing";
import { createThemeStore } from "../../src/theme/theme-store";
import { ThemeStoreProvider, ThemeSwitcher } from "../../src/theme/theme-switcher";
import { applyTokens, parseTheme, tokenCssVar } from "../../src/theme/tokens";
import { Button } from "../../src/ui/button";
import { SearchPopup } from "../../src/ui/search-popup";
import { Tooltip } from "../../src/ui/tooltip";
import { installTooltips, setTooltip } from "../../src/ui/tooltip-dom";

declare global {
  interface Window {
    __tooltipTokens?: Record<string, string>;
    __editor?: EditorView;
  }
}

const theme = parseTheme(defaultTheme);
const appearance = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
const themeStore = createThemeStore({
  system: { current: () => appearance, subscribe: () => () => {} },
  storage: { read: () => appearance, write() {} },
  theme,
  apply: (t, a) => applyTokens(document.documentElement.style, t.variants[a]!),
});
installTooltips();

/** 토큰의 계산된 색(그 변수를 배경으로 둔 상자). */
function tokenColor(token: string): string {
  const box = document.createElement("div");
  box.style.background = `var(${tokenCssVar(token)})`;
  document.body.append(box);
  const color = getComputedStyle(box).backgroundColor;
  box.remove();
  return color;
}

function Menu() {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" aria-label="Options" data-check="menu">
          ⋮
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          className="min-w-[120px] rounded-md border border-ui-border bg-ui-panel py-1"
        >
          <DropdownMenu.Item data-check="menu-item" className="px-3">
            Move
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Popup() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="mini" data-check="open-popup" onClick={() => setOpen(true)}>
        popup
      </Button>
      <SearchPopup
        open={open}
        onOpenChange={setOpen}
        label="Search"
        title={
          <Tooltip label="Match case">
            <button type="button" tabIndex={0} data-check="popup-toggle">
              Aa
            </button>
          </Tooltip>
        }
        placeholder="search"
        empty="none"
      >
        {null}
      </SearchPopup>
    </>
  );
}

class RevertMarker extends GutterMarker {
  override toDOM() {
    const b = document.createElement("button");
    b.textContent = "↶";
    b.dataset["check"] = "gutter";
    b.setAttribute("aria-label", "Revert");
    setTooltip(b, "Revert");
    return b;
  }
}

function Editor() {
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = new EditorView({
      parent: parent.current!,
      doc: "al\nal\n",
      extensions: [
        gutter({ markers: () => RangeSet.of(new RevertMarker().range(0)) }),
        autocompletion({
          override: [
            (c) => ({ from: c.pos - 2, options: [{ label: "alpha" }, { label: "alto" }] }),
          ],
        }),
      ],
    });
    window.__editor = view;
    return () => view.destroy();
  }, []);
  return (
    <>
      <Button
        size="mini"
        data-check="complete"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const view = window.__editor!;
          view.focus();
          view.dispatch({ selection: { anchor: 2 } });
          startCompletion(view);
        }}
      >
        complete
      </Button>
      <div ref={parent} className="w-60 border border-ui-border" />
    </>
  );
}

const LONG_DETAIL = Array.from(
  { length: 8 },
  (_, i) => `the server certificate chain ends at an authority nobody here knows (${i + 1})`,
).join("; ");
const EIGHTY = Array.from({ length: 80 }, (_, i) => `line ${i + 1} of an error nobody cut`).join(
  "\n",
);

const T = dbConnectionStrings(bundledTranslator("ko")).tlsProblem;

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
        <Menu />
        <Button
          variant="ghost"
          size="icon"
          aria-label="Drag me"
          data-check="drag"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        >
          ✥
        </Button>
        <span data-check="blank" className="ml-8 inline-block h-6 w-24">
          blank
        </span>
        <Popup />
      </div>
      <div className="absolute top-60 left-40 flex items-start gap-2">
        <Editor />
      </div>
      <div className="absolute top-80 left-40 w-56 text-ui-sm" data-check="tls">
        <TlsProblemHelp
          compact
          failure={{ problem: "unknownIssuer", detail: "invalid peer certificate: UnknownIssuer" }}
          T={T}
          onEdit={() => {}}
        />
      </div>
      <div className="absolute top-8 left-10 w-[700px] text-ui-sm" data-check="wide">
        <TlsProblemHelp
          compact
          failure={{ problem: "other", detail: LONG_DETAIL }}
          T={T}
          onEdit={() => {}}
        />
      </div>
      <div className="absolute top-[250px] left-[600px]">
        <Button variant="ghost" size="icon" aria-label="Failed" tooltip={EIGHTY} data-check="long">
          ✖
        </Button>
      </div>
      <div className="absolute top-[400px] left-40">
        <ThemeSwitcher />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocalizationProvider l10n={bundledLocalization("ko")}>
      <ThemeStoreProvider store={themeStore}>
        <Page />
      </ThemeStoreProvider>
    </LocalizationProvider>
  </StrictMode>,
);

window.__tooltipTokens = {
  panel: tokenColor("ui.panelBackground"),
  border: tokenColor("ui.border"),
  foreground: tokenColor("ui.foreground"),
  muted: tokenColor("ui.mutedForeground"),
  active: tokenColor("ui.activeBackground"),
};
requestAnimationFrame(() => (document.title = "ready"));
