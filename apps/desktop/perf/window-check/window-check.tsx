// 에디터 탭의 새 창(src/layout/tab-windows.ts) 안에서 앱의 부품이 제대로 뜨고 움직이는지를 진짜 브라우저로 본다(docs/design/20-project-tabs.md 「에디터
// 탭의 새 창」). 창마다 문서와 클래스가 따로라는 것, 떠 있는 것의 자리, 가려진 페이지의 시계는 happy-dom 에 없다.
//
// 페이지는 도킹 영역과 앱의 공용 부품(메뉴 · 대화상자 · 팝업 · 툴팁 · 잠금)과 CodeMirror 만 그린다. 조작하고 재는 것은 drive.cjs 다. 만들고 도는 법은
// perf/dock-check/dock-check.tsx 머리 주석과 같고 폴더만 다르다. 새 창의 페이지(public/tab-window.html)를 서버의 뿌리에 함께 둔다.

import "../../src/window/install";
import "dockview-react/dist/styles/dockview.css";
import "../bench.css";

import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView, hoverTooltip } from "@codemirror/view";
import type { DockviewApi, IDockviewPanelHeaderProps, IDockviewPanelProps } from "dockview-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { EDITOR_PANEL, EDITOR_TAB_HEADER, openTab } from "../../src/editor/editor-tabs";
import { editorTooltips } from "../../src/editor/tooltip-layer";
import { BundledI18nProvider } from "../../src/i18n/i18n-provider";
import { SLOT_COMPONENT } from "../../src/layout/dock-groups";
import { DockView } from "../../src/layout/dock-view";
import * as layout from "../../src/layout/project-layout";
import { createTabWindows } from "../../src/layout/tab-windows";
import { documentThemeApplier } from "../../src/theme/adapters";
import { parseTheme } from "../../src/theme/tokens";
import { useArmed } from "../../src/ui/armed";
import { Button } from "../../src/ui/button";
import { ContextMenu, Menu, MenuItem, useContextMenu } from "../../src/ui/context-menu";
import { ConfirmDialog, Dialog } from "../../src/ui/dialog";
import { Popup } from "../../src/ui/popup";
import { installTooltips } from "../../src/ui/tooltip-dom";
import * as windows from "../../src/window/app-windows";
import { OverWindow } from "../../src/window/overlay-window";

const theme = parseTheme(defaultTheme);
const applyTheme = documentThemeApplier(document.documentElement);
applyTheme(theme, "light");
installTooltips();

const ran: string[] = [];
const views = new Map<string, EditorView>();
let ask: (what: string | undefined) => void = () => {};

const complete = (c: CompletionContext) => {
  const word = c.matchBefore(/\w+/);
  return word && { from: word.from, options: [{ label: "alphabet" }, { label: "alpine" }] };
};

function Content({ api }: IDockviewPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  const menu = useContextMenu();
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: Array.from({ length: 200 }, (_, i) => `line ${i} of ${api.id}`).join("\n"),
        extensions: [
          editorTooltips(),
          autocompletion({ override: [complete] }),
          hoverTooltip((_, pos) => ({
            pos,
            create: () => {
              const dom = document.createElement("div");
              dom.className = "hovered";
              dom.textContent = "hover";
              return { dom };
            },
          })),
          EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { overflow: "auto" } }),
        ],
      }),
    });
    views.set(api.title ?? "", view);
    return () => view.destroy();
  }, [api]);
  return (
    <div className="flex h-full flex-col bg-ui-panel text-ui-foreground">
      <div className="flex gap-2 p-1">
        <Button data-check="tooltip" data-tooltip="A longer tip" data-tooltip-side="bottom">
          tip
        </Button>
        <span className="flex-1" />
        <Menu trigger={<Button data-check="menu">menu</Button>}>
          <MenuItem onSelect={() => void ran.push("menu one")}>one</MenuItem>
          <MenuItem onSelect={() => void ran.push("menu two")}>two</MenuItem>
        </Menu>
      </div>
      <div
        className="min-h-0 flex-1"
        data-check="context"
        ref={host}
        onContextMenu={(e) => menu.open(e)}
      />
      <ContextMenu {...menu.menu} label="context">
        {["a", "b", "c", "d", "e"].map((name) => (
          <MenuItem key={name} onSelect={() => void ran.push(`context ${name}`)}>
            {`item ${name}`}
          </MenuItem>
        ))}
      </ContextMenu>
    </div>
  );
}

const Slot = () => <div className="h-full bg-editor-background" />;
const Tab = ({ api }: IDockviewPanelHeaderProps) => <span className="px-2">{api.title}</span>;
const SlotTab = () => <span data-slot-tab hidden />;

/** 승인 창과 같은 잠금(ui/armed.ts). */
function Locked({ onClose }: { onClose(): void }) {
  const body = useRef<HTMLDivElement>(null);
  const armed = useArmed(400, 0, undefined, body);
  return (
    <Dialog title="approve" onClose={onClose} testId="locked">
      <div ref={body}>
        <Button data-check="allow" disabled={!armed} onClick={() => void ran.push("allowed")}>
          allow
        </Button>
      </div>
    </Dialog>
  );
}

function Asked() {
  const [what, setWhat] = useState<string>();
  ask = setWhat;
  const close = () => setWhat(undefined);
  if (what === "dialog")
    return (
      <Dialog title="dialog" onClose={close} isDismissable testId="dialog">
        <input data-check="input" autoFocus />
      </Dialog>
    );
  if (what === "confirm")
    return (
      <ConfirmDialog
        danger
        title="delete"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        testId="confirm"
        onAnswer={(ok) => {
          ran.push(`confirm ${ok}`);
          close();
        }}
      />
    );
  if (what === "popup")
    return (
      <Popup label="popup" onClose={close}>
        <input data-check="popup-input" autoFocus />
      </Popup>
    );
  if (what === "over")
    return (
      <OverWindow>
        <div data-check="over" className="fixed inset-0 z-[2100]" />
      </OverWindow>
    );
  if (what === "locked") return <Locked onClose={close} />;
  return null;
}

function Page() {
  const root = useRef<HTMLDivElement>(null);
  const [api, setApi] = useState<DockviewApi>();
  const store = useMemo(() => {
    const items = new Map<string, string>();
    return {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    };
  }, []);
  useEffect(() => {
    if (!api) return;
    const raised: string[] = [];
    let opened = 0;
    const tabWindows = createTabWindows(api, {
      native: {
        beside: async (_from, size) => ({ left: 88, top: 138, ...size }),
        claim: async () => `popout-${++opened}`,
        close: async () => {},
        raise: async (w) => void raised.push(w),
        onClosing: () => () => {},
      },
      limitMs: 3000,
    });
    const docks = layout.trackDockLayout(api, root.current!);
    for (const path of ["/one", "/two"]) openTab(api, { path });
    Object.assign(window, {
      check: {
        api,
        tabWindows,
        windows,
        views,
        ran,
        raised,
        openTab,
        ask: (what: string) => ask(what),
        theme: (name: "light" | "dark") => applyTheme(theme, name),
      },
    });
    document.title = "done";
    return () => {
      docks.dispose();
      tabWindows.dispose();
    };
  }, [api]);
  return (
    <div className="flex h-screen w-screen">
      <DockView
        ref={root}
        className="min-w-0 flex-1"
        draggedTabs={(count) => `${count} tabs`}
        components={{ toolWindow: Slot, [EDITOR_PANEL]: Content, [SLOT_COMPONENT]: Slot }}
        tabComponents={{ [EDITOR_TAB_HEADER]: Tab, [SLOT_COMPONENT]: SlotTab }}
        onReady={({ api: ready }) => {
          layout.restoreLayout(ready, store);
          setApi(ready);
        }}
      />
      <Asked />
    </div>
  );
}

if (document.readyState !== "complete")
  await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
createRoot(document.getElementById("root")!).render(
  <BundledI18nProvider>
    <Page />
  </BundledI18nProvider>,
);
