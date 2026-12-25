// 충돌의 두 쪽을 화면에 부르는 이름. git 의 ours · theirs 는 rebase 에서 뒤집히므로(ours 가 옮겨 갈 대상이다) 화면은 그 말을 쓰지 않고
// Host 의 판정(`ConflictSides.mine`)으로 「내 버전」 · 「상대 버전」 과 브랜치 · 커밋 이름을 보인다. 누구의 것인지 모르면(stash 를 적용하다
// 난 충돌 등) 「현재 버전」 · 「적용할 버전」 이다.
//
// 차례는 늘 내 것 → 상대 것이다. RPC 로는 git 의 이름(`ConflictPick`)을 그대로 보낸다.

import type {
  ConflictPick,
  ConflictSideName,
  ConflictSides,
  GitConflict,
} from "@pitwall/rpc-client";

import type { GitMergeStrings } from "./strings";

/** 화면이 부르는 쪽. */
export type SideLabel = "mine" | "other" | "current" | "incoming";

/** 보이는 차례(왼쪽 · 오른쪽). 모르면 지금 HEAD 가 먼저다. */
export function sideOrder(sides: ConflictSides): readonly [ConflictPick, ConflictPick] {
  return sides.mine === "theirs" ? ["theirs", "ours"] : ["ours", "theirs"];
}

export function sideLabel(sides: ConflictSides, pick: ConflictPick): SideLabel {
  if (sides.mine === null) return pick === "ours" ? "current" : "incoming";
  return sides.mine === pick ? "mine" : "other";
}

/** `feature · 9d6fea6 Fix tax` 처럼 있는 것만 잇는다. */
function nameText(name: ConflictSideName): string {
  const commit = [name.commit?.slice(0, 7), name.subject].filter(Boolean).join(" ");
  return [name.branch, commit].filter(Boolean).join(" · ");
}

/** 그 쪽의 이름. 모르면 `undefined`. */
export function sideName(
  T: GitMergeStrings,
  sides: ConflictSides,
  pick: ConflictPick,
): string | undefined {
  const side = sides[pick];
  const name = nameText(side);
  return name === "" ? undefined : T.sides.name(side.role, name);
}

/** 「내 버전: feature · 9d6fea6 Fix tax」. */
export function sideTitle(T: GitMergeStrings, sides: ConflictSides, pick: ConflictPick): string {
  const label = T.sides.label(sideLabel(sides, pick));
  const name = sideName(T, sides, pick);
  return name === undefined ? label : T.sides.titled(label, name);
}

const SWAPPED: Partial<Record<GitConflict, GitConflict>> = {
  addedByUs: "addedByThem",
  addedByThem: "addedByUs",
  deletedByUs: "deletedByThem",
  deletedByThem: "deletedByUs",
};

/** 충돌의 갈래. 한쪽만 추가 · 삭제한 것은 그 쪽을 단추와 같은 말로 부른다. */
export function conflictKind(T: GitMergeStrings, sides: ConflictSides, kind: GitConflict): string {
  if (sides.mine === null) return T.conflicts.kindOfUnknown(kind);
  return T.conflicts.kind(sides.mine === "theirs" ? (SWAPPED[kind] ?? kind) : kind);
}

/** 두 쪽이 무엇인지 적는 두 줄. */
export function SidesLegend({
  sides,
  strings: T,
}: {
  sides: ConflictSides;
  strings: GitMergeStrings;
}) {
  return (
    <dl
      data-git-conflict-sides=""
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-left text-ui-sm"
    >
      {sideOrder(sides).map((pick) => (
        <div key={pick} data-git-conflict-side={pick} className="contents">
          <dt className="font-semibold">{T.sides.label(sideLabel(sides, pick))}</dt>
          <dd className="break-words text-ui-muted-foreground">
            {sideName(T, sides, pick) ?? T.sides.unknown}
          </dd>
        </div>
      ))}
    </dl>
  );
}
