// 커밋 툴 윈도우의 목록 모델(docs/design/13-m2-plan.md M2-16): 창의 git 상태(`windowGitStatus()` — M2-12 의 감시 하나)의 항목을 그룹
// 행으로 바꾼다. React 밖의 순수 함수라 시험 · 측정 하네스가 그대로 쓴다.
//
// - 그룹: 충돌 · 스테이징됨 · 변경 · 버전 관리 안 됨(IntelliJ 의 스테이징 영역 모드와 같다). 충돌을 맨 위에 둔다 — 1만 개의
//   untracked 아래에 묻히지 않게. 충돌 항목은 다른 그룹에 들지 않는다. 한 파일이 스테이징된 부분과 작업 트리 변경을 함께 가지면
//   (`MM`) 두 그룹에 모두 든다 — 변경 그룹의 체크는 「부분」(일부만 스테이징)이다.
// - 체크 = 스테이징: 스테이징됨 그룹은 체크돼 있고(누르면 스테이징을 푼다), 변경 · 버전 관리 안 됨은 비어 있다(누르면 스테이징).
// - 정렬은 경로의 코드 단위 순(`<`)이다 — 1만 개를 다시 묶을 때 `localeCompare` 는 수십 ms 가 든다.
// - 행은 그룹 머리 · 파일 · stash 머리 · stash 항목이다. 접힌 그룹의 파일은 행에서 빠진다.

import type {
  GitChange,
  GitConflict,
  GitLostChanges,
  GitStatusEntry,
  StashEntry,
} from "@pitwall/rpc-client";

import { pathTree } from "../../ui/tree/path-tree";
import { entryLetter, type GitLetter, type GitTone } from "../git-status";

export type CommitGroup = "conflicts" | "staged" | "changes" | "untracked";

export const GROUPS: readonly CommitGroup[] = ["conflicts", "staged", "changes", "untracked"];

const LETTER: Record<GitChange, GitLetter> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  untracked: "?",
};

const TONE: Record<GitLetter, GitTone> = {
  A: "added",
  C: "added",
  M: "modified",
  T: "modified",
  D: "deleted",
  R: "renamed",
  "?": "untracked",
  U: "conflicted",
};

/** 목록의 파일 하나(그룹 안). */
export interface CommitItem {
  /** 그룹 · 경로로 만든 고유 키. */
  readonly key: string;
  readonly group: CommitGroup;
  /** 작업 트리 꼭대기 기준 상대 경로(`/`). */
  readonly path: string;
  /** 스테이징된 이름 바뀜의 옛 경로(스테이징됨 그룹만). */
  readonly origPath: string | null;
  /** 그 그룹에서 보이는 글자 · 색. */
  readonly letter: GitLetter;
  readonly tone: GitTone;
  /** 변경 그룹에서, 같은 파일에 스테이징된 부분도 있다. */
  readonly partial: boolean;
  readonly conflict: GitConflict | null;
  readonly entry: GitStatusEntry;
}

export type CommitGroups = Readonly<Record<CommitGroup, readonly CommitItem[]>>;

const byPath = (a: CommitItem, b: CommitItem) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function item(
  group: CommitGroup,
  entry: GitStatusEntry,
  letter: GitLetter,
  extra?: Partial<Pick<CommitItem, "origPath" | "partial">>,
): CommitItem {
  return {
    key: `${group}:${entry.path}`,
    group,
    path: entry.path.replace(/\/+$/, ""),
    origPath: extra?.origPath ?? null,
    letter,
    tone: TONE[letter],
    partial: extra?.partial ?? false,
    conflict: entry.conflict,
    entry,
  };
}

/** status 항목을 그룹으로 나눈다(머리 주석). */
export function groupEntries(entries: readonly GitStatusEntry[]): CommitGroups {
  const out: Record<CommitGroup, CommitItem[]> = {
    conflicts: [],
    staged: [],
    changes: [],
    untracked: [],
  };
  for (const entry of entries) {
    if (entry.conflict) {
      out.conflicts.push(item("conflicts", entry, entryLetter(entry)));
      continue;
    }
    if (entry.unstaged === "untracked") {
      out.untracked.push(item("untracked", entry, "?"));
      continue;
    }
    if (entry.staged)
      out.staged.push(item("staged", entry, LETTER[entry.staged], { origPath: entry.origPath }));
    if (entry.unstaged)
      out.changes.push(
        item("changes", entry, LETTER[entry.unstaged], { partial: entry.staged !== null }),
      );
  }
  for (const g of GROUPS) out[g].sort(byPath);
  return out;
}

/** 「폴더별로 묶기」 의 폴더 줄. */
export interface FolderRow {
  readonly kind: "folder";
  readonly group: CommitGroup;
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  /** 안의 파일(접혀 있어도). */
  readonly items: readonly CommitItem[];
}

export type CommitRow =
  | { readonly kind: "group"; readonly group: CommitGroup; readonly count: number }
  | FolderRow
  | { readonly kind: "file"; readonly item: CommitItem; readonly depth: number }
  | { readonly kind: "stashHeader"; readonly count: number }
  | { readonly kind: "stash"; readonly stash: StashEntry };

/** 줄의 열쇠. 파일은 `CommitItem.key` 다. 접은 줄도 이 열쇠로 적는다. */
export function rowKey(row: CommitRow): string {
  switch (row.kind) {
    case "group":
      return row.group;
    case "folder":
      return `folder:${row.group}:${row.path}`;
    case "file":
      return row.item.key;
    case "stashHeader":
      return "stash";
    case "stash":
      return `stash:${row.stash.commit}`;
  }
}

/** 고른 줄이 닿는 파일(목록 차례, 겹치지 않게). 그룹 · 폴더 줄이면 그 안의 것 모두다 — 접혀 있어도. */
export function itemsOf(groups: CommitGroups, keys: readonly string[]): CommitItem[] {
  if (keys.length === 0) return [];
  const wanted = new Set(keys);
  return GROUPS.flatMap((group) => {
    if (wanted.has(group)) return groups[group];
    const prefix = `folder:${group}:`;
    const folders = keys.flatMap((k) =>
      k.startsWith(prefix) ? [`${k.slice(prefix.length)}/`] : [],
    );
    return groups[group].filter(
      (i) => wanted.has(i.key) || folders.some((folder) => i.path.startsWith(folder)),
    );
  });
}

/**
 * 그리는 행. 빈 그룹은 빼고(머리도), 접힌 그룹은 머리만 둔다. stash 머리는 늘 끝에 있다. `byFolder` 면 그룹 안을 폴더로 묶는다.
 */
export function commitRows(
  groups: CommitGroups,
  collapsed: ReadonlySet<string>,
  stashes: readonly StashEntry[],
  byFolder = false,
): CommitRow[] {
  const rows: CommitRow[] = [];
  for (const group of GROUPS) {
    const items = groups[group];
    if (items.length === 0) continue;
    rows.push({ kind: "group", group, count: items.length });
    if (collapsed.has(group)) continue;
    if (!byFolder) {
      for (const item of items) rows.push({ kind: "file", item, depth: 1 });
      continue;
    }
    const tree = pathTree(items, (i) => i.path);
    const prefix = `folder:${group}:`;
    const shut = new Set(
      [...collapsed].flatMap((k) => (k.startsWith(prefix) ? [k.slice(prefix.length)] : [])),
    );
    for (const node of tree.rows(shut))
      rows.push(
        node.kind === "leaf"
          ? { kind: "file", item: node.item, depth: node.depth + 1 }
          : {
              kind: "folder",
              group,
              path: node.path,
              name: node.name,
              depth: node.depth + 1,
              items: tree.leaves.slice(node.start, node.end),
            },
      );
  }
  rows.push({ kind: "stashHeader", count: stashes.length });
  if (!collapsed.has("stash")) for (const stash of stashes) rows.push({ kind: "stash", stash });
  return rows;
}

/** 체크 상태: 체크됨 · 일부 · 빔. 충돌은 체크가 없다. */
export type CheckState = "checked" | "mixed" | "unchecked" | "none";

export function itemCheck(i: CommitItem): CheckState {
  switch (i.group) {
    case "conflicts":
      return "none";
    case "staged":
      return "checked";
    case "changes":
      return i.partial ? "mixed" : "unchecked";
    case "untracked":
      return "unchecked";
  }
}

export function groupCheck(group: CommitGroup, items: readonly CommitItem[]): CheckState {
  if (group === "conflicts") return "none";
  if (group === "staged") return "checked";
  return items.some((i) => i.partial) ? "mixed" : "unchecked";
}

/** 스테이징을 풀 때 넘길 경로(이름 바뀜은 옛 경로도 — `git.unstage` 의 규칙). */
export function unstagePaths(items: readonly CommitItem[]): string[] {
  const out = new Set<string>();
  for (const i of items) {
    out.add(i.path);
    if (i.origPath) out.add(i.origPath);
  }
  return [...out];
}

/** 변경 되돌리기(⌘⌥Z)가 할 일과 그것이 디스크에서 바꾸는 것(확인 다이얼로그의 목록). */
export interface RollbackPlan {
  /** `git.unstage` 에 넘길 경로(스테이징됨 그룹에서 고른 것, 이름 바뀜은 옛 경로도). 비면 부르지 않는다. */
  readonly unstage: string[];
  /** `git.discard` 에 넘길 경로(경로순). */
  readonly discard: string[];
  /**
   * 잃는 것: 작업 트리가 HEAD(스테이징을 풀지 않으면 index)로 돌아가는 변경, 스테이징을 풀어 index 에서 사라지는데 디스크와 다른
   * 내용(`AM` 의 스테이징 쪽), 덮이는 추적 안 된 파일.
   */
  readonly lost: GitLostChanges;
  /** 지우지 않고 디스크에 그대로 두는 새 파일(스테이징을 풀면 버전 관리 안 됨이 된다). 경로순. */
  readonly kept: string[];
  /** `kept` 중 스테이징한 내용은 잃는 것(디스크의 내용만 남는다). */
  readonly keptWithoutStaged: string[];
  /** 건드리지 않는 서브모듈(`git restore` 는 서브모듈의 작업 트리를 바꾸지 않는다 — 가리키는 커밋 · 그 안의 변경이 남는다). */
  readonly untouched: string[];
}

/** 스테이징이 HEAD 에 없는 경로를 더했다(그 경로를 HEAD 로 돌릴 것이 없다). */
const NEW_IN_INDEX: ReadonlySet<GitChange | null> = new Set(["added", "copied", "renamed"]);

/** 고른 경로마다 고른 그룹(다시 읽은 상태에서 같은 것을 고르는 데 쓴다 — `rechoose`). */
export type RollbackChoice = ReadonlyMap<string, ReadonlySet<CommitGroup>>;

export function rollbackChoice(chosen: readonly CommitItem[]): RollbackChoice {
  const out = new Map<string, Set<CommitGroup>>();
  for (const i of chosen) {
    const groups = out.get(i.path) ?? new Set<CommitGroup>();
    groups.add(i.group);
    out.set(i.path, groups);
  }
  return out;
}

/**
 * 다시 읽은 상태에서 같은 경로를 고른다: 변경 그룹은 언제나, 스테이징됨 그룹은 처음에 그 경로의 스테이징됨을 골랐을 때만(고르지
 * 않은 스테이징을 풀지 않는다). 그사이 커밋돼 스테이징됨이 변경으로 옮겨 갔으면 변경 쪽을 고른다 — 그 목록은 처음과 달라 다시 묻는다.
 */
export function rechoose(groups: CommitGroups, choice: RollbackChoice): CommitItem[] {
  return [...groups.staged, ...groups.changes].filter((i) => {
    const was = choice.get(i.path);
    return was !== undefined && (i.group === "changes" || was.has("staged"));
  });
}

/**
 * 고른 항목(스테이징됨 · 변경 그룹의 것만 넘긴다)의 되돌리기: 스테이징된 것은 스테이징을 풀고 작업 트리를 index 로 돌린다 — 둘을 거치면 HEAD 다.
 * `git.discard` 는 index 에 없는 경로와 intent-to-add 파일을 지우지 않는다(crates/pw-git/src/stage/mod.rs `split_tracked`). 그래서:
 *
 * - 스테이징을 푸는 새 파일(추가 · 복사 · 이름 바뀜의 새 경로)은 디스크에 남는다 — 작업 트리에서 지운 것(`AD`)만 남을 것이 없어
 *   스테이징한 내용을 잃는다. 작업 트리에서 고친 것(`AM`)은 디스크의 내용이 남고 스테이징한 내용은 잃는다. 이름 바뀜은 옛 경로가
 *   HEAD 의 것으로 돌아오므로 그 바뀜도 잃는 쪽에 든다.
 * - 스테이징을 풀지 않으면(변경 그룹만 고름) 작업 트리를 index 로 돌린다 — intent-to-add 파일(`.A`)만 그대로 남는다.
 * - 이름 바뀜의 옛 경로에 추적 안 된 파일이 있으면(`untracked`) 그 파일은 HEAD 의 내용으로 덮인다.
 * - 서브모듈(`submodules` — 작업 트리에서 폴더인 추적 경로)은 `git restore` 가 건드리지 않는다.
 *
 * 무엇을 잃고 무엇이 남는지가 진짜 git 과 같은지는 fixtures/discard.json(crates/pw-git `commit::tests::discard_fixture`)이 본다.
 */
export function rollbackPlan(
  chosen: readonly CommitItem[],
  untracked: readonly string[],
  submodules: ReadonlySet<string> = new Set(),
): RollbackPlan {
  const staged = chosen.filter((i) => i.group === "staged");
  const unstaging = new Set(staged.map((i) => i.path));
  const entries = new Map<string, GitStatusEntry>();
  for (const i of chosen) entries.set(i.path, i.entry);
  const outside = new Set(untracked);
  const changes: GitStatusEntry[] = [];
  const overwritten = new Set<string>();
  const kept: string[] = [];
  const keptWithoutStaged: string[] = [];
  const untouched: string[] = [];
  for (const [path, e] of entries) {
    if (submodules.has(path)) {
      untouched.push(path);
      continue;
    }
    const unstage = unstaging.has(path);
    const keeps = unstage
      ? NEW_IN_INDEX.has(e.staged) && e.unstaged !== "deleted"
      : e.unstaged === "added";
    // 스테이징을 푸는 새 파일인데 작업 트리가 그와 다르면 index 의 내용은 어디에도 남지 않는다.
    const stagedLost = keeps && unstage && e.unstaged === "modified";
    if (keeps) kept.push(path);
    if (stagedLost) keptWithoutStaged.push(path);
    if (!keeps || stagedLost || (unstage && e.staged === "renamed")) changes.push(e);
    if (unstage && e.origPath && e.staged === "renamed" && outside.has(e.origPath))
      overwritten.add(e.origPath);
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    unstage: unstagePaths(staged),
    discard: unstagePaths(chosen).sort(order),
    lost: {
      changes: changes.sort((a, b) => order(a.path, b.path)),
      overwritten: [...overwritten].sort(order),
    },
    kept: kept.sort(order),
    keptWithoutStaged: keptWithoutStaged.sort(order),
    untouched: untouched.sort(order),
  };
}

/**
 * 템플릿(`commit.template`)에서 온 주석 줄을 걷는다: 메시지의 줄 중 템플릿의 주석 글자(`core.commentChar`, 기본 `#`)로 시작하는 줄과
 * 글자 그대로 같은 것만. 커밋은
 * `git commit -F -` 라 git 의 기본 정리(`whitespace`)가 주석 줄을 남긴다 — 사람이 손대지 않은 템플릿 안내문이 커밋 메시지에 들지
 * 않게 한다. 사람이 쓴 `#` 줄(`#123 고침`)은 템플릿에 없으면 남는다.
 */
export function withoutTemplateComments(
  message: string,
  template: string | undefined,
  commentChar = "#",
): string {
  if (!template) return message;
  const comments = new Set(
    template
      .replaceAll("\r\n", "\n")
      .split("\n")
      .filter((l) => l.startsWith(commentChar)),
  );
  if (comments.size === 0) return message;
  return message
    .split("\n")
    .filter((l) => !comments.has(l.replace(/\r$/, "")))
    .join("\n")
    .replace(/\n+$/, "\n");
}

/**
 * 템플릿을 손대지 않았다: 템플릿 주석을 걷은 메시지가 템플릿에서 주석을 걷은 것과 같다(앞뒤 공백 무시). git 은 이때 「메시지를 고치지
 * 않았다」 로 커밋하지 않는다 — 창도 부르지 않는다.
 */
export function templateUnedited(
  message: string,
  template: string | undefined,
  commentChar = "#",
): boolean {
  if (!template) return false;
  const clean = (text: string) => withoutTemplateComments(text, template, commentChar).trim();
  return clean(message.replaceAll("\r\n", "\n")) === clean(template.replaceAll("\r\n", "\n"));
}

/** 고른 것에 Space 를 눌렀을 때 바꿀 항목: 스테이징하지 않은 것이 하나라도 있으면 그것들만 스테이징하고, 없으면 모두 푼다. */
export function toggleTargets(items: readonly CommitItem[]): CommitItem[] {
  const rest = items.filter((i) => i.group === "changes" || i.group === "untracked");
  return rest.length > 0 ? rest : items.filter((i) => i.group === "staged");
}

/** 목록에 보이는 줄(많으면 줄인다). */
export function listLines(lines: readonly string[], max: number, more: (n: number) => string) {
  const shown = lines.slice(0, max);
  if (lines.length > max) shown.push(more(lines.length - max));
  return shown.join("\n");
}
