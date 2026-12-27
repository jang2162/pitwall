// 프로젝트 창의 툴바(10-ui 「S4. 프로젝트 창 (메인)」 의 「타이틀바/툴바」 행, 19-v1-plan V1-39). macOS 는 overlay 타이틀바 자리(신호등 오른쪽), Win/Linux 는
// 네이티브 타이틀바 아래 한 줄이다(styles.css `.titlebar`). 그림의 차례대로:
//
//   프로젝트 이름 ▾ │ ⎇ 브랜치 ▾ │ ⌕ 검색 │ ▶ 구성 ▾ ▶ 🐞 ■ │ ↗
//
// - 단추는 새 동작을 갖지 않는다 — 키맵 레지스트리의 액션을 부른다(`project.switcher` · `git.branches` · `search.everywhere` ·
//   `openWith.popup`). 액션이 이 창에 없거나 꺼져 있으면 단추도 꺼진다. 이름은 그 액션의 이름, 툴팁은 이름과 단축키다.
// - 실행 선택기 · 실행 · 디버그 · 중지는 run/run-picker.tsx 가 `[data-toolbar-run]` 자리에 그린다(M6-07). 그 단추는 실행 액션과
//   같은 띄우기 함수를 부른다.
// - 빈자리는 창을 끄는 손잡이다(`data-tauri-drag-region` — 그 요소를 직접 누를 때만 끈다). 단추는 그 속성을 달지 않아, 단추를 누르면
//   창이 끌리지 않는다(Tauri 의 drag.js 는 손잡이가 아닌 단추를 만나면 끌기를 멈춘다).

import { ChevronDown, ExternalLink, GitBranch, Search } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { useWindowProject } from "../checkout/checkout-hosts";
import { useBranch } from "../git/branch-state";
import { headName } from "../git/branch-status";
import { useKeymap, useRegistryVersion } from "../keymap/keymap-provider";
import type { KeymapNative } from "../keymap/native";
import { projectIdFromQuery } from "../project-open";
import { useRpcQuery } from "../rpc/host";
import { Button } from "../ui/button";
import { Tooltip } from "../ui/tooltip";
import { rovingToolbarRef } from "../ui/toolbar-keys";
import { ActiveMachineMark } from "./project-window";
import { useProjectStrings } from "./strings";

/** 툴바 단추가 부르는 액션. 시험이 이 id 들로 단추를 찾는다(`data-toolbar-action`). */
export const TOOLBAR_ACTIONS = {
  project: "project.switcher",
  branch: "git.branches",
  search: "search.everywhere",
  openWith: "openWith.popup",
} as const;

/** 검색 필드 모양(`field`). 단추가 아니라 글 칸처럼 보여야 해서 공용 단추의 변형을 쓰지 않는다. */
const SEARCH_FIELD =
  "flex h-[var(--app-size-search)] w-full max-w-[360px] min-w-[120px] items-center gap-1.5 rounded border border-ui-border bg-ui-background px-2 text-ui-muted-foreground hover:bg-ui-hover focus-visible:outline-1 focus-visible:outline-ui-accent";

/**
 * 액션 하나를 부르는 단추. 이름 · 툴팁(이름과 첫 단축키, ui/tooltip-dom.ts)은 그 액션에서 읽는다. 단추가 글을 보이면(`text` — 프로젝트 · 브랜치 이름,
 * 검색 필드의 「검색」) 접근 이름을 「<액션 이름>: <글>」 로 둔다 — `aria-label` 이 안쪽 글을 덮으므로, 보이는 글이 접근 이름에 들어야
 * 화면 낭독기가 그 이름을 읽고 음성 제어가 보이는 글로 단추를 집는다(WCAG 2.5.3). 툴팁도 같은 글이라 줄여 보인 이름 전체가 거기 있다.
 * 모양은 공용 단추의 ghost(ui/button.tsx), 검색 필드만 `field` 로 글 칸 모양이다.
 */
function ActionButton({
  action,
  text,
  field = false,
  className,
  children,
  testId,
}: {
  action: string;
  text?: string;
  field?: boolean;
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  const { registry, shortcuts } = useKeymap();
  useRegistryVersion(registry);
  const registered = registry.get(action);
  const label = registered?.label ?? action;
  const name = text ? `${label}: ${text}` : label;
  const key = shortcuts(action)[0]?.text;
  const props = {
    "data-toolbar-action": action,
    "data-testid": testId,
    "aria-label": name,
    disabled: registered === undefined || !registry.isEnabled(action),
    onClick: () => registry.run(action),
  };
  return field ? (
    <Tooltip label={name} shortcut={key}>
      <button type="button" {...props} className={SEARCH_FIELD}>
        {children}
      </button>
    </Tooltip>
  ) : (
    <Button variant="ghost" {...props} tooltip={name} shortcut={key} className={className}>
      {children}
    </Button>
  );
}

/** 이름이 바뀌면 OS 제목도 바꾼다. */
function TitleName({
  name,
  setWindowTitle,
}: {
  name: string;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  useEffect(() => {
    if (name === "" || !setWindowTitle) return;
    setWindowTitle(name).catch((e: unknown) =>
      console.warn("[window] could not set the window title", e),
    );
  }, [name, setWindowTitle]);
  return null;
}

/** 프로젝트 단추. 이름이 길면 줄여 보이고 전체는 툴팁 · 접근 이름에 있다. 읽기 전에는 비운다. */
function NamedProjectButton({
  name,
  setWindowTitle,
}: {
  name: string | undefined;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  return (
    <ActionButton action={TOOLBAR_ACTIONS.project} text={name} className="font-semibold">
      {name !== undefined && <TitleName name={name} setWindowTitle={setWindowTitle} />}
      <span data-testid="toolbar-project" className="max-w-[240px] truncate">
        {name ?? ""}
      </span>
      <ChevronDown size={12} aria-hidden className="flex-none text-ui-muted-foreground" />
    </ActionButton>
  );
}

function ProjectNameButton({
  id,
  setWindowTitle,
}: {
  id: string;
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  const name = useRpcQuery("project.get", { id }).data?.name;
  return <NamedProjectButton name={name} setWindowTitle={setWindowTitle} />;
}

/** 이 프로젝트 탭의 이름(묶음이면 묶음 이름). 읽기 전에는 없다. */
export function useProjectName(): string | undefined {
  const windowId = projectIdFromQuery(window.location.search);
  const { bundleWindow, bundle } = useWindowProject(windowId);
  const project = useRpcQuery("project.get", { id: windowId ?? "" }, { enabled: !bundleWindow });
  return bundle?.name ?? (bundleWindow ? undefined : project.data?.name);
}

/**
 * 프로젝트 이름(묶음 창이면 묶음 이름) ▾ — 누르면 프로젝트 스위처. 이름은 OS 창 제목과 같다(src-tauri/src/windows.rs
 * `open_project_as`) — 이름이 바뀌면(`bundle.update` · `project.update` — `project.changed` 로 다시 읽는다) OS 제목도 따라 바꾼다
 * (19-v1-plan V1-06).
 */
function ProjectButton({ setWindowTitle }: { setWindowTitle?: KeymapNative["setWindowTitle"] }) {
  const windowId = projectIdFromQuery(window.location.search);
  // 묶음 창(`project-b-…`)은 묶음 이름이다 — 묶음 id 는 Host 의 프로젝트가 아니다(18-m7-plan M7-11b). 로컬 프로젝트 id 창도 그
  // 프로젝트가 행 있는 묶음의 멤버면 그 묶음 이름이다(창은 묶음마다 하나 — launch.rs `window_id_for`).
  const { bundleWindow, bundle } = useWindowProject(windowId);
  if (bundle) return <NamedProjectButton name={bundle.name} setWindowTitle={setWindowTitle} />;
  if (bundleWindow) return <NamedProjectButton name={undefined} />;
  return <ProjectNameButton id={windowId ?? ""} setWindowTitle={setWindowTitle} />;
}

/** `⎇ 브랜치 ▾` — 누르면 브랜치 팝업. 저장소가 없거나 아직 읽지 않았으면 그리지 않는다(상태바의 브랜치 항목과 같은 판정). */
function BranchButton() {
  const { refs } = useBranch();
  if (!refs || refs.workTree === null || refs.unsupported) return null;
  const name = headName(refs) ?? "";
  return (
    <ActionButton action={TOOLBAR_ACTIONS.branch} text={name}>
      <GitBranch size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
      <span data-testid="toolbar-branch" className="max-w-[180px] truncate">
        {name}
      </span>
      <ChevronDown size={12} aria-hidden className="flex-none text-ui-muted-foreground" />
    </ActionButton>
  );
}

/** 검색 필드 모양의 단추 — 누르면 Search Everywhere(글을 받지 않는다). */
function SearchButton() {
  const T = useProjectStrings().toolbar;
  const key = useKeymap().shortcuts(TOOLBAR_ACTIONS.search)[0]?.text;
  return (
    <ActionButton action={TOOLBAR_ACTIONS.search} text={T.search} field>
      <Search size={12} aria-hidden className="flex-none" />
      <span className="flex-1 truncate text-left">{T.search}</span>
      {key && <span className="flex-none text-ui-xs">{key}</span>}
    </ActionButton>
  );
}

/**
 * 프로젝트 창의 툴바 줄. App.tsx 의 `<header class="titlebar">` 안에 그린다. 실행 단추 자리(`[data-toolbar-run]`)는 run-picker 가
 * 처음 그릴 때 찾으므로 늘 그린다.
 */
export function ProjectToolbar({
  setWindowTitle,
}: {
  setWindowTitle?: KeymapNative["setWindowTitle"];
}) {
  const T = useProjectStrings().toolbar;
  return (
    <div
      // ← / → 로 단추 사이를 옮긴다 — Tab 은 툴바에 한 번(ui/toolbar-keys.ts). 실행 자리에 포털로 그린 단추도 든다.
      ref={rovingToolbarRef}
      role="toolbar"
      aria-label={T.label}
      data-tauri-drag-region
      className="pw-toolbar flex h-full min-w-0 flex-1 items-center gap-1 font-normal"
    >
      <div data-tauri-drag-region className="flex min-w-0 flex-none items-center gap-1">
        <ProjectButton setWindowTitle={setWindowTitle} />
        {/* 활성 체크아웃이 다른 머신이면 그 머신 이름을 글로 단다(18-m7-plan M7-11 ③). */}
        <ActiveMachineMark />
        <BranchButton />
      </div>
      <div data-tauri-drag-region className="flex min-w-0 flex-1 justify-center px-2">
        <SearchButton />
      </div>
      <div data-tauri-drag-region className="flex flex-none items-center gap-1">
        <div data-toolbar-run data-tauri-drag-region className="flex items-center" />
        <ActionButton action={TOOLBAR_ACTIONS.openWith} testId="toolbar-open-with">
          <ExternalLink size={13} aria-hidden />
        </ActionButton>
      </div>
    </div>
  );
}
