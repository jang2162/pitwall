// 화면 검사의 장면. `open` 은 창을 연 뒤 그 화면까지 가는 길이다. 역할과 이름으로 찾아 옮기기 전 · 후의 빌드에 같은 길을 쓴다.

import { runAction } from "./browser.mjs";
import { APPROVAL, NOW, ROOT } from "./data.mjs";
import { gitAnswers } from "./git-data.mjs";
import { remoteAnswers } from "./remote-data.mjs";
import { runAnswers, STOPPED } from "./run-data.mjs";

const settle = (page, ms = 250) => page.waitForTimeout(ms);

async function project(page) {
  await page.getByRole("treeitem", { name: /README\.md/ }).waitFor();
}

/** 트리에서 파일 하나를 연다. */
async function openFile(page, folder, file) {
  await project(page);
  await page.getByRole("treeitem", { name: folder, exact: true }).dblclick();
  await page.getByRole("treeitem", { name: new RegExp(file.replace(".", "\\.")) }).dblclick();
  await page.locator(".cm-content").first().waitFor();
}

/** 커밋 툴 윈도우를 연다. */
async function commit(page) {
  await runAction(page, "toolWindow.commit");
  await page.locator("[data-commit-list]").waitFor();
  await settle(page, 200);
}

const withFile = (then) => async (page) => {
  await openFile(page, "src", "App.kt");
  await then?.(page);
};

const action = (id, wait) => async (page) => {
  await project(page);
  await runAction(page, id);
  await wait?.(page);
};

/** 설정 창의 묶음 하나. `text` 는 그 묶음이 다 읽힌 뒤에 보이는 글이다. */
const pane = (id, text) => async (page) => {
  await page.locator(`[data-settings-nav="${id}"]`).click();
  await page.locator(`[data-settings-pane="${id}"]`).getByText(text).first().waitFor();
};

const readme = (page) => page.getByRole("treeitem", { name: /README\.md/ });

/** 현황: 기다리는 요청 하나, 도는 실행 하나, 프로젝트마다의 git 요약. */
function overviewAnswers() {
  const git = (projectId, name, changes, ahead) => ({
    method: "git.overview",
    when: { projectId },
    result: {
      head: { kind: "branch", name, commit: null },
      changes,
      ahead,
      countedAt: NOW,
      unsupported: null,
    },
  });
  const request = {
    id: 1,
    projectId: "p2",
    machine: null,
    client: "claude-code 2.1",
    cli: false,
    tool: "run_start",
    tier: "exec",
    summary: "Run `E2E` (e2e)",
    timeoutSecs: 300,
    expiresAt: NOW + 291_000,
  };
  const run = {
    runId: "r1",
    projectId: "p1",
    name: "API 서버",
    kind: "process",
    state: "running",
    ready: null,
    byAgent: false,
    startedAt: NOW - 42 * 60_000,
  };
  return [
    git("p1", "feat/tax-table", 7, 2),
    git("p2", "main", 3, 0),
    {
      method: "mcp.waiting",
      chunks: [{ total: 1, elsewhere: 1, unheard: 1, requests: [request] }],
    },
    { method: "run.overview", chunks: [{ runs: [run], last: [] }] },
  ];
}

export const SCENES = {
  "welcome-projects": {
    kind: "welcome",
    overrides: overviewAnswers(),
    open: (p) => p.getByText("admin-console").last().waitFor(),
  },
  "welcome-empty": {
    kind: "welcome",
    overrides: [{ method: "project.list", result: [] }],
    open: (p) => settle(p, 500),
  },
  "welcome-remote": {
    kind: "welcome",
    overrides: remoteAnswers(),
    open: async (p) => {
      await p.getByRole("button", { name: "원격 호스트" }).click();
      const row = p.locator("[data-remote-host=mini]");
      await row.getByRole("button", { name: "기기", exact: false }).first().click();
      await p
        .getByRole("button", { name: /코드로/ })
        .first()
        .click();
      await settle(p, 300);
    },
  },
  "dialog-new-project": {
    kind: "welcome",
    open: async (p) => {
      await p.getByText("admin-console").last().waitFor();
      await runAction(p, "project.new");
      await p.getByRole("dialog").waitFor();
    },
  },
  "dialog-add-checkout": {
    kind: "welcome",
    overrides: remoteAnswers(),
    open: async (p) => {
      await p.getByRole("button", { name: "원격 호스트" }).click();
      await p
        .getByRole("button", { name: /체크아웃 추가/ })
        .first()
        .click();
      await p.getByTestId("add-checkout-dialog").waitFor();
    },
  },
  "dialog-trust": {
    kind: "project",
    overrides: [
      { method: "project.claimTrustPrompt", result: true },
      { method: "project.trust", result: { projectId: "p1", ownerId: "p1", state: "unasked" } },
    ],
    open: (p) => p.getByTestId("trust-dialog").waitFor(),
  },
  "project-empty-editor": { kind: "project", open: project },
  "project-main": { kind: "project", open: withFile() },
  "settings-global": { kind: "settings", open: pane("look", "테마") },
  "settings-global-mcp": { kind: "settings", open: pane("agentTools", "code_search") },
  "settings-global-connect": { kind: "settings", open: pane("agentConnect", "자동 등록") },
  "settings-global-tools": { kind: "settings", open: pane("tools", "rust-analyzer") },
  "settings-global-editor": { kind: "settings", open: pane("editor", "editor.font_size") },
  "settings-global-update": { kind: "settings", open: pane("update", "update.channel") },
  "settings-search": {
    kind: "settings",
    open: async (p) => {
      await p.getByText("rust-analyzer").first().waitFor({ state: "attached" });
      await p.getByRole("searchbox").first().fill("동기화");
      await p.getByRole("heading", { name: "설정 동기화" }).waitFor();
    },
  },
  "settings-project": {
    kind: "settings",
    open: pane("project", "설정을 변경할 프로젝트를 선택하세요"),
  },
  "settings-project-picked": {
    kind: "settings",
    open: async (p) => {
      await p.locator("[data-settings-nav=project]").click();
      await p.getByRole("option", { name: "billing-api" }).waitFor({ state: "attached" });
      await p.getByRole("combobox", { name: "프로젝트" }).selectOption("p1");
      // 같은 키가 전역 설정에도 그려져 있다.
      await p.locator("[data-settings-keys=project]").getByText("files.exclude").waitFor();
    },
  },
  "dialog-new-file": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await readme(p).click();
      await runAction(p, "fileTree.newFile");
      await p.getByRole("dialog").waitFor();
    },
  },
  "dialog-delete-file": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await readme(p).click();
      await runAction(p, "fileTree.delete");
      await p.getByRole("button", { name: "취소" }).waitFor();
    },
  },
  "dialog-db-connection": {
    kind: "project",
    open: action("db.connection.add", (p) =>
      p.getByRole("dialog").getByRole("tab", { name: "일반" }).waitFor(),
    ),
  },
  "dialog-db-connection-ssl": {
    kind: "project",
    open: action("db.connection.add", (p) =>
      p.getByRole("dialog").getByRole("tab", { name: "SSL" }).click(),
    ),
  },
  "dialog-run-config-editor": {
    kind: "project",
    open: action("run.editConfigs", (p) => p.getByRole("dialog").waitFor()),
  },
  "dialog-run-config-npm": {
    kind: "project",
    overrides: runAnswers(),
    open: async (p) => {
      await project(p);
      await p.getByTestId("run-picker").click();
      await p.locator("[cmdk-item]").filter({ hasText: "test" }).first().click();
      await runAction(p, "run.editConfigs");
      await p.getByRole("dialog").waitFor();
    },
  },
  "dialog-run-confirm": {
    kind: "project",
    overrides: runAnswers(),
    open: async (p) => {
      await project(p);
      await p.getByTestId("run-start").click();
      await p.getByTestId("run-confirm-dialog").waitFor();
    },
  },
  "dialog-breakpoints": {
    kind: "project",
    overrides: runAnswers(),
    open: action("debug.viewBreakpoints", (p) => p.getByTestId("breakpoint-list").waitFor()),
  },
  "dialog-breakpoint": {
    kind: "project",
    overrides: runAnswers(),
    open: withFile(async (p) => {
      await p.locator(".cm-debug-gutter .cm-gutterElement").nth(3).click({ button: "right" });
      await p.getByTestId("breakpoint-editor").waitFor();
    }),
  },
  "tw-run-tabs": {
    kind: "project",
    overrides: runAnswers(),
    open: action("toolWindow.run", (p) => p.getByTestId("run-tab").first().waitFor()),
  },
  "tw-debug-stopped": {
    kind: "project",
    overrides: runAnswers(),
    open: async (p) => {
      await withFile()(p);
      await settle(p, 300);
      // 처음 멈추면 앱이 디버그 툴 윈도우를 연다.
      await p.evaluate((e) => window.__emit("debug.stopped", e, "p1"), STOPPED);
      await p.locator("[data-debug-state=stopped]").waitFor();
    },
  },
  "tw-commit": {
    kind: "project",
    open: async (p) => {
      await withFile()(p);
      await commit(p);
    },
  },
  "tw-commit-filled": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await commit(p);
      await p.locator("[data-commit-path='src/App.kt']").click();
      await p
        .getByRole("textbox", { name: "커밋 메시지" })
        .fill("Split tax rules\n\n세율을 표로 뺀다.");
    },
  },
  // 배너 · 메시지 칸이 자리를 다 쓰는 가장 빡빡한 꼴이다(아래에 구조 창). 1280x800 에서도 파일 목록이 보여야 한다.
  "tw-commit-rebase": {
    kind: "project",
    overrides: gitAnswers({ operation: true }),
    open: async (p) => {
      await project(p);
      await commit(p);
      await p.locator("[data-testid=git-operation-banner]").waitFor();
    },
  },
  "tw-database": {
    kind: "project",
    open: action("toolWindow.database", (p) => p.getByText("billing (운영)").waitFor()),
  },
  "tw-git-log": { kind: "project", open: action("toolWindow.git") },
  "tw-run": { kind: "project", open: action("toolWindow.run") },
  "tw-debug": { kind: "project", open: action("toolWindow.debug") },
  "tw-problems": { kind: "project", open: action("toolWindow.problems") },
  "tw-structure": { kind: "project", open: action("toolWindow.structure") },
  "tw-notifications": { kind: "project", open: action("toolWindow.notifications") },
  "tw-agent": { kind: "project", open: action("toolWindow.agent") },
  "menu-file-tree": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await readme(p).click({ button: "right" });
      await p.getByRole("menu").waitFor();
    },
  },
  "menu-editor-tab": {
    kind: "project",
    open: withFile(async (p) => {
      await p.locator(".dv-tab", { hasText: "App.kt" }).click({ button: "right" });
      await p.getByRole("menu").waitFor();
    }),
  },
  "menu-project-tab": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await p.getByRole("tab", { name: /admin-console/ }).click({ button: "right" });
      await p.getByRole("menu").waitFor();
    },
  },
  "menu-tool-window": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await p.locator("[data-tool-window-header=project] button").first().click();
      await p.getByRole("menu").waitFor();
    },
  },
  "menu-db-explorer": {
    kind: "project",
    open: action("toolWindow.database", async (p) => {
      await p.getByText("billing (개발)").click({ button: "right" });
      await p.getByRole("menu").waitFor();
    }),
  },
  "menu-welcome": {
    kind: "welcome",
    open: async (p) => {
      await p.getByText("admin-console").last().click({ button: "right" });
      await p.getByRole("menu").waitFor();
    },
  },
  "git-log": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("toolWindow.git", async (p) => {
      await p
        .getByText("Round invoice totals")
        .first()
        .waitFor({ state: "attached" })
        .catch(() => {});
      await settle(p, 500);
    }),
  },
  "git-log-filter": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("toolWindow.git", async (p) => {
      await settle(p, 400);
      await p.getByRole("button", { name: "날짜" }).click();
      await p.getByRole("dialog", { name: "날짜" }).waitFor();
    }),
  },
  "git-history": {
    kind: "project",
    overrides: gitAnswers(),
    open: async (p) => {
      await openFile(p, "src", "TaxRules.kt");
      await runAction(p, "git.showFileHistory");
      await p.locator("[data-git-history-row]").first().waitFor();
    },
  },
  "git-branches": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("git.branches", (p) => p.locator("[data-git-popup]").waitFor()),
  },
  "dialog-git-push": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("git.push.open", (p) => p.getByText("Split tax rules").first().waitFor()),
  },
  "dialog-git-pull": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("git.pull.open", (p) => p.getByRole("dialog").waitFor()),
  },
  "dialog-git-conflicts": {
    kind: "project",
    overrides: gitAnswers({ operation: true }),
    open: action("git.resolveConflicts", (p) => p.getByText("diagram.png").waitFor()),
  },
  "dialog-git-abort": {
    kind: "project",
    overrides: gitAnswers({ operation: true }),
    open: action("git.abortOperation", (p) =>
      p.locator("[role=dialog], [role=alertdialog]").waitFor(),
    ),
  },
  "dialog-git-branch-name": {
    kind: "project",
    overrides: gitAnswers(),
    open: action("git.branches", async (p) => {
      await p.locator("[cmdk-item]").filter({ hasText: "새 브랜치" }).first().click();
      await p.locator("[data-testid=git-branch-dialog]").waitFor();
    }),
  },
  "dialog-git-askpass": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await p.evaluate(() =>
        window.__stream("git.prompts", {
          kind: "open",
          prompt: {
            promptId: 7,
            request: {
              kind: "askpass",
              text: "The authenticity of host 'mini (10.0.0.1)' can't be established.\nED25519 key fingerprint is SHA256:demo.\nAre you sure you want to continue connecting (yes/no/[fingerprint])?",
              hint: "secret",
            },
          },
        }),
      );
      await p.getByText("authenticity").waitFor();
    },
  },
  "dialog-mcp-approval": {
    kind: "project",
    open: async (p) => {
      await project(p);
      await p.evaluate((request) => window.__stream("mcp.approvals", { kind: "open", request }), {
        ...APPROVAL,
        expiresAt: NOW + 300_000,
      });
      await p.getByRole("button", { name: "거부" }).waitFor();
      // 허용 단추의 잠금이 풀린 모양을 찍는다.
      await settle(p, 1300);
    },
  },
  "dialog-goto-line": {
    kind: "project",
    open: withFile(async (p) => {
      await p.locator(".cm-content").first().click();
      await runAction(p, "editor.gotoLine");
      await p.getByRole("dialog").waitFor();
    }),
  },
  "dialog-unsaved": {
    kind: "project",
    open: withFile(async (p) => {
      await p.locator(".cm-content").first().click();
      await p.keyboard.type("x");
      await runAction(p, "editor.closeTab");
      await p.getByTestId("unsaved-dialog").waitFor();
    }),
  },
  toasts: {
    kind: "project",
    open: withFile(async (p) => {
      for (const [level, body] of [
        ["error", "disk full: /Users/demo/work/billing-api"],
        ["warning", "토픽 fs.changed"],
        ["info", undefined],
      ])
        await p.evaluate((n) => window.__emit("notification.show", n), {
          level,
          message: "notification-dropped-too-large",
          ...(body && { body }),
        });
      await settle(p, 500);
    }),
  },
  "db-console": {
    kind: "project",
    open: action("toolWindow.database", async (p) => {
      await p.getByText("billing (개발)").click({ button: "right" });
      await p.getByRole("menuitem", { name: "새 콘솔" }).click();
      await p.locator("[data-testid=db-console-bar]").waitFor();
    }),
  },
  "db-explorer-find": {
    kind: "project",
    open: action("toolWindow.database", async (p) => {
      await p.getByText("billing (개발)").click();
      await p.locator("[data-testid=db-explorer-find]").click();
      await p.locator("[data-testid=db-explorer-find-input]").fill("inv");
    }),
  },
  "popup-search-everywhere": { kind: "project", open: action("search.everywhere") },
  "popup-recent-files": {
    kind: "project",
    open: withFile((p) => runAction(p, "search.recentFiles")),
  },
  "popup-find-in-files": { kind: "project", open: action("search.findInFiles") },
  "popup-find-action": { kind: "project", open: action("action.find") },
  "editor-find-bar": {
    kind: "project",
    open: withFile(async (p) => {
      await p.locator(".cm-content").first().click();
      await p.keyboard.press("Meta+f");
    }),
  },
};

/** 다크로도 찍는 장면. */
export const DARK = [
  "welcome-projects",
  "project-main",
  "settings-global",
  "settings-project-picked",
  "dialog-db-connection",
  "dialog-delete-file",
  "dialog-new-file",
  "tw-commit",
  "menu-file-tree",
];

export { ROOT };
