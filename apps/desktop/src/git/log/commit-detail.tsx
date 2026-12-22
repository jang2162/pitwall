// Git 로그의 오른쪽 커밋 상세(docs/design/13-m2-plan.md M2-14 · 10-ui.md 「Git 로그」): 커밋 하나면 변경 파일 트리(`git.diff` — 커밋 ↔
// 첫 부모) · 메시지 · 작성자 · 커미터 · 부모(누르면 그 커밋을 고른다) · 포함한 브랜치 · 태그(`git.containedIn` — 비싸서 상세를 받은 뒤
// 따로). 파일을 더블클릭 · Enter 하면 그 리비전의 파일을 읽기 전용으로 연다(M2-15 의 `git.openRevisionFile`).
// 커밋이 둘 이상이면 개수와 상관없이 그 커밋들의 합친 변경 파일 트리(`git.combinedChanges` — 파일마다 처음 바꾼 커밋의 첫 부모 →
// 마지막으로 바꾼 커밋, IntelliJ 의 다중 커밋 변경)와 맨 위에 고른 커밋 요약을 보인다. 선택이 멈춘 뒤 부르고, 바뀌면 앞 요청을
// 취소한다. 파일을 더블클릭 · Enter 하면 목록이 말하는 그 짝의 diff 를 탭으로 연다. 두 커밋 비교는 우클릭 메뉴의 「두 커밋 비교」 다.
// 생성 파일(lockfile 등)은 흐리게 「생성」 을 단다(F5-3).
//
// 고른 커밋이 바뀌면 앞 요청의 답은 버린다.

import { Button } from "../../ui/button";
import type {
  CombinedFile,
  DiffFile,
  GitCombinedChanges,
  GitContainedIn,
  GitShow,
  RpcClient,
} from "@pitwall/rpc-client";
import { useEffect, useRef, useState } from "react";

import type { GitDocumentSpec } from "../documents/spec";
import { short } from "./log-ops";
import type { GitLogStrings } from "./strings";

type PairSpec = Extract<GitDocumentSpec, { kind: "pair" }>;

export interface DetailSource {
  client: RpcClient;
  projectId: string;
  worktree?: string;
}

type Load<T> =
  | { kind: "loading" }
  | { kind: "done"; value: T }
  | { kind: "error"; message: string };

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/**
 * `run` 을 `key` 가 바뀔 때마다 부르고 그 답을 들고 있는다. `key` 가 바뀌거나 사라지면 `signal` 을 끊고 늦게 온 답은 버린다. `delay` 를
 * 주면 `key` 가 그만큼(ms) 그대로일 때 부른다.
 */
function useLoad<T>(
  key: string | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  delay = 0,
): Load<T> | undefined {
  const [state, setState] = useState<{ key: string; load: Load<T> }>();
  // `run` 은 `key` 로 정해진다 — 렌더마다 새 함수라도 `key` 가 같으면 다시 부르지 않는다.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (key === undefined) return;
    const abort = new AbortController();
    const show = (load: Load<T>) => {
      if (!abort.signal.aborted) setState({ key, load });
    };
    const start = () => {
      runRef.current(abort.signal).then(
        (value) => show({ kind: "done", value }),
        (e: unknown) => show({ kind: "error", message: message(e) }),
      );
    };
    show({ kind: "loading" });
    const timer = delay > 0 ? setTimeout(start, delay) : undefined;
    if (timer === undefined) start();
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, delay]);
  if (key === undefined) return undefined;
  return state && state.key === key ? state.load : { kind: "loading" };
}

/** 트리에 두는 파일: 단일 커밋의 `DiffFile` 과 합친 변경의 `CombinedFile` 이 함께 갖는 칸. */
export type TreeFile = Pick<DiffFile, "status" | "path" | "oldPath" | "generated">;

/** 파일 트리의 행: 폴더(깊이)와 파일. 폴더는 한 갈래뿐이면 이어 붙인다(`src/main`). */
export type FileRow<F extends TreeFile = TreeFile> =
  | { kind: "dir"; path: string; depth: number }
  | { kind: "file"; file: F; name: string; depth: number };

export function fileRows<F extends TreeFile>(files: readonly F[]): FileRow<F>[] {
  interface Dir {
    dirs: Map<string, Dir>;
    files: F[];
  }
  const root: Dir = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      let next = dir.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.files.push(file);
  }
  const rows: FileRow<F>[] = [];
  const walk = (dir: Dir, depth: number) => {
    for (const [name, sub] of [...dir.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      let path = name;
      let at = sub;
      while (at.files.length === 0 && at.dirs.size === 1) {
        const [childName, child] = [...at.dirs][0]!;
        path = `${path}/${childName}`;
        at = child;
      }
      rows.push({ kind: "dir", path, depth });
      walk(at, depth + 1);
    }
    for (const file of dir.files)
      rows.push({ kind: "file", file, name: file.path.split("/").pop()!, depth });
  };
  walk(root, 0);
  return rows;
}

const LETTER: Record<DiffFile["status"], string> = {
  added: "A",
  deleted: "D",
  modified: "M",
  renamed: "R",
  typeChanged: "T",
};

const TONE: Record<DiffFile["status"], string> = {
  added: "text-git-added",
  deleted: "text-git-deleted",
  modified: "text-git-modified",
  renamed: "text-git-renamed",
  typeChanged: "text-git-modified",
};

function FileTree<F extends TreeFile>({
  files,
  strings,
  onOpen,
}: {
  files: readonly F[];
  strings: GitLogStrings["detail"];
  onOpen?(file: F): void;
}) {
  return (
    <ul role="tree" aria-label={strings.files(files.length)} className="text-ui-sm">
      {/* 접고 펴지 않는 고정된 목록이라 차례가 key 다 — 경로는 겹칠 수 있다(다른 폴더 아래의 같은 이름, UTF-8 이 아닌 이름). */}
      {fileRows(files).map((row, i) =>
        row.kind === "dir" ? (
          <li
            key={i}
            role="treeitem"
            aria-expanded
            className="truncate text-ui-muted-foreground"
            style={{ paddingLeft: 4 + row.depth * 12 }}
          >
            {row.path}
          </li>
        ) : (
          <li
            key={i}
            role="treeitem"
            tabIndex={0}
            title={row.file.oldPath ? `${row.file.oldPath} → ${row.file.path}` : row.file.path}
            className={`flex cursor-default items-center gap-1 truncate outline-none hover:bg-ui-hover focus:bg-ui-active ${row.file.generated ? "opacity-60" : ""}`}
            style={{ paddingLeft: 4 + row.depth * 12 }}
            onDoubleClick={() => onOpen?.(row.file)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              onOpen?.(row.file);
            }}
          >
            <span className="truncate">{row.name}</span>
            <span className={`ml-auto shrink-0 font-mono ${TONE[row.file.status]}`}>
              {LETTER[row.file.status]}
            </span>
            {row.file.generated && (
              <span className="shrink-0 text-ui-sm text-ui-muted-foreground">
                {strings.generated}
              </span>
            )}
          </li>
        ),
      )}
    </ul>
  );
}

/**
 * 합친 변경의 파일 하나를 여는 diff 문서: 목록이 말하는 짝 그대로(옛 쪽 커밋의 옛 경로 ↔ 새 쪽 커밋의 새 경로)다. 옛 쪽 커밋이 없으면
 * (루트 커밋) 빈 트리다.
 */
export function combinedDiffSpec(file: CombinedFile): PairSpec {
  return {
    kind: "pair",
    from: file.oldCommit ? { kind: "commit", rev: file.oldCommit } : { kind: "empty" },
    to: { kind: "commit", rev: file.newCommit },
    oldPath: file.oldPath ?? file.path,
    path: file.path,
  };
}

/** 한 번에 합칠 수 있는 커밋 수. Host 의 상한(crates/pw-git/src/diff/combined.rs `COMBINED_COMMITS_MAX`)과 같은 값이다. */
export const COMBINED_COMMITS_MAX = 300;

/** 여럿을 고른 뒤 합친 변경을 묻기까지 기다리는 시간. `⇧↓` 를 누르고 있거나 `⌘클릭` 을 이어 하는 동안에는 묻지 않는다. */
export const COMBINED_DELAY_MS = 200;

export interface CommitDetailProps {
  source: DetailSource | undefined;
  /** 고른 커밋(로그 차례 — 새것부터). */
  selected: readonly string[];
  strings: GitLogStrings["detail"];
  formatDate(seconds: number): string;
  onSelectCommit(hash: string): void;
  /** 그 커밋의 제목(받은 로그 행에서). 모르면 없다. */
  subjectOf?(hash: string): string | undefined;
  /** 리비전의 파일 · 커밋 상세 탭(M2-15 의 액션). 그 액션이 이 창에 없으면 없다 — 버튼을 두지 않는다. */
  onOpenFile?(rev: string, path: string): void;
  onOpenCommit?(rev: string): void;
  /** 합친 변경의 파일 diff 탭. 에디터 작업 공간 밖(측정 하네스)이면 없다. */
  onOpenDiff?(spec: PairSpec): void;
}

export function CommitDetail(props: CommitDetailProps) {
  const { selected, strings } = props;
  if (selected.length === 0)
    return <p className="p-2 text-ui-sm text-ui-muted-foreground">{strings.none}</p>;
  if (selected.length > COMBINED_COMMITS_MAX)
    return (
      <p className="p-2 text-ui-sm text-ui-muted-foreground">
        {strings.tooMany(selected.length, COMBINED_COMMITS_MAX)}
      </p>
    );
  if (selected.length > 1) return <CombinedDetail {...props} />;
  return <SingleDetail {...props} rev={selected[0]!} />;
}

function SingleDetail(props: CommitDetailProps & { rev: string }) {
  const { source, rev, strings } = props;
  const base = source
    ? { projectId: source.projectId, worktree: source.worktree ?? null }
    : undefined;
  const key = source ? rev : undefined;
  const show = useLoad<GitShow>(key, () => source!.client.call("git.show", { ...base!, rev }));
  const diff = useLoad<DiffFile[]>(key, () =>
    source!.client.call("git.diff", { ...base!, to: { kind: "commit", rev } }).then((d) => d.files),
  );
  const contained = useLoad<GitContainedIn>(show?.kind === "done" ? rev : undefined, () =>
    source!.client.call("git.containedIn", { ...base!, rev }),
  );
  if (show?.kind === "error")
    return <p className="p-2 text-ui-sm text-ui-danger">{strings.failed(show.message)}</p>;
  const commit = show?.kind === "done" ? show.value : undefined;
  return (
    <div data-testid="git-log-detail" className="flex flex-col gap-2 p-2 text-ui-sm">
      <section>
        {diff?.kind === "done" ? (
          <>
            <h3 className="font-semibold">{strings.files(diff.value.length)}</h3>
            <FileTree
              files={diff.value}
              strings={strings}
              // 지운 파일은 새 리비전에 없다 — 부모 쪽을 연다.
              onOpen={(file) =>
                props.onOpenFile?.(file.status === "deleted" ? `${rev}^` : rev, file.path)
              }
            />
          </>
        ) : diff?.kind === "error" ? (
          <p className="text-ui-danger">{strings.failed(diff.message)}</p>
        ) : (
          <p className="text-ui-muted-foreground">{strings.filesLoading}</p>
        )}
      </section>
      {commit && (
        <>
          <hr className="border-ui-border" />
          <pre className="font-sans break-words whitespace-pre-wrap select-text">
            {commit.message.trimEnd()}
          </pre>
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
            <dt className="text-ui-muted-foreground">{strings.author}</dt>
            <dd className="select-text">
              {commit.author.name} &lt;{commit.author.email}&gt; ·{" "}
              {props.formatDate(commit.author.time)}
            </dd>
            <dt className="text-ui-muted-foreground">{strings.committer}</dt>
            <dd className="select-text">
              {commit.committer.name} · {props.formatDate(commit.committer.time)}
            </dd>
            <dt className="text-ui-muted-foreground">{strings.parents}</dt>
            <dd className="flex flex-wrap gap-1">
              {commit.parents.length === 0
                ? strings.root
                : commit.parents.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className="font-mono text-ui-accent-text hover:underline"
                      onClick={() => props.onSelectCommit(p)}
                    >
                      {short(p)}
                    </button>
                  ))}
            </dd>
            <dt className="text-ui-muted-foreground">{strings.containedIn}</dt>
            <dd data-testid="git-log-contained" className="flex flex-wrap gap-1">
              {contained?.kind === "done"
                ? contained.value.refs.length === 0
                  ? strings.containedNone
                  : contained.value.refs.map((r) => (
                      <span key={r.fullName} className="rounded-sm border border-ui-border px-1">
                        {r.name}
                      </span>
                    ))
                : contained?.kind === "error"
                  ? strings.failed(contained.message)
                  : strings.containedLoading}
            </dd>
          </dl>
          {props.onOpenCommit && (
            <Button className="self-start" onClick={() => props.onOpenCommit?.(rev)}>
              {strings.openCommit}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function CombinedDetail(props: CommitDetailProps) {
  const { source, selected, strings } = props;
  const key = source ? selected.join(",") : undefined;
  const changes = useLoad<GitCombinedChanges>(
    key,
    (signal) =>
      source!.client.call(
        "git.combinedChanges",
        {
          projectId: source!.projectId,
          worktree: source!.worktree ?? null,
          commits: [...selected],
        },
        { signal },
      ),
    COMBINED_DELAY_MS,
  );
  return (
    <div data-testid="git-log-combined" className="flex flex-col gap-2 p-2 text-ui-sm">
      <section>
        <h3 className="font-semibold">{strings.commits(selected.length)}</h3>
        <ul aria-label={strings.commits(selected.length)}>
          {selected.map((hash) => (
            <li key={hash} className="flex gap-2 truncate">
              <button
                type="button"
                className="shrink-0 font-mono text-ui-accent-text hover:underline"
                onClick={() => props.onSelectCommit(hash)}
              >
                {short(hash)}
              </button>
              <span className="truncate">{props.subjectOf?.(hash) ?? ""}</span>
            </li>
          ))}
        </ul>
      </section>
      <hr className="border-ui-border" />
      <section>
        {changes?.kind === "done" ? (
          <>
            <h3 className="font-semibold">{strings.files(changes.value.files.length)}</h3>
            <FileTree
              files={changes.value.files}
              strings={strings}
              onOpen={(file: CombinedFile) => props.onOpenDiff?.(combinedDiffSpec(file))}
            />
          </>
        ) : changes?.kind === "error" ? (
          <p className="text-ui-danger">{strings.failed(changes.message)}</p>
        ) : (
          <p className="text-ui-muted-foreground">{strings.filesLoading}</p>
        )}
      </section>
    </div>
  );
}
