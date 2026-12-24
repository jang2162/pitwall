// 키보드 포커스 표시의 실브라우저 검사(19-v1-plan V1-45, 10-ui 「접근성 · 기타」). happy-dom 은 CSS 를 계산하지 않고 `:focus-visible` 을 가리지
// 않아, 포커스가 실제로 보이는지(계산된 `outline` · `box-shadow`)와 툴바의 화살표 이동은 진짜 브라우저의 키 입력으로만 보인다.
//
// 이 페이지는 장면 하나를 그리기만 한다 — 키를 누르고 재는 것은 drive.cjs(Playwright 의 `page.keyboard`, OS 에 키를 보내지 않는다)다.
// `?scene=<이름>&theme=<light|dark>`, 이름은 아래 `SCENES`. 장면마다 앞 · 뒤에 단추(`#before` · `#after`)를 두어 Tab 으로 들어가고
// 나간다. 제목이 `done ok` 가 되면 그려진 것이다.
//
// - `tree` — 파일 트리(file-tree/file-tree.tsx `FileTree`). 목록 · 고른 행 · 오른쪽 클릭 메뉴
// - `scroll` — 같은 트리에 파일 80개. 고른 행이 목록을 스크롤시켜도 링이 목록 가장자리에 붙어 있는지(V1-45 리뷰 R1)
// - `commit` — 커밋 툴 윈도우의 목록(git/commit/commit-tool-window.tsx `CommitView`)
// - `db` — DB 탐색기(db/explorer/db-explorer.tsx `DbExplorerView`)
// - `filter` — 커밋 로그의 거르기 줄(git/log/filter-bar.tsx `FilterBar`, `role="toolbar"`). 고른 브랜치 · 켠 토글이 accent 글자다
// - `toolbar` — 프로젝트 툴바(layout/project-toolbar.tsx `ProjectToolbar`). 실행 단추 자리(`[data-toolbar-run]`)에는 run-picker 처럼
//   포털로 단추 셋을 그린다
// - `header` — 툴 윈도우 하나(layout/project-window.tsx `ToolWindow` — 포커스 뿌리 · 머리 · 내용). dockview 그룹에 두고 dock 처럼
//   탭 줄을 감춘다. 내용은 자리 표시(`search` — 내용 컴포넌트가 없는 툴 윈도우)다. 포커스 뿌리의 링이 머리까지 두르는지(V1-46)
//
// 만들기: `pnpm --filter @pitwall/desktop exec vite build perf/focus-check --config perf/focus-check/vite.config.ts --outDir <폴더>
// --emptyOutDir --base ./`(키맵 제공자 대역이 든 설정). 그 폴더를 `127.0.0.1` 정적 서버로 열고 drive.cjs 로 돈다(그 파일 머리 주석).
// `mise run test` 에 들지 않는다 — 저장소에 브라우저 · playwright 의존성이 없다. 포커스 링 · 목록 · 툴바 키 이동을 고쳤으면 돌린다.
//
// 보지 않는 것: Host 가 있어야 그려지는 툴 윈도우(문제 · 검색 결과 · 구조 · 에이전트 활동)의 내용은 여기에 없다 — 같은 링
// 상수(ui/focus-ring.ts)를 쓰는지는 그 시험(happy-dom)이 본다. `header` 장면은 진짜 칸(grid 뼈대의 칸 그룹 · 접힘)이 아니라 가운데
// 그룹 하나에 둔다 — 칸의 머리 감추기 · 접힘은 project-layout.test.ts · tool-window-bar-window.test.tsx 가 본다.

import "../bench.css";

import { LocalizationProvider } from "@fluent/react";
import type { FsEntry, GitRefs, GitStatusEntry, ObjectInfo } from "@pitwall/rpc-client";
import { ActionRegistry } from "@pitwall/keymap";
import { createMemoryTransportPair, RpcClient } from "@pitwall/rpc-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DockviewReact, themeLight } from "dockview-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";

import defaultTheme from "../../../../extensions/theme-default/themes/default.json";
import { DbExplorerView } from "../../src/db/explorer/db-explorer";
import { ExplorerModel } from "../../src/db/explorer/explorer-model";
import { FileTree } from "../../src/file-tree/file-tree";
import { FileTreeModel } from "../../src/file-tree/tree-model";
import { windowBranch } from "../../src/git/branch-state";
import { createCommitOps } from "../../src/git/commit/commit-ops";
import { commitFeature } from "../../src/git/commit/commit-state";
import { CommitView } from "../../src/git/commit/commit-tool-window";
import { gitCommitStrings } from "../../src/git/commit/strings";
import { windowGitStatus } from "../../src/git/git-status";
import { FilterBar } from "../../src/git/log/filter-bar";
import { EMPTY_QUERY, type LogQuery } from "../../src/git/log/log-model";
import { gitLogStrings } from "../../src/git/log/strings";
import { bundledLocalization, bundledTranslator } from "../../src/i18n/testing";
import { ProjectToolbar, TOOLBAR_ACTIONS } from "../../src/layout/project-toolbar";
import { ToolWindow } from "../../src/layout/project-window";
import { HostConnectionProvider } from "../../src/rpc/host";
import { documentThemeApplier } from "../../src/theme/adapters";
import { parseTheme } from "../../src/theme/tokens";
import { Button } from "../../src/ui/button";
import { stubRegistry } from "./keymap-stub";

const theme = parseTheme(defaultTheme);
const params = new URLSearchParams(location.search);
const appearance = params.get("theme") === "dark" ? "dark" : "light";
documentThemeApplier(document.documentElement)(theme, appearance);
document.documentElement.style.colorScheme = appearance;
document.body.style.background = "var(--pw-ui-background)";
document.body.style.color = "var(--pw-ui-foreground)";

const l10n = bundledLocalization("ko");

function fsEntry(name: string, kind: "file" | "dir"): FsEntry {
  return { name, kind, target: null, outside: false, size: 0, mtimeMs: null, ignored: false };
}

/** JSON-RPC 를 메모리 transport 로 답하는 가짜 Host. */
function fakeHost(answer: (method: string, params: Record<string, unknown>) => unknown): RpcClient {
  const [clientSide, serverSide] = createMemoryTransportPair();
  serverSide.onMessage((text) => {
    const m = JSON.parse(text) as { id: number; method: string; params: Record<string, unknown> };
    let reply: object;
    try {
      reply = { jsonrpc: "2.0", id: m.id, result: answer(m.method, m.params) };
    } catch (e) {
      reply = { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: String(e) } };
    }
    serverSide.send(JSON.stringify(reply));
  });
  return new RpcClient(clientSide);
}

/** 장면 앞 · 뒤의 단추. Tab 으로 장면에 들어가고 나가는 자리다. */
function Frame({ children, width = 420 }: { children: ReactNode; width?: number }) {
  return (
    <div className="flex flex-col gap-2 p-3 text-ui-base">
      <Button id="before" className="self-start">
        before
      </Button>
      <div
        data-scene=""
        className="flex h-[320px] flex-col border border-ui-border bg-ui-panel"
        style={{ width }}
      >
        {children}
      </div>
      <Button id="after" className="self-start">
        after
      </Button>
    </div>
  );
}

async function treeScene(many = false): Promise<ReactNode> {
  const files = many
    ? Array.from({ length: 80 }, (_, i) => fsEntry(`file-${String(i).padStart(2, "0")}.rs`, "file"))
    : [fsEntry("main.rs", "file"), fsEntry("lib.rs", "file"), fsEntry("util.rs", "file")];
  const model = new FileTreeModel({
    list: async (path) => ({
      path,
      entries:
        path === "/p"
          ? [fsEntry("src", "dir"), fsEntry("docs", "dir"), fsEntry("README.md", "file")]
          : files,
    }),
    dimmed: async (paths) => paths.map(() => false),
  });
  await model.setRoot("/p");
  await model.expand("/p/src");
  return (
    <Frame>
      <FileTree model={model} handlers={{ open() {}, copy() {} }} platform="mac" />
    </Frame>
  );
}

function commitScene(): ReactNode {
  const entries: GitStatusEntry[] = ["src/main.rs", "src/lib.rs", "README.md", "docs/a.md"].map(
    (path, i) => ({
      path,
      origPath: null,
      staged: i === 0 ? "modified" : null,
      unstaged: i === 0 ? null : "modified",
      conflict: null,
    }),
  );
  windowGitStatus().apply({ workTree: "/p", entries, unsupported: null });
  const strings = gitCommitStrings(bundledTranslator("ko"));
  const ops = createCommitOps({
    client: () => undefined,
    projectId: "p",
    worktree: () => undefined,
    confirm: async () => false,
    askName: async () => undefined,
    notify: () => {},
    strings: () => strings,
  });
  commitFeature.setState({
    current: {
      ops: {
        ...ops,
        stashList: async () => undefined,
        template: async () => ({ template: undefined, commentChar: "#" }),
      },
      registry: new ActionRegistry(),
      strings: () => strings,
      notify: () => {},
      history: () => [],
      remember: () => {},
      hasStaged: () => true,
    },
  });
  return (
    <Frame width={480}>
      <CommitView />
    </Frame>
  );
}

function dbScene(): ReactNode {
  const tables: ObjectInfo[] = ["users", "orders", "items"].map((name) => ({
    name,
    kind: "table",
    comment: null,
  }));
  const client = fakeHost((method, p) => {
    switch (method) {
      case "db.connection.list":
        return {
          connections: [
            {
              id: "pg",
              config: { name: "app-pg", driver: "postgres", host: "localhost", database: "app" },
              layers: [],
              readOnly: false,
              state: { kind: "ready" },
            },
          ],
          problem: null,
          stateProblem: null,
          trusted: true,
        };
      case "db.schema.databases":
        return { items: [{ name: "app" }], nextCursor: null };
      case "db.schema.schemas":
        return { items: [{ name: "public" }], nextCursor: null };
      case "db.schema.objects":
        return { items: p.kind === "table" ? tables : [], nextCursor: null };
      default:
        throw new Error(`unexpected ${method}`);
    }
  });
  const model = new ExplorerModel({ calls: client, projectId: "p" });
  void model.reloadList();
  return (
    <Frame>
      <DbExplorerView
        model={model}
        registry={new ActionRegistry()}
        ops={{
          copy: async () => {},
          confirm: async () => false,
          notify: () => {},
          openDdl: () => {},
        }}
      />
    </Frame>
  );
}

const REFS: GitRefs = {
  workTree: "/p",
  head: { kind: "branch", name: "main", commit: "0123456789abcdef" },
  branches: [
    {
      name: "main",
      refName: "refs/heads/main",
      commit: "0123456789abcdef",
      head: true,
      upstream: null,
    },
  ],
  remoteBranches: [],
  tags: [],
  unsupported: null,
  broken: [],
};

function FilterScene() {
  // 고른 브랜치 · 켠 정규식 토글 — 그 둘이 accent 글자로 그려진다(5번의 대비를 재는 자리).
  const [query, setQuery] = useState<LogQuery>({
    ...EMPTY_QUERY,
    refs: ["refs/heads/main"],
    regex: true,
    text: "ab",
  });
  return (
    <Frame width={640}>
      <FilterBar
        query={query}
        onChange={setQuery}
        refs={REFS}
        strings={gitLogStrings(bundledTranslator("ko")).filter}
      />
    </Frame>
  );
}

/** run-picker 처럼 툴바의 실행 자리에 포털로 단추를 그린다. */
function RunSlot() {
  const [slot, setSlot] = useState<Element | null>(null);
  if (slot === null) {
    queueMicrotask(() => setSlot(document.querySelector("[data-toolbar-run]")));
    return null;
  }
  return createPortal(
    <>
      <Button variant="ghost" data-run="picker">
        app ▾
      </Button>
      <Button variant="ghost" data-run="run" aria-label="run">
        ▶
      </Button>
      <Button variant="ghost" data-run="stop" aria-label="stop" disabled>
        ■
      </Button>
    </>,
    slot,
  );
}

function toolbarScene(): ReactNode {
  for (const [key, id] of Object.entries(TOOLBAR_ACTIONS))
    stubRegistry.register({ id, label: key, run: () => {} });
  windowBranch().set({ refs: REFS, operation: null });
  const client = fakeHost((method) => {
    if (method === "project.get") return { id: "p", name: "pitwall" };
    throw new Error(`unexpected ${method}`);
  });
  const queries = new QueryClient();
  return (
    <QueryClientProvider client={queries}>
      <HostConnectionProvider connection={{ target: { hostId: "local" }, key: "local", client }}>
        <div className="flex flex-col gap-2 p-3">
          <Button id="before" className="self-start">
            before
          </Button>
          <header
            data-scene=""
            className="flex h-[34px] items-center border-b border-ui-border bg-ui-toolbar px-2"
            style={{ width: 900 }}
          >
            <ProjectToolbar />
            <RunSlot />
          </header>
          <Button id="after" className="self-start">
            after
          </Button>
        </div>
      </HostConnectionProvider>
    </QueryClientProvider>
  );
}

function headerScene(): ReactNode {
  return (
    <Frame>
      <DockviewReact
        className="min-h-0 flex-1"
        theme={themeLight}
        components={{ toolWindow: ToolWindow }}
        onReady={({ api }) => {
          const panel = api.addPanel({ id: "search", component: "toolWindow" });
          // dock 처럼 dockview 탭 줄을 감춘다(project-layout.ts `applyDockChrome`) — 그룹 맨 위가 툴 윈도우 머리다.
          panel.group.header.hidden = true;
        }}
      />
    </Frame>
  );
}

const SCENES: Record<string, () => ReactNode | Promise<ReactNode>> = {
  tree: () => treeScene(),
  scroll: () => treeScene(true),
  commit: commitScene,
  db: dbScene,
  filter: () => <FilterScene />,
  toolbar: toolbarScene,
  header: headerScene,
};

async function main() {
  const name = params.get("scene") ?? "tree";
  const scene = SCENES[name];
  if (!scene) throw new Error(`unknown scene ${name}`);
  const body = await scene();
  // StrictMode 로 그리지 않는다 — 장면은 앱이 아니고, 두 번 붙였다 떼면 포털 자리 찾기가 한 번 더 돈다.
  createRoot(document.getElementById("root")!).render(
    <LocalizationProvider l10n={l10n}>{body}</LocalizationProvider>,
  );
  await new Promise((r) => setTimeout(r, 600));
  document.title = "done ok";
}

main().catch((e: unknown) => {
  console.error(e);
  document.title = "done FAIL";
});
