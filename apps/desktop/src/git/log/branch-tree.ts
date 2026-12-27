// Git 로그의 브랜치 목록을 트리의 줄로 바꾼다(branch-panel.tsx 가 그린다). React 밖의 순수 함수다.
//
// - 맨 위는 「모든 브랜치」 와 지금 체크아웃한 것(브랜치, 분리된 HEAD 면 그 커밋)이다. 지금 브랜치는 로컬 묶음에 다시 두지 않는다 — 같은
//   브랜치가 두 줄이면 어느 쪽을 골랐는지에 따라 여럿 고르기가 갈린다.
// - 그 아래는 로컬 · 원격 · 태그이고, 이름을 `/` 로 묶는다(ui/tree/path-tree.ts).

import type { GitBranch, GitRefs } from "@pitwall/rpc-client";

import { type PathNode, type PathTree, pathTree } from "../../ui/tree/path-tree";
import type { TreeItem } from "../../ui/tree/use-tree";
import { type BranchRef, refName, shortName } from "../branch-ops";

export type Section = "local" | "remote" | "tags";
const SECTIONS: readonly Section[] = ["local", "remote", "tags"];

export type BranchNode =
  | { readonly kind: "all" }
  | { readonly kind: "current"; readonly branch: GitBranch }
  | { readonly kind: "detached"; readonly commit: string }
  | { readonly kind: "section"; readonly section: Section; readonly count: number }
  | {
      readonly kind: "folder";
      readonly section: Section;
      readonly name: string;
      readonly count: number;
    }
  | {
      readonly kind: "ref";
      readonly section: Section;
      readonly name: string;
      readonly ref: BranchRef;
    };

export interface BranchRow {
  readonly key: string;
  readonly depth: number;
  readonly open?: boolean;
  readonly node: BranchNode;
}

/** 처음에 접혀 있는 줄. */
export const FOLDED: readonly string[] = ["tags"];
export const HEAD = "HEAD";
const ALL = "all";

export function branchTree(refs: GitRefs | undefined) {
  const read = refs?.workTree ? refs : undefined;
  const current = read?.branches.find((b) => b.head);
  const refsOf: Record<Section, BranchRef[]> = {
    local: (read?.branches ?? [])
      .filter((b) => b !== current)
      .map((branch) => ({ kind: "local", branch })),
    remote: (read?.remoteBranches ?? []).map((branch) => ({ kind: "remote", branch })),
    tags: (read?.tags ?? []).map((tag) => ({ kind: "tag", tag })),
  };
  const trees = Object.fromEntries(
    SECTIONS.map((s) => [s, pathTree(refsOf[s], shortName)]),
  ) as Record<Section, PathTree<BranchRef>>;
  const folderKey = (section: Section, path: string) => `${section}:${path}`;

  function rows(folded: ReadonlySet<string>): BranchRow[] {
    if (!read) return [];
    const out: BranchRow[] = [{ key: ALL, depth: 0, node: { kind: "all" } }];
    if (current)
      out.push({ key: current.refName, depth: 0, node: { kind: "current", branch: current } });
    else if (read.head?.kind === "detached")
      out.push({ key: HEAD, depth: 0, node: { kind: "detached", commit: read.head.commit } });
    for (const section of SECTIONS) {
      const tree = trees[section];
      const count = tree.leaves.length;
      if (count === 0) continue;
      const open = !folded.has(section);
      out.push({ key: section, depth: 0, open, node: { kind: "section", section, count } });
      if (!open) continue;
      const shut = new Set<string>();
      for (const key of folded)
        if (key.startsWith(`${section}:`)) shut.add(key.slice(section.length + 1));
      for (const node of tree.rows(shut))
        out.push(
          node.kind === "folder"
            ? {
                key: folderKey(section, node.path),
                depth: node.depth + 1,
                open: !shut.has(node.path),
                node: { kind: "folder", section, name: node.name, count: node.end - node.start },
              }
            : {
                key: refName(node.item),
                depth: node.depth + 1,
                node: { kind: "ref", section, name: node.name, ref: node.item },
              },
        );
    }
    return out;
  }

  /** 고른 줄이 닿는 ref(보이는 차례, 겹치지 않게). 묶음 · 폴더면 그 안의 것 모두다. */
  function reached(selected: ReadonlySet<string>): BranchRef[] {
    const out: BranchRef[] = [];
    if (current && selected.has(current.refName)) out.push({ kind: "local", branch: current });
    for (const section of SECTIONS) {
      const tree = trees[section];
      const inside = new Set<number>();
      const add = (from: number, to: number) => {
        for (let i = from; i < to; i++) inside.add(i);
      };
      if (selected.has(section)) add(0, tree.leaves.length);
      else
        for (const node of tree.rows(NONE) as PathNode<BranchRef>[])
          if (node.kind === "folder") {
            if (selected.has(folderKey(section, node.path))) add(node.start, node.end);
          } else if (selected.has(refName(node.item))) add(node.index, node.index + 1);
      out.push(...tree.leaves.filter((_, i) => inside.has(i)));
    }
    return out;
  }

  return {
    rows,
    reached,
    /** 고른 줄로 로그를 거를 ref. 비면 모두 보인다. */
    filter(selected: ReadonlySet<string>): string[] {
      if (selected.has(ALL)) return [];
      const names = reached(selected).map(refName);
      if (selected.has(HEAD)) names.unshift(HEAD);
      // 「로컬」 은 지금 브랜치도 뜻한다 — 줄만 맨 위로 옮겼다.
      if (selected.has("local") && current && !names.includes(current.refName))
        names.unshift(current.refName);
      return names;
    },
  };
}

const NONE: ReadonlySet<string> = new Set();

export function branchItems(rows: readonly BranchRow[], label: (node: BranchNode) => string) {
  return rows.map(({ key, depth, open, node }): TreeItem => ({
    key,
    depth,
    open,
    label: label(node),
  }));
}
