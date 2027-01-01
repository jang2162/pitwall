// 설정 창의 왼쪽 메뉴: 묶음과 그 차례, 그리고 설정 키가 어느 묶음에 있는가. 이름은 strings.ts 의 `panes` 가 준다.

export type PaneId =
  | "look"
  | "editor"
  | "update"
  | "git"
  | "run"
  | "db"
  | "tools"
  | "agentTools"
  | "agentConnect"
  | "sync"
  | "cli"
  | "project";

export const PANE_GROUPS: readonly {
  id: "app" | "work" | "agents" | "device" | "project";
  panes: readonly PaneId[];
}[] = [
  { id: "app", panes: ["look", "editor", "update"] },
  { id: "work", panes: ["git", "run", "db", "tools"] },
  { id: "agents", panes: ["agentTools", "agentConnect"] },
  { id: "device", panes: ["sync", "cli"] },
  { id: "project", panes: ["project"] },
];

/** 키의 첫 마디 → 묶음. */
const HOME: Readonly<Record<string, PaneId>> = {
  ui: "look",
  editor: "editor",
  terminal: "editor",
  open_with: "editor",
  update: "update",
  diagnostics: "update",
  git: "git",
  run: "run",
  db: "db",
  lsp: "tools",
  dap: "tools",
  tools: "tools",
  mcp: "agentTools",
};

/** 그 키를 그리는 묶음. 모르는 키(더 새 Host 가 준 것)면 `undefined` — 「기타 설정」 으로 맨 앞 묶음의 끝에 그린다. */
export function paneOfKey(key: string): PaneId | undefined {
  return HOME[key.split(".", 1)[0]!];
}
