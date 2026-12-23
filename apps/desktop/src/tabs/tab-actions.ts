// 탭 줄의 액션(docs/design/20-project-tabs.md 「탭 줄」). 우클릭 메뉴의 항목도 모두 여기 있다 — 메뉴는 누른 탭에, 액션은 `args.tab` 이
// 없으면 보이는 탭에 한다. 기본 키는 extensions/keymap-default/keymaps/default.toml.

import type { Action, Platform } from "@pitwall/keymap";

import type { TabDragAt, TabList } from "./contract";
import type { TabsNative } from "./native";
import type { TabStrings } from "./strings";

export interface TabCommands {
  show(tab: string): void;
  /** 보이는 탭에서 `by` 칸 옆 탭으로. 끝에서 처음으로 돈다. */
  step(by: 1 | -1): void;
  newTab(): void;
  close(tab: string): void;
  closeOthers(tab: string): void;
  move(tab: string, window: string | null): void;
  /** 줄 밖의 `at` 에 놓았다. 거짓이면 제 줄 안에 놓은 것이다. */
  drop(tab: string, at: TabDragAt): Promise<boolean>;
  reveal(tab: string): void;
  /** 옮겼으면 참. */
  reorder(tab: string, index: number): Promise<boolean>;
}

/** 실패를 알릴 때 무엇을 하려던 것인지(`TabStrings.failed` 의 열쇠). */
export type TabCommand = Exclude<keyof TabCommands, "step" | "drop">;

export interface TabFailure {
  command: TabCommand;
  error: unknown;
}

export function tabCommands(
  native: TabsNative,
  /** 파일 관리자에서 그 경로를 보인다. */
  reveal: (path: string) => Promise<void>,
  list: () => TabList | undefined,
  /** 명령을 시작하면 `undefined`(앞의 실패를 지운다), 실패하면 그 까닭. */
  report: (failure: TabFailure | undefined) => void,
): TabCommands {
  const run = (command: TabCommand, done: Promise<void>): Promise<boolean> => {
    report(undefined);
    return done.then(
      () => true,
      (error: unknown) => {
        console.warn(`[tabs] ${command} failed`, error);
        report({ command, error });
        return false;
      },
    );
  };
  const show = (tab: string) => void run("show", native.show(tab));
  return {
    show,
    step(by) {
      const now = list();
      if (!now || now.tabs.length < 2) return;
      const at = now.tabs.findIndex((t) => t.id === now.active);
      show(now.tabs[(at + by + now.tabs.length) % now.tabs.length]!.id);
    },
    newTab: () => void run("newTab", native.newTab()),
    close: (tab) => void run("close", native.close([tab])),
    closeOthers(tab) {
      const others = list()?.tabs.flatMap((t) => (t.id === tab ? [] : [t.id])) ?? [];
      if (others.length > 0) void run("closeOthers", native.close(others));
    },
    move: (tab, window) => void run("move", native.move(tab, window)),
    async drop(tab, at) {
      let taken = true;
      await run(
        "move",
        native.drop(tab, at).then((t) => void (taken = t)),
      );
      return taken;
    },
    reveal(tab) {
      const root = list()?.tabs.find((t) => t.id === tab)?.root;
      if (root) void run("reveal", reveal(root));
    },
    reorder: (tab, index) => run("reorder", native.reorder(tab, index)),
  };
}

export function tabActions(deps: {
  strings: TabStrings;
  platform: Platform;
  commands: TabCommands;
  list(): TabList | undefined;
}): Action[] {
  const { commands, list } = deps;
  const T = deps.strings.actions;
  const several = () => (list()?.tabs.length ?? 0) > 1;
  const onTab = (run: (tab: string) => void) => (args?: unknown) => {
    const tab = (args as { tab?: string } | undefined)?.tab ?? list()?.active;
    if (tab !== undefined) run(tab);
  };
  return [
    {
      id: "tabs.next",
      label: T.next,
      keywords: ["Next Project Tab", "Next Project Window"],
      enabled: several,
      run: () => commands.step(1),
    },
    {
      id: "tabs.previous",
      label: T.previous,
      keywords: ["Previous Project Tab", "Previous Project Window"],
      enabled: several,
      run: () => commands.step(-1),
    },
    { id: "tabs.new", label: T.newTab, keywords: ["New Tab"], run: commands.newTab },
    {
      id: "tabs.close",
      label: T.close,
      keywords: ["Close Project Tab", "Close Project"],
      run: onTab(commands.close),
    },
    {
      id: "tabs.closeOthers",
      label: T.closeOthers,
      keywords: ["Close Other Project Tabs"],
      enabled: several,
      run: onTab(commands.closeOthers),
    },
    {
      id: "tabs.moveToNewWindow",
      label: T.moveToNewWindow,
      keywords: ["Move Project Tab to New Window"],
      enabled: several,
      run: onTab((tab) => commands.move(tab, null)),
    },
    {
      id: "tabs.moveToWindow",
      label: T.moveToWindow,
      // 받을 창(`{ window }`)을 고르는 것은 메뉴다.
      args: true,
      run: (args) => {
        const { window } = args as { window?: string };
        if (window !== undefined) onTab((tab) => commands.move(tab, window))(args);
      },
    },
    {
      id: "tabs.reveal",
      label: T.reveal(deps.platform),
      keywords: ["Reveal Project in Finder", "Show Project in Explorer"],
      enabled: () => {
        const now = list();
        return now?.tabs.find((t) => t.id === now.active)?.root != null;
      },
      run: onTab(commands.reveal),
    },
  ];
}
