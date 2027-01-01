// 프로젝트 창 뼈대의 실브라우저 검사(10-ui 「S4. 프로젝트 창 (메인)」, src/layout/project-layout.ts 머리 주석). happy-dom 은 레이아웃을 하지
// 않고 Tab 차례 · 접근성 트리 · 브라우저의 끌기가 없어, 사람이 하는 조작 뒤에 칸이 제 크기 · 제자리에 있고 접힌 칸에 포커스가 들지
// 않는지는 진짜 브라우저로만 보인다.
//
// 이 페이지는 앱의 레이아웃 코드(project-layout.ts · dock-groups.ts · editor/editor-tabs.ts)와 CSS 로 도킹 영역만 그린다. 툴 윈도우와
// 에디터의 내용은 단추 하나(`btn-<패널 id>`)다. 조작하고 재는 것은 drive.cjs 다 — `window.dock` 으로 앱의 함수를 부른다. 레이아웃은
// sessionStorage 에 저장해 새로 고치면 저장본으로 연다. 제목이 `done` 이 되면 그려진 것이다.
//
// 만들기: `pnpm --filter @pitwall/desktop exec vite build perf/dock-check --config vite.config.ts --outDir <폴더> --emptyOutDir --base ./`.
// 그 폴더를 `127.0.0.1` 정적 서버로 열고 drive.cjs 로 돈다(그 파일 머리 주석). `mise run test` 에 들지 않는다 — 저장소에 브라우저 ·
// playwright 의존성이 없다. 칸 · 에디터 그룹의 배치를 고치거나 dockview 판을 올렸으면 돌린다.
//
// 보지 않는 것: 툴 윈도우 바와 그 끌기(tool-window-bar-window.test.tsx), 실제 툴 윈도우 내용.

import "dockview-react/dist/styles/dockview.css";
import "../bench.css";

import {
  type DockviewApi,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { EDITOR_PANEL, EDITOR_TAB_HEADER, openTab, splitRight } from "../../src/editor/editor-tabs";
import { SLOT_COMPONENT } from "../../src/layout/dock-groups";
import { DockView } from "../../src/layout/dock-view";
import * as layout from "../../src/layout/project-layout";
import { openDocks } from "../../src/test-support/open-docks";
import { createTabWindows } from "../../src/layout/tab-windows";
import { documentThemeApplier } from "../../src/theme/adapters";
import { parseTheme } from "../../src/theme/tokens";

// 앱의 웹뷰처럼 HTML5 끌기를 막는다 — Tauri 의 드래그 드롭 처리기가 가져가 페이지에 오지 않는다(src/layout/dock-drag.ts). 막지 않으면
// 앱에서 움직이지 않는 끌기가 여기서는 통과한다.
for (const type of ["dragenter", "dragover", "dragleave", "drop"])
  window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);

documentThemeApplier(document.documentElement)(parseTheme(defaultTheme), "light");

function Content({ api }: IDockviewPanelProps) {
  return (
    <div className="flex h-full items-center justify-center bg-ui-panel text-ui-foreground">
      <button type="button" id={`btn-${api.id}`}>
        {api.id}
      </button>
    </div>
  );
}

function Slot({ api }: IDockviewPanelProps) {
  return <div className="h-full bg-editor-background">{api.id === "slot:editor" && "empty"}</div>;
}

const Tab = ({ api }: IDockviewPanelHeaderProps) => <span className="px-2">{api.title}</span>;
const SlotTab = () => <span data-slot-tab hidden />;

function Page() {
  const root = useRef<HTMLDivElement>(null);
  const [api, setApi] = useState<DockviewApi>();
  useEffect(() => {
    if (!api) return;
    const titles = Object.fromEntries(layout.PANELS.map((p) => [p.id, p.id]));
    const all = [
      layout.applyPanelTitles(api, titles),
      layout.persistLayout(api, sessionStorage),
      layout.trackHiddenPanels(api),
      layout.trackDockLayout(api, root.current!),
      layout.guardDockDrops(api),
    ];
    // 새 창(popout)의 네이티브 쪽은 부른 것만 적는다.
    const closed: string[] = [];
    let opened = 0;
    const tabWindows = createTabWindows(api, {
      native: {
        beside: async (_from, size) => ({ left: 88, top: 138, ...size }),
        claim: async () => `popout-${++opened}`,
        close: async (w) => void closed.push(w),
        raise: async () => {},
        onClosing: () => () => {},
      },
      limitMs: 3000,
    });
    all.push(tabWindows);
    Object.assign((window as unknown as { dock: object }).dock, { tabWindows, closed });
    document.title = "done";
    return () => all.forEach((d) => d.dispose());
  }, [api]);
  return (
    <div className="flex h-screen w-screen">
      <DockView
        ref={root}
        className="min-w-0 flex-1"
        draggedTabs={(count) => `${count} tabs`}
        components={{ toolWindow: Content, [EDITOR_PANEL]: Content, [SLOT_COMPONENT]: Slot }}
        tabComponents={{ [EDITOR_TAB_HEADER]: Tab, [SLOT_COMPONENT]: SlotTab }}
        onReady={({ api: ready }) => {
          const opened = layout.restoreLayout(ready, sessionStorage);
          // 새 프로젝트는 프로젝트 창만 연다. 여기서는 네 칸이 다 열리고 하단이 200 px 인 배치를 본다(drive.cjs 의 `DEFAULT`).
          if (opened === "default") {
            openDocks(ready);
            for (let i = 0; i < 3; i++) layout.resizeToolWindow(ready, "run", "down");
          }
          Object.assign(window, { dock: { ...layout, api: ready, opened, openTab, splitRight } });
          setApi(ready);
        }}
      />
    </div>
  );
}

// 스타일시트가 오기 전에 그리면 도킹 영역의 높이가 아직 없어 기본 배치가 그 크기에 맞춰진다.
if (document.readyState !== "complete")
  await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
createRoot(document.getElementById("root")!).render(<Page />);
