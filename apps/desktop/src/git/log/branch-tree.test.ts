// 브랜치 목록의 줄과 고른 줄이 닿는 ref(branch-tree.ts).

import type { GitBranch, GitRefs, GitUpstream } from "@pitwall/rpc-client";
import { describe, expect, it, vi } from "vitest";

import { bundledTranslator } from "../../i18n/testing";
import type { BranchOps } from "../branch-ops";
import { branchStrings } from "../branch-strings";
import { branchCommands } from "./branch-tools";
import { type BranchRow, branchTree, FOLDED } from "./branch-tree";

const branch = (name: string, head = false, upstream: GitUpstream | null = null): GitBranch => ({
  name,
  refName: `refs/heads/${name}`,
  commit: "c",
  head,
  upstream,
});

const REFS: GitRefs = {
  workTree: "/r",
  head: { kind: "branch", name: "feat/now", commit: "c" },
  branches: [
    branch("main"),
    branch("feat/now", true),
    branch("feat/b"),
    branch("feat/a"),
    branch("fix/ui/tab"),
  ],
  remoteBranches: ["main", "feat/a"].map((n) => ({
    remote: "origin",
    name: `origin/${n}`,
    refName: `refs/remotes/origin/${n}`,
    commit: "c",
  })),
  tags: [{ name: "v1", refName: "refs/tags/v1", target: "c", peeled: null }],
  unsupported: null,
  broken: [],
};

const show = (rows: readonly BranchRow[]) =>
  rows.map(({ depth, open, node }) => {
    const name =
      node.kind === "current"
        ? `*${node.branch.name}`
        : node.kind === "detached"
          ? `@${node.commit}`
          : node.kind === "section"
            ? `${node.section} ${node.count}`
            : node.kind === "folder"
              ? `${node.name}/ ${node.count}`
              : node.kind === "ref"
                ? node.name
                : "all";
    return `${"  ".repeat(depth)}${open === undefined ? "" : open ? "v " : "> "}${name}`;
  });

const reach = (...keys: string[]) =>
  branchTree(REFS)
    .reached(new Set(keys))
    .map((r) => (r.kind === "tag" ? r.tag.name : r.branch.name));

describe("branchTree", () => {
  it("puts the current branch on top and groups the others by folder", () => {
    expect(show(branchTree(REFS).rows(new Set(FOLDED)))).toEqual([
      "all",
      "*feat/now",
      "v local 4",
      "  v feat/ 2",
      "    a",
      "    b",
      "  v fix/ui/ 1",
      "    tab",
      "  main",
      "v remote 2",
      "  v origin/ 2",
      "    v feat/ 1",
      "      a",
      "    main",
      "> tags 1",
    ]);
  });

  it("folds one section's folder without folding the same name elsewhere", () => {
    const rows = show(branchTree(REFS).rows(new Set(["tags", "local:feat"])));
    expect(rows).toContain("  > feat/ 2");
    expect(rows).toContain("    v feat/ 1");
  });

  it("shows a detached HEAD, and nothing outside a repository", () => {
    const detached = branchTree({
      ...REFS,
      head: { kind: "detached", commit: "abc" },
      branches: [branch("main")],
    });
    expect(show(detached.rows(new Set()))[1]).toBe("@abc");
    expect(detached.filter(new Set(["HEAD"]))).toEqual(["HEAD"]);
    expect(branchTree({ ...REFS, workTree: null }).rows(new Set())).toEqual([]);
    expect(branchTree(undefined).rows(new Set())).toEqual([]);
  });

  it("reaches everything in a folder once, folded or not, and nothing next to it", () => {
    expect(reach("local:feat")).toEqual(["feat/a", "feat/b"]);
    expect(reach("local:feat", "refs/heads/feat/a", "refs/heads/main")).toEqual([
      "feat/a",
      "feat/b",
      "main",
    ]);
    expect(reach("remote:origin/feat")).toEqual(["origin/feat/a"]);
    // 「로컬」 은 지금 브랜치를 지우기의 대상에 넣지 않는다. 필터에는 든다.
    expect(reach("local")).not.toContain("feat/now");
    expect(branchTree(REFS).filter(new Set(["local"]))[0]).toBe("refs/heads/feat/now");
    expect(reach("all")).toEqual([]);
    expect(branchTree(REFS).filter(new Set(["all", "refs/heads/main"]))).toEqual([]);
  });
});

describe("what several picked branches allow", () => {
  const T = branchStrings(bundledTranslator("ko")).popup.menu;
  const removeMany = vi.fn<BranchOps["removeMany"]>();
  const commands = (selected: string[]) =>
    branchCommands(
      branchTree(REFS).reached(new Set(selected)),
      REFS,
      { removeMany } as unknown as BranchOps,
      T,
      true,
    );
  const remove = (selected: string[]) => commands(selected).find((c) => c.id === "delete")!;

  it("deletes only when every one of them is local", () => {
    const local = remove(["refs/heads/main", "refs/heads/fix/ui/tab"]);
    expect(local.off).toBeUndefined();
    void local.run();
    expect(removeMany.mock.calls[0]![0].map((b) => b.name)).toEqual(["fix/ui/tab", "main"]);
    for (const other of ["refs/remotes/origin/main", "refs/tags/v1"])
      expect(remove(["refs/heads/main", other]).off).toBe(T.localOnly);
  });

  it("keeps the ones for a single branch off, saying why", () => {
    for (const c of commands(["refs/heads/main", "refs/heads/feat/a"]).filter(
      (c) => c.id !== "delete",
    ))
      expect(c.off).toBe(T.oneOnly);
  });
});
