// Git 장면의 가짜 답: 로그 · 히스토리 · 푸시 · 풀 · 충돌. 모두 지어낸 것이다. `overrides` 로 준다.

import { NOW, ROOT } from "./data.mjs";

const hash = (n) => (n + 1).toString(16).padStart(40, "0").replace(/^0{8}/, "a1b2c3d4");
const SUBJECTS = [
  "Split tax rules into a table",
  "Round invoice totals to the nearest won",
  "세율 표를 설정에서 읽는다",
  "Fix the empty invoice crash",
  "Add invoice totals",
];
const PEOPLE = ["김지어", "Dana Example", "박예시"];
const time = (n) => Math.round(NOW / 1000) - n * 5400;

const REFS = {
  workTree: ROOT,
  head: { kind: "branch", name: "main", commit: hash(0) },
  branches: [
    ["main", 0, true],
    ["feature/tax-rules", 3, false],
    ["fix/rounding", 5, false],
  ].map(([name, at, head]) => ({
    name,
    refName: `refs/heads/${name}`,
    commit: hash(at),
    head,
    upstream: head
      ? { name: `origin/${name}`, refName: `refs/remotes/origin/${name}`, track: null }
      : null,
  })),
  remoteBranches: ["main", "feature/tax-rules", "release/2.4"].map((name, i) => ({
    remote: "origin",
    name: `origin/${name}`,
    refName: `refs/remotes/origin/${name}`,
    commit: hash(i + 2),
  })),
  tags: [],
  unsupported: null,
  broken: [],
};

const logRow = (_, n) => ({
  hash: hash(n),
  parents: [hash(n + 1)],
  subject: SUBJECTS[n % SUBJECTS.length],
  authorName: PEOPLE[n % PEOPLE.length],
  authorEmail: "demo@example.com",
  authorTime: time(n),
  refs:
    n === 0
      ? [{ name: "main", kind: "branch", current: true }]
      : n === 2
        ? [{ name: "origin/main", kind: "remote", current: false }]
        : [],
  graph: { lane: 0, color: 0, up: n === 0 ? [] : [[0, 0]], down: [[0, 0]], top: null },
});

const historyRow = (_, n) => ({
  ...logRow(_, n),
  refs: undefined,
  graph: undefined,
  path: n > 6 ? "src/Rules.kt" : "src/TaxRules.kt",
  change: n === 6 ? "renamed" : "modified",
  oldPath: n === 6 ? "src/Rules.kt" : null,
});

const signature = { name: PEOPLE[0], email: "demo@example.com", time: time(0), offset: 540 };
const conflict = (path, kind = "bothModified", extra = {}) => {
  const stage = { id: hash(9), mode: "100644" };
  return {
    path,
    kind,
    base: stage,
    ours: stage,
    theirs: kind === "deletedByThem" ? null : stage,
    binary: false,
    submodule: false,
    symlink: false,
    large: false,
    tooLarge: false,
    ...extra,
  };
};

/** `rows` 는 로그 · 히스토리의 줄 수. */
export function gitAnswers({ rows = 60, operation = false } = {}) {
  return [
    { method: "git.refs", result: REFS },
    {
      method: "git.log",
      chunks: [{ rows: Array.from({ length: rows }, logRow), total: rows }],
      ends: true,
    },
    {
      method: "git.fileHistory",
      chunks: [{ rows: Array.from({ length: rows }, historyRow) }],
      ends: true,
    },
    {
      method: "git.show",
      result: {
        commit: hash(0),
        tree: hash(90),
        parents: [hash(1), hash(4)],
        shallow: false,
        author: signature,
        committer: signature,
        message: "Split tax rules into a table\n\n세율을 표로 뺀다. 값은 설정에서 읽는다.\n",
        head: true,
        refs: [{ name: "main", fullName: "refs/heads/main", kind: "branch" }],
      },
    },
    {
      method: "git.containedIn",
      result: { refs: [{ name: "main", fullName: "refs/heads/main", kind: "branch" }] },
    },
    {
      method: "git.diff",
      result: { workTree: ROOT, oldCommit: hash(1), newCommit: hash(0), files: [] },
    },
    {
      method: "git.push.plan",
      result: {
        workTree: ROOT,
        branch: "main",
        remote: "origin",
        remoteRef: "refs/heads/main",
        refspec: "refs/heads/main:refs/heads/main",
        target: "pushDefault",
        terminal: null,
        lease: { trackingRef: "refs/remotes/origin/main", commit: hash(2) },
        refusal: null,
      },
    },
    {
      method: "git.push.commits",
      result: {
        workTree: ROOT,
        commits: [0, 1].map((n) => ({
          hash: hash(n),
          subject: SUBJECTS[n],
          author: PEOPLE[n],
          authorTime: time(n),
        })),
        truncated: false,
      },
    },
    {
      method: "git.conflicts",
      result: {
        workTree: ROOT,
        sides: {
          mine: "theirs",
          ours: { role: "onto", branch: "main", commit: hash(2), subject: null },
          theirs: {
            role: "commit",
            branch: "feature/tax-rules",
            commit: hash(0),
            subject: "Split tax rules into a table",
          },
        },
        files: [
          conflict("src/TaxRules.kt"),
          conflict("src/InvoiceService.kt", "deletedByThem"),
          conflict("docs/diagram.png", "bothAdded", { binary: true }),
        ],
      },
    },
    ...(operation
      ? [
          {
            method: "git.operation",
            result: {
              operation: {
                kind: "rebase",
                heads: [hash(3)],
                branch: "feature/tax-rules",
                onto: "main",
                step: { current: 2, total: 5 },
                remaining: 3,
                actions: ["continue", "skip", "abort"],
              },
            },
          },
        ]
      : []),
  ];
}
