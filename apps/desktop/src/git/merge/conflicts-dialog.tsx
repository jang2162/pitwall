// 충돌 목록 다이얼로그(13-m2-plan M2-19, F5-13): 충돌 중인 두 쪽이 무엇인지와, 파일마다 갈래 · [내 버전] [상대 버전] [병합…].
//
// - 두 쪽을 부르는 말과 차례는 sides.tsx 가 정한다 — git 의 ours · theirs 는 rebase 에서 뒤집힌다.
// - 목록은 열 때 `git.conflicts` 로 읽고, 고를 때마다 resolve 가 돌려준 목록으로 바꾼다. 창의 git status 가 바뀌면(터미널에서 풀었다
//   등) 다시 읽는다.
// - 한쪽 고르기는 그 경로를 먼저 get 해 `version` 을 받고 그것을 실어 푼다(source.ts `pickSide`). 그사이 파일이 바뀌어
//   `CONFLICT` 거나, 보인 충돌이 다른 것이 됐으면 고르지 않고 알린 뒤 목록을 다시 읽는다. 지운 쪽을 고르면 그 파일을 지운다(`git rm`).
// - [병합…] 은 다이얼로그를 닫고 그 파일의 3-way 머지 문서를 연다(액션 `git.openMerge { path }`). 바이너리 · 5 MiB 초과 · 한쪽에서 지움 ·
//   서브모듈 · 심링크는 머지 문서가 없다 — 단추를 끄고 까닭을 툴팁으로 보인다(결정 M2-D4).
// - 충돌을 다 풀면 [계속] 이 나온다 — 창을 닫고 위의 배너에서 다시 찾지 않게.
// - 줄은 여럿 고른다(`ConflictList` — 메뉴와 단축키는 git/files). 쓰기(한쪽 고르기)는 줄의 단추로 그 줄에만 한다.

import type { ConflictFile, ConflictPick, GitConflicts } from "@pitwall/rpc-client";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { keymapPlatform } from "../../keymap/platform";
import { FOCUS_RING_INSET } from "../../ui/focus-ring";
import { type FileRequest, useFileList } from "../files/file-menu";
import {
  keep,
  move,
  moveOf,
  NOTHING,
  pick,
  pickAll,
  type Picked,
  pickMode,
} from "../../ui/tree/selection";
import { windowGitStatus } from "../git-status";
import { conflictKind, sideLabel, sideOrder, SidesLegend, sideTitle } from "./sides";
import { isConflict, isGone, type MergeSource, pickOnlyReason, pickSide } from "./source";
import type { GitMergeStrings } from "./strings";

type Listed =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; conflicts: GitConflicts };

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function ConflictsDialog({
  open,
  onOpenChange,
  source,
  worktree,
  strings: T,
  onMerge,
  onContinue,
  notify,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  source: MergeSource | undefined;
  worktree: string | undefined;
  strings: GitMergeStrings;
  /** 그 파일의 머지 문서를 연다. */
  onMerge(path: string): void;
  /** 멈춰 있는 작업을 이어 간다. 이어 갈 작업이 없으면(스태시 적용의 충돌 등) 없다. */
  onContinue?(): void;
  notify(level: "warning" | "error", title: string, body?: string): void;
}) {
  const [listed, setListed] = useState<Listed>({ kind: "loading" });
  const [busy, setBusy] = useState<string>();
  const status = windowGitStatus();
  const statusVersion = useSyncExternalStore(
    (l) => status.subscribe(l),
    () => status.getVersion(),
  );

  const load = useCallback(async () => {
    if (!source) return;
    try {
      setListed({ kind: "ready", conflicts: await source.conflicts(worktree) });
    } catch (e) {
      setListed({ kind: "failed", message: errorText(e) });
    }
  }, [source, worktree]);

  useEffect(() => {
    if (!open) {
      setListed({ kind: "loading" });
      return;
    }
    void load();
  }, [open, load, statusVersion]);

  const pick = async ({ sides }: GitConflicts, file: ConflictFile, side: ConflictPick) => {
    if (!source) return;
    setBusy(file.path);
    try {
      const left = await pickSide(source, side, { file, sides }, worktree);
      if (left) setListed({ kind: "ready", conflicts: left });
      else {
        notify("warning", T.conflicts.changed);
        await load();
      }
    } catch (e) {
      if (isConflict(e) || isGone(e)) {
        notify("warning", T.conflicts.changed);
        await load();
      } else {
        notify("error", T.results.failed(T.sides.label(sideLabel(sides, side))), errorText(e));
      }
    } finally {
      setBusy(undefined);
    }
  };

  if (!open) return null;
  return (
    <Dialog
      size="xl"
      isDismissable
      testId="git-conflicts-dialog"
      title={T.conflicts.title}
      onClose={() => onOpenChange(false)}
      footer={
        <>
          <Button size="md" onClick={() => onOpenChange(false)}>
            {T.conflicts.close}
          </Button>
          {onContinue && listed.kind === "ready" && listed.conflicts.files.length === 0 && (
            <Button
              size="md"
              variant="primary"
              data-git-conflicts-continue=""
              onClick={() => {
                onOpenChange(false);
                onContinue();
              }}
            >
              {T.banner.continue}
            </Button>
          )}
        </>
      }
    >
      {listed.kind === "loading" && (
        <p className="text-ui-muted-foreground">{T.conflicts.loading}</p>
      )}
      {listed.kind === "failed" && (
        <p role="alert" className="text-ui-muted-foreground">
          {T.conflicts.failed(listed.message)}
        </p>
      )}
      {listed.kind === "ready" && listed.conflicts.files.length === 0 && (
        <p data-testid="git-conflicts-empty" className="text-ui-muted-foreground">
          {T.conflicts.empty}
        </p>
      )}
      {listed.kind === "ready" && listed.conflicts.files.length > 0 && (
        <SidesLegend sides={listed.conflicts.sides} strings={T} />
      )}
      {listed.kind === "ready" && listed.conflicts.files.length > 0 && (
        <ConflictList
          files={listed.conflicts.files}
          worktree={worktree}
          label={T.conflicts.title}
          closeDialog={() => onOpenChange(false)}
          onMerge={(file) => {
            if (busy !== undefined || pickOnlyReason(file) !== undefined) return;
            onOpenChange(false);
            onMerge(file.path);
          }}
        >
          {(file, row) => {
            const { sides } = listed.conflicts;
            const reason = pickOnlyReason(file);
            const disabled = busy !== undefined;
            return (
              <div
                key={file.path}
                data-git-conflict={file.path}
                {...row}
                className={`flex items-center gap-2 border-b border-ui-border px-1 py-1 last:border-b-0 ${row["aria-selected"] ? "bg-ui-active" : "hover:bg-ui-hover"}`}
              >
                <span
                  role="gridcell"
                  className="min-w-0 flex-1 truncate font-mono text-ui-sm"
                  title={file.path}
                >
                  {file.path}
                </span>
                <span role="gridcell" className="flex-none text-ui-sm text-git-conflicted">
                  {conflictKind(T, sides, file.kind)}
                </span>
                <span role="gridcell" className="flex flex-none items-center gap-2">
                  {sideOrder(sides).map((side) => (
                    <Button
                      key={side}
                      data-git-pick={side}
                      disabled={disabled}
                      title={sideTitle(T, sides, side)}
                      onClick={() => void pick(listed.conflicts, file, side)}
                    >
                      {T.sides.label(sideLabel(sides, side))}
                    </Button>
                  ))}
                  <Button
                    data-git-merge-open=""
                    disabled={disabled || reason !== undefined}
                    title={reason && T.conflicts.pickOnly(reason)}
                    onClick={() => {
                      onOpenChange(false);
                      onMerge(file.path);
                    }}
                  >
                    {T.conflicts.merge}
                  </Button>
                </span>
              </div>
            );
          }}
        </ConflictList>
      )}
    </Dialog>
  );
}

interface RowProps {
  role: "row";
  "aria-selected": boolean;
  onClick(e: MouseEvent): void;
  onDoubleClick(e: MouseEvent): void;
  onContextMenu(e: MouseEvent): void;
}

/**
 * 충돌 파일을 여럿 고르는 목록(git/files — 이름 · 경로 복사, 열기). 한쪽 고르기는 줄의 단추로 그 줄에만 한다. 줄에 단추가 있어 `listbox` 가
 * 아니라 `grid` 다.
 */
function ConflictList({
  files,
  worktree,
  label,
  onMerge,
  closeDialog,
  children,
}: {
  files: readonly ConflictFile[];
  worktree: string | undefined;
  label: string;
  /** 더블클릭 · Enter. */
  onMerge(file: ConflictFile): void;
  closeDialog(): void;
  children(file: ConflictFile, row: RowProps): ReactNode;
}) {
  const mac = keymapPlatform(navigator.userAgent) === "mac";
  const [state, setPicked] = useState<Picked>(NOTHING);
  const root = useRef<HTMLDivElement>(null);
  const keys = files.map((f) => f.path);
  const picked = keep(state, (k) => keys.includes(k));
  const request = (of: Picked = picked): FileRequest => ({
    files: keys.flatMap((path) => (of.selected.includes(path) ? [{ path }] : [])),
    worktree,
    closeDialog,
  });
  const list = useFileList(request, () => setPicked(pickAll(keys, picked)));
  const lead = files.find((f) => f.path === picked.lead);
  const onKeyDown = (e: KeyboardEvent) => {
    // 줄의 단추에서 누른 키는 그 단추의 것이다.
    if (e.target !== root.current) return;
    const at = root.current.children[keys.indexOf(picked.lead ?? "")];
    if (list.openMenu(e, at)) {
      e.preventDefault();
      return;
    }
    const to = moveOf(e);
    if (to) {
      const next = move(keys, picked, to, e.shiftKey);
      if (next) setPicked(next);
      root.current.children[keys.indexOf(next?.lead ?? "")]?.scrollIntoView?.({ block: "nearest" });
    } else if (e.code === "KeyA" && (mac ? e.metaKey : e.ctrlKey))
      // 대화상자가 떠 있는 동안 창의 키맵은 쉰다(keymap-provider.tsx) — `git.files.selectAll` 이 오지 않는다.
      setPicked(pickAll(keys, picked));
    else if (e.code === "KeyC" && (mac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey)
      list.copy();
    else if (e.key === "Enter" && lead) onMerge(lead);
    else return;
    e.preventDefault();
  };
  const onButton = (e: MouseEvent) => (e.target as Element).closest("button") !== null;
  return (
    <div
      ref={root}
      role="grid"
      aria-label={label}
      aria-multiselectable
      tabIndex={0}
      {...list.listProps}
      onKeyDown={onKeyDown}
      className={`flex flex-col ${FOCUS_RING_INSET}`}
    >
      {files.map((file) => {
        const active = picked.selected.includes(file.path);
        return children(file, {
          role: "row",
          "aria-selected": active,
          onClick: (e) => {
            if (!onButton(e)) setPicked(pick(keys, picked, file.path, pickMode(e, mac)));
          },
          onDoubleClick: (e) => {
            if (!onButton(e) && pickMode(e, mac) === "single") onMerge(file);
          },
          onContextMenu: (e) => {
            const of = active ? picked : pick(keys, picked, file.path, "single");
            setPicked(of);
            list.openMenu(e, null, request(of));
          },
        });
      })}
    </div>
  );
}
