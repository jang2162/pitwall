// 충돌 목록 다이얼로그(13-m2-plan M2-19, F5-13): 충돌 중인 두 쪽이 무엇인지와, 파일마다 갈래 · [내 버전] [상대 버전] [병합…].
//
// - 두 쪽을 부르는 말과 차례는 sides.tsx 가 정한다 — git 의 ours · theirs 는 rebase 에서 뒤집힌다.
// - 목록은 열 때 `git.conflicts` 로 읽고, 고를 때마다 resolve 가 돌려준 목록으로 바꾼다. 창의 git status 가 바뀌면(터미널에서 풀었다
//   등) 다시 읽는다.
// - 한쪽 고르기는 그 경로를 먼저 get 해 `version` 을 받고 그것을 실어 푼다(source.ts `pickSide`). 그사이 파일이 바뀌어
//   `CONFLICT` 거나, 보인 충돌이 다른 것이 됐으면 고르지 않고 알린 뒤 목록을 다시 읽는다. 지운 쪽을 고르면 그 파일을 지운다(`git rm`).
// - [병합…] 은 다이얼로그를 닫고 그 파일의 3-way 머지 문서를 연다(액션 `git.openMerge { path }`). 바이너리 · 5 MiB 초과 · 한쪽에서 지움 ·
//   서브모듈 · 심링크는 머지 문서가 없다 — 단추를 끄고 까닭을 툴팁으로 보인다(결정 M2-D4).

import type { ConflictFile, ConflictPick, GitConflicts } from "@pitwall/rpc-client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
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
  notify,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  source: MergeSource | undefined;
  worktree: string | undefined;
  strings: GitMergeStrings;
  /** 그 파일의 머지 문서를 연다. */
  onMerge(path: string): void;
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
        <Button size="md" onClick={() => onOpenChange(false)}>
          {T.conflicts.close}
        </Button>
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
        <ul className="flex flex-col">
          {listed.conflicts.files.map((file) => {
            const { sides } = listed.conflicts;
            const reason = pickOnlyReason(file);
            const disabled = busy !== undefined;
            return (
              <li
                key={file.path}
                data-git-conflict={file.path}
                className="flex items-center gap-2 border-b border-ui-border py-1 last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-ui-sm" title={file.path}>
                  {file.path}
                </span>
                <span className="flex-none text-ui-sm text-git-conflicted">
                  {conflictKind(T, sides, file.kind)}
                </span>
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
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
