// 파일 목록(Git 로그의 변경 파일 · 커밋 상세 · 두 커밋 비교 · 커밋 툴 윈도우 · 충돌 목록 · 파일 히스토리)이 함께 쓰는 우클릭 메뉴와 단축키
// (10-ui.md 「파일 목록」). 메뉴는 프로젝트 창에 하나(`GitFiles`)이고 목록은 `useFileList` 로 부른다 — 창 밖(측정 하네스)이면 메뉴가 없다.
//
// - 고른 파일은 메뉴를 연 때의 것이다. 메뉴가 떠 있는 동안 목록이 바뀌어도 다른 파일로 옮겨 가지 않는다.
// - 작업 트리에 지금 있는지는 메뉴를 열 때 묻는다(`fs.stat`). 커밋의 상태 글자로 짐작하지 않는다 — 지운 파일이 뒤에 다시 생겼거나, 고친
//   파일이 뒤에 없어졌을 수 있다. 답이 오기 전에는 켜 두고, 열다 실패하면 여는 길이 알린다.
// - 한 번에 여는 파일은 `OPEN_MAX` 개까지다. 수천 개를 고르고 누르면 탭이 그만큼 생긴다.
// - Finder 는 이 컴퓨터의 것이라 다른 머신의 파일은 보이지 못한다.

import type { Action } from "@pitwall/keymap";
import { ERROR_CODE, RpcCallError } from "@pitwall/rpc-client";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { create } from "zustand";

import { LOCAL_MACHINE } from "../../checkout/checkout";
import type { EditorWorkspace } from "../../editor/editor-workspace";
import { type CopiedFile, type CopySource, setCopySource } from "../../files/copy-files";
import { useCopyFiles } from "../../files/file-copy";
import { useFirstShortcut, useKeymap, useRegisterActions } from "../../keymap/keymap-provider";
import { keymapPlatform } from "../../keymap/platform";
import { type ProjectStrings, useProjectStrings } from "../../layout/strings";
import { useNotify } from "../../notifications/notifications";
import { useActiveMachine } from "../../open-with/active-worktree";
import { REVEAL_TOOLS, useOpenWith } from "../../open-with/open-with";
import { useHost } from "../../rpc/host";
import {
  ContextMenu,
  type ContextMenuPoint,
  MenuItem,
  menuPoint,
  MenuSeparator,
} from "../../ui/context-menu";
import { openGitDocument } from "../documents/git-documents";
import { gitDocumentSource } from "../documents/source";
import type { GitDocumentSpec } from "../documents/spec";
import { absolutePath, copyText, fileName } from "./copy-text";

/** 한 번에 여는 탭 수. */
export const OPEN_MAX = 20;

/** 목록의 파일 하나. 없는 칸의 항목은 메뉴에 두지 않는다. */
export interface ListedFile {
  /** 저장소 꼭대기 기준 경로(`/`). */
  path: string;
  /** 지금의 경로. 뒤에 이름이 바뀐 파일의 옛 버전이면 `path` 와 다르다. */
  now?: string;
  /** 그 커밋에서의 파일(지운 파일은 지우기 전 커밋). */
  at?: { rev: string; path: string };
  /** 그 파일의 diff 문서. */
  diff?: GitDocumentSpec;
  /** 커밋한 적이 없다 — 히스토리가 없다. */
  untracked?: boolean;
}

export interface FileRequest {
  files: readonly ListedFile[];
  /** 복사(`⌘C`)가 닿는 줄의 경로(보이는 차례). 고른 폴더면 그 안의 파일이 아니라 폴더 하나다. 없으면 `files` 의 것이다. */
  rows?: readonly string[];
  worktree: string | undefined;
  /** 그 목록만의 항목(스테이징 · 되돌리기 …). 여는 항목과 복사 항목 사이에 둔다. */
  extra?: ReactNode;
  /** 「히스토리 보기」 를 두지 않는다(그 파일의 히스토리 목록). */
  noHistory?: boolean;
  /**
   * 목록이 든 대화상자를 닫는다. 연 파일이 대화상자 뒤에 가려지지 않게 여는 항목이 먼저 부른다. 대화상자가 떠 있는 동안 창의 키맵은 쉬므로
   * 단축키도 적지 않는다.
   */
  closeDialog?(): void;
}

type Command =
  | "open"
  | "openRevision"
  | "diff"
  | "diffLocal"
  | "copy"
  | "copyName"
  | "copyRelativePath"
  | "copyPath";

interface Commands {
  openMenu(at: ContextMenuPoint, request: FileRequest): void;
  run(command: Command, request: FileRequest): void;
  copied(request: FileRequest): Promise<CopiedFile[]>;
}

const copiedRows = ({ rows, files }: FileRequest) => [...new Set(rows ?? files.map((f) => f.path))];

const current = (f: ListedFile) => f.now ?? f.path;

const windowCommands = create<{ current: Commands | undefined }>(() => ({ current: undefined }));

/** 포커스를 마지막으로 받은 파일 목록. 단축키가 쓴다. */
let focused: { element: Element; request(): FileRequest; selectAll?(): void } | undefined;

const focusedList = () =>
  focused?.element.contains(focused.element.ownerDocument.activeElement) ? focused : undefined;

/**
 * 파일 목록의 메뉴와 단축키. `request` 는 부른 때 고른 파일을 돌려준다. `listProps` 는 포커스를 받는 목록 요소에 편다.
 */
export function useFileList(request: () => FileRequest, selectAll?: () => void) {
  const latest = useRef({ request, selectAll });
  latest.current = { request, selectAll };
  const source = useRef<CopySource>({
    any: () =>
      windowCommands.getState().current !== undefined &&
      copiedRows(latest.current.request()).length > 0,
    files: () =>
      windowCommands.getState().current?.copied(latest.current.request()) ?? Promise.resolve([]),
  });
  return {
    listProps: {
      "data-keymap-context": "gitFiles",
      onFocus: useCallback((e: { currentTarget: Element }) => {
        setCopySource(e.currentTarget, source);
        focused = {
          element: e.currentTarget,
          request: () => latest.current.request(),
          selectAll: () => latest.current.selectAll?.(),
        };
      }, []),
    },
    /** 창의 키맵이 쉬는 대화상자 안의 목록이 직접 부른다. */
    copy: () => windowCommands.getState().current?.run("copy", latest.current.request()),
    /** 메뉴를 여는 사건이면 열고 `true`. 키로 열 때는 `row` 옆에. `files` 를 주면 고른 것 대신 그것의 메뉴다. */
    openMenu(event: MouseEvent | KeyboardEvent, row?: Element | null, asked = request()): boolean {
      const at = menuPoint(event, {
        mac: keymapPlatform(navigator.userAgent) === "mac",
        row,
      });
      if (at && asked.files.length > 0) windowCommands.getState().current?.openMenu(at, asked);
      return at !== null;
    },
  };
}

/** 파일 목록의 단축키가 부르는 액션. 목록에 포커스가 있을 때만 켜진다. */
export function gitFileActions(
  F: ProjectStrings["git"]["files"],
  commands: Pick<Commands, "run">,
): Action[] {
  const action = (command: Command, label: string, keywords: string[]): Action => ({
    id: `git.files.${command}`,
    label,
    keywords,
    enabled: () => (focusedList()?.request().files.length ?? 0) > 0,
    run: () => {
      const request = focusedList()?.request();
      if (request) commands.run(command, request);
    },
  });
  return [
    action("open", F.open, ["Edit Source", "Jump to Source"]),
    action("openRevision", F.openRevision, ["Open Repository Version"]),
    action("diff", F.diff, ["Show Diff"]),
    action("diffLocal", F.diffLocal, ["Compare with Local"]),
    action("copyName", F.copyName, ["Copy File Name"]),
    action("copyRelativePath", F.copyRelativePath, ["Copy Path From Repository Root"]),
    action("copyPath", F.copyPath, ["Copy Path", "Copy Absolute Path"]),
    {
      id: "git.files.selectAll",
      label: F.selectAll,
      keywords: ["Select All Files"],
      enabled: () => focusedList() !== undefined,
      run: () => focusedList()?.selectAll?.(),
    },
  ];
}

/** 작업 트리에서 본 파일. */
type Seen = "file" | "missing" | "folder" | "outside";

interface OpenedMenu extends FileRequest {
  at: ContextMenuPoint;
  seen: ReadonlyMap<string, Seen>;
}

/** 프로젝트 창에 하나 둔다. */
export function GitFiles({
  projectId,
  workspace,
}: {
  projectId: string;
  workspace: EditorWorkspace;
}) {
  const T = useProjectStrings();
  const F = T.git.files;
  const { client } = useHost();
  const { registry, platform } = useKeymap();
  const machine = useActiveMachine();
  const notify = useNotify();
  const [menu, setMenu] = useState<OpenedMenu>();
  const [open, setOpen] = useState(false);
  const { run: openWith } = useOpenWith({
    target: () => undefined,
    onError: (message) => {
      if (message) live.current.notify({ level: "error", title: message });
    },
  });
  const live = useRef({ T, client, notify, machine });
  live.current = { T, client, notify, machine };
  const copyFiles = useCopyFiles();

  const commands = useMemo((): Commands & {
    reveal(r: FileRequest): void;
    history(r: FileRequest): void;
  } => {
    const failed = (e: unknown) =>
      live.current.notify({
        level: "error",
        title: live.current.T.git.files.failed(e instanceof Error ? e.message : String(e)),
      });
    const workTree = (worktree: string | undefined) => {
      const source = gitDocumentSource.getState().source;
      return source
        ? source.workTree(worktree)
        : Promise.reject(new Error("Host is not connected"));
    };
    const look = async (path: string, worktree: string | undefined): Promise<Seen> => {
      const c = live.current.client;
      if (!c) return "file";
      try {
        const stat = await c.call("fs.stat", { projectId, worktree: worktree ?? null, path });
        return stat.kind === "dir" ? "folder" : "file";
      } catch (e) {
        if (!(e instanceof RpcCallError)) return "file";
        return e.code === ERROR_CODE.NOT_FOUND ? "missing" : "outside";
      }
    };
    const copy = async (names: readonly string[]) => {
      const { text, quoted, hidden } = copyText(names);
      await navigator.clipboard.writeText(text);
      const { T, notify } = live.current;
      if (quoted > 0) notify({ level: "warning", title: T.git.files.copiedQuoted(quoted) });
      if (hidden > 0) notify({ level: "warning", title: T.git.files.copiedHidden(hidden) });
    };
    const copied = async (request: FileRequest): Promise<CopiedFile[]> => {
      const { worktree } = request;
      const rows = copiedRows(request);
      // 꼭대기를 알지 못해도 이름은 복사한다.
      const top =
        live.current.machine === LOCAL_MACHINE
          ? await workTree(worktree).catch(() => undefined)
          : undefined;
      return rows.map((path) => ({
        name: fileName(path),
        ...(top !== undefined && { path: absolutePath(top, path), worktree }),
      }));
    };
    const openDocuments = (specs: readonly GitDocumentSpec[], worktree: string | undefined) => {
      for (const spec of specs.slice(0, OPEN_MAX)) {
        const path = "path" in spec ? spec.path : "";
        const rev = "to" in spec && spec.to.kind === "commit" ? spec.to.rev.slice(0, 7) : undefined;
        const name = fileName(path);
        openGitDocument(
          workspace,
          spec,
          rev ? live.current.T.git.documents.revisionTitle(name, rev) : name,
          worktree,
        );
      }
    };
    const jobs: Record<Command, (r: FileRequest) => Promise<void> | void> = {
      open: async ({ files, worktree }) => {
        const top = await workTree(worktree);
        const paths = files.slice(0, OPEN_MAX).map((f) => absolutePath(top, current(f)));
        // 하나면 그대로 연다 — 없으면 여는 길이 까닭을 알린다. 여럿이면 있는 것만 연다.
        const seen =
          paths.length > 1 ? await Promise.all(paths.map((p) => look(p, worktree))) : ["file"];
        for (const [i, path] of paths.entries()) {
          if (seen[i] !== "file") continue;
          const panel = await workspace.open({ path, worktree });
          if (panel && paths.length === 1)
            requestAnimationFrame(() => workspace.view(panel.id)?.focus());
        }
      },
      openRevision: ({ files }) => {
        for (const f of files.slice(0, OPEN_MAX))
          if (f.at) void registry.run("git.openRevisionFile", f.at);
      },
      diff: ({ files, worktree }) =>
        openDocuments(
          files.flatMap((f) => (f.diff ? [f.diff] : [])),
          worktree,
        ),
      diffLocal: ({ files, worktree }) =>
        openDocuments(
          files.flatMap((f): GitDocumentSpec[] =>
            f.at
              ? [
                  {
                    kind: "pair",
                    from: { kind: "commit", rev: f.at.rev },
                    to: { kind: "workTree" },
                    oldPath: f.at.path,
                    path: current(f),
                  },
                ]
              : [],
          ),
          worktree,
        ),
      copy: (request) => copyFiles(copied(request)),
      copyName: ({ files }) => copy(files.map((f) => fileName(f.path))),
      copyRelativePath: ({ files }) => copy(files.map((f) => f.path)),
      copyPath: async ({ files, worktree }) => {
        const top = await workTree(worktree);
        await copy(files.map((f) => absolutePath(top, f.path)));
      },
    };
    let opened = 0;
    return {
      copied,
      run(command, request) {
        if (!command.startsWith("copy")) request.closeDialog?.();
        void Promise.resolve(jobs[command](request)).catch(failed);
      },
      openMenu(at, request) {
        const id = ++opened;
        setMenu({ ...request, at, seen: new Map() });
        setOpen(true);
        if (request.files.length > OPEN_MAX) return;
        void (async () => {
          const top = await workTree(request.worktree);
          const seen = await Promise.all(
            request.files.map(
              async (f) =>
                [f.path, await look(absolutePath(top, current(f)), request.worktree)] as const,
            ),
          );
          setMenu((m) => (m && id === opened ? { ...m, seen: new Map(seen) } : m));
        })().catch(() => {
          // 묻지 못하면 켜 둔다. 여는 길이 까닭을 알린다.
        });
      },
      reveal: ({ files, worktree }) =>
        void workTree(worktree)
          .then((top) =>
            openWith(
              {
                projectId,
                name: "",
                ...(worktree !== undefined && { worktree }),
                file: absolutePath(top, current(files[0]!)),
              },
              REVEAL_TOOLS[platform],
            ),
          )
          .catch(failed),
      history({ files, worktree, closeDialog }) {
        closeDialog?.();
        void workTree(worktree)
          .then((top) =>
            registry.run("git.showFileHistory", {
              path: absolutePath(top, files[0]!.path),
              ...(worktree !== undefined && { worktree }),
            }),
          )
          .catch(failed);
      },
    };
  }, [projectId, workspace, registry, platform, openWith, copyFiles]);

  useEffect(() => {
    windowCommands.setState({ current: commands });
    return () => {
      if (windowCommands.getState().current === commands)
        windowCommands.setState({ current: undefined });
    };
  }, [commands]);

  const actions = useMemo(() => gitFileActions(F, commands), [F, commands]);
  useRegisterActions(actions);

  const keys = {
    open: useFirstShortcut("git.files.open"),
    diff: useFirstShortcut("git.files.diff"),
    copy: useFirstShortcut("files.copy"),
    copyRelativePath: useFirstShortcut("git.files.copyRelativePath"),
    copyPath: useFirstShortcut("git.files.copyPath"),
  };

  if (!menu) return null;
  const { files, seen, extra } = menu;
  const many = files.length > 1;
  const tooMany = files.length > OPEN_MAX ? F.tooMany(OPEN_MAX) : undefined;
  const one = many ? F.oneOnly : undefined;
  // 고른 것이 모두 열 수 없을 때만 끈다. 하나라도 있으면 있는 것을 연다.
  const states = files.map((f) => seen.get(f.path) ?? "file");
  const unreadable = states.includes("file") ? undefined : F.unreadable[states[0] as "missing"];
  const machineReason = machine === LOCAL_MACHINE ? undefined : F.otherMachine;
  const item = (label: string, reason: string | undefined, run: () => void, shortcut?: string) => (
    <MenuItem
      disabled={reason !== undefined}
      disabledReason={reason}
      shortcut={menu.closeDialog ? undefined : shortcut}
      textValue={label}
      onSelect={run}
    >
      {label}
    </MenuItem>
  );
  const run = (command: Command) => () => commands.run(command, menu);
  return (
    <ContextMenu
      at={open ? menu.at : null}
      onClose={() => setOpen(false)}
      label={many ? F.chosen(files.length) : fileName(files[0]!.path)}
    >
      {item(F.open, tooMany ?? unreadable, run("open"), keys.open)}
      {files.some((f) => f.at) && item(F.openRevision, tooMany, run("openRevision"))}
      {files.some((f) => f.diff) && item(F.diff, tooMany, run("diff"), keys.diff)}
      {files.some((f) => f.at) && item(F.diffLocal, tooMany ?? unreadable, run("diffLocal"))}
      <MenuSeparator />
      {extra}
      {extra && <MenuSeparator />}
      {copiedRows(menu).length > 0 && item(F.copy, undefined, run("copy"), keys.copy)}
      {item(F.copyName, undefined, run("copyName"))}
      {item(F.copyRelativePath, undefined, run("copyRelativePath"), keys.copyRelativePath)}
      {item(F.copyPath, undefined, run("copyPath"), keys.copyPath)}
      <MenuSeparator />
      {item(T.editor.actions.reveal(platform), one ?? machineReason ?? unreadable, () =>
        commands.reveal(menu),
      )}
      {!menu.noHistory &&
        registry.isAvailable("git.showFileHistory") &&
        item(F.history, one ?? (files[0]!.untracked ? F.noHistory : undefined), () =>
          commands.history(menu),
        )}
    </ContextMenu>
  );
}
