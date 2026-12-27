// 여러 브랜치를 지우기 전의 확인 창에 두는 목록(branch-ops.ts `removeMany`): 지울 브랜치와 잃을 수 있는 것, 지우지 않는 브랜치와 그 이유.

import type { GitBranchToDelete } from "@pitwall/rpc-client";

import type { GitDialogStrings } from "./strings";

type T = GitDialogStrings["branch"]["many"];

export interface KeptBranch {
  branch: GitBranchToDelete;
  why: "current" | "used" | "gone";
}

/** 지울 것과 두는 것. `workTree` 는 이 창이 보는 작업 트리다. */
export function sortPlan(
  branches: readonly GitBranchToDelete[],
  workTree: string | null,
): { going: GitBranchToDelete[]; kept: KeptBranch[] } {
  const going: GitBranchToDelete[] = [];
  const kept: KeptBranch[] = [];
  for (const branch of branches)
    if (branch.commit === null) kept.push({ branch, why: "gone" });
    else if (branch.usedBy !== null)
      kept.push({ branch, why: branch.usedBy === workTree ? "current" : "used" });
    else going.push(branch);
  return { going, kept };
}

export function keptReason(T: T, { branch, why }: KeptBranch): string {
  if (why === "used") return T.usedBy(branch.usedBy ?? "");
  return why === "current" ? T.current : T.gone;
}

export function BranchDeleteList({
  going,
  kept,
  T,
}: {
  going: readonly GitBranchToDelete[];
  kept: readonly KeptBranch[];
  T: T;
}) {
  const list =
    "min-h-0 overflow-auto rounded-sm border border-ui-border px-2 py-1 text-ui-sm [&>li]:flex [&>li]:gap-2 [&>li]:py-0.5";
  const risky = going.some((b) => (b.unpushed ?? 1) > 0);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <ul data-testid="git-branches-going" className={`max-h-60 ${list}`}>
        {going.map((b) => (
          <li key={b.name}>
            <span className="min-w-0 flex-1 truncate font-mono" title={b.name}>
              {b.name}
            </span>
            {!b.merged && <span className="flex-none text-ui-warning">{T.notMerged}</span>}
            {b.unpushed === null ? (
              <span className="flex-none text-ui-warning">{T.unpushedUnknown}</span>
            ) : (
              b.unpushed > 0 && (
                <span className="flex-none text-ui-danger">{T.unpushed(b.unpushed)}</span>
              )
            )}
          </li>
        ))}
      </ul>
      {risky && <p className="text-ui-sm text-ui-muted-foreground">{T.asOfFetch}</p>}
      {kept.length > 0 && (
        <>
          <p>{T.kept(kept.length)}</p>
          <ul
            data-testid="git-branches-kept"
            className={`max-h-32 text-ui-muted-foreground ${list}`}
          >
            {kept.map((k) => (
              <li key={k.branch.name}>
                <span className="flex-none font-mono">{k.branch.name}</span>
                <span className="min-w-0 truncate" title={keptReason(T, k)}>
                  {keptReason(T, k)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
