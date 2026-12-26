// Git 로그의 오른쪽 커밋 상세(docs/design/13-m2-plan.md M2-14 · 10-ui.md 「Git 로그」): 커밋 하나면 변경 파일 트리(`git.diff` — 커밋 ↔
// 첫 부모) · 메시지 · 작성자 · 커미터 · 부모(누르면 그 커밋을 고른다) · 포함한 브랜치 · 태그(`git.containedIn` — 비싸서 상세를 받은 뒤
// 따로). 파일을 더블클릭 · Enter 하면 그 리비전의 파일을 읽기 전용으로 연다(M2-15 의 `git.openRevisionFile`).
// 커밋이 둘 이상이면 개수와 상관없이 그 커밋들의 합친 변경 파일 트리(`git.combinedChanges` — 파일마다 처음 바꾼 커밋의 첫 부모 →
// 마지막으로 바꾼 커밋, IntelliJ 의 다중 커밋 변경)와 맨 위에 고른 커밋 요약을 보인다. 선택이 멈춘 뒤 부르고, 바뀌면 앞 요청을
// 취소한다. 파일을 더블클릭 · Enter 하면 목록이 말하는 그 짝의 diff 를 탭으로 연다. 두 커밋 비교는 우클릭 메뉴의 「두 커밋 비교」 다.
// 생성 파일(lockfile 등)은 흐리게 「생성」 을 단다(F5-3).
//
// 고른 커밋이 바뀌면 앞 요청의 답은 버린다.

import { Button, TextButton } from "../../ui/button";
import type {
  CombinedFile,
  DiffFile,
  GitCombinedChanges,
  GitContainedIn,
  GitShow,
  RpcClient,
} from "@pitwall/rpc-client";
import { useEffect, useRef, useState } from "react";

import { useProjectStrings } from "../../layout/strings";
import { Split } from "../../ui/split";
import { listedFile } from "../documents/changes-view";
import type { GitDocumentSpec } from "../documents/spec";
import { ChangeTree } from "../files/change-tree";
import type { ListedFile } from "../files/file-menu";
import { short } from "./log-ops";
import type { GitLogStrings } from "./strings";

type PairSpec = Extract<GitDocumentSpec, { kind: "pair" }>;
type FileDiffSpec = Extract<GitDocumentSpec, { kind: "pair" | "diff" }>;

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

/** 메뉴가 합친 변경의 파일로 할 수 있는 일: 리비전은 마지막으로 바꾼 커밋(지운 파일은 바꾸기 전 커밋)의 것이다. */
function combinedListed(file: CombinedFile): ListedFile {
  const at =
    file.status !== "deleted"
      ? { rev: file.newCommit, path: file.path }
      : file.oldCommit
        ? { rev: file.oldCommit, path: file.oldPath ?? file.path }
        : undefined;
  return { path: file.path, diff: combinedDiffSpec(file), ...(at && { at }) };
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
  /** 커밋 상세 탭(M2-15 의 액션). 그 액션이 이 창에 없으면 없다 — 버튼을 두지 않는다. */
  onOpenCommit?(rev: string): void;
  /** 두 번 누른 파일의 diff 탭. 에디터 작업 공간 밖(측정 하네스)이면 없다. */
  onOpenDiff?(spec: FileDiffSpec): void;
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
  const P = useProjectStrings().panes;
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
    <div data-testid="git-log-detail" className="flex min-h-0 flex-1 flex-col text-ui-sm">
      <Split
        direction="column"
        panes={[
          {
            key: "files",
            min: 66,
            sized: { id: "git.log.files", label: P.changedFiles, initial: { share: 0.5 } },
            children: (
              <section className="flex min-h-0 flex-1 flex-col">
                {diff?.kind === "done" ? (
                  <>
                    <h3 className="flex-none px-2 py-1 font-semibold">
                      {strings.files(diff.value.length)}
                    </h3>
                    <ChangeTree
                      key={rev}
                      files={diff.value}
                      label={strings.files(diff.value.length)}
                      worktree={source?.worktree}
                      listed={(file) => listedFile(file, undefined, { kind: "commit", rev })}
                      marks="end"
                      generated={strings.generated}
                      onOpen={(file) =>
                        props.onOpenDiff?.({
                          kind: "diff",
                          to: { kind: "commit", rev },
                          path: file.path,
                          ...(file.oldPath && { oldPath: file.oldPath }),
                        })
                      }
                    />
                  </>
                ) : diff?.kind === "error" ? (
                  <p className="p-2 text-ui-danger">{strings.failed(diff.message)}</p>
                ) : (
                  <p className="p-2 text-ui-muted-foreground">{strings.filesLoading}</p>
                )}
              </section>
            ),
          },
          {
            key: "message",
            min: 66,
            children: commit && (
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-2">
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
                          <TextButton
                            key={p}
                            className="font-mono"
                            onClick={() => props.onSelectCommit(p)}
                          >
                            {short(p)}
                          </TextButton>
                        ))}
                  </dd>
                  <dt className="text-ui-muted-foreground">{strings.containedIn}</dt>
                  <dd data-testid="git-log-contained" className="flex flex-wrap gap-1">
                    {contained?.kind === "done"
                      ? contained.value.refs.length === 0
                        ? strings.containedNone
                        : contained.value.refs.map((r) => (
                            <span
                              key={r.fullName}
                              className="rounded-sm border border-ui-border px-1"
                            >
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
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

function CombinedDetail(props: CommitDetailProps) {
  const { source, selected, strings } = props;
  const P = useProjectStrings().panes;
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
    <div data-testid="git-log-combined" className="flex min-h-0 flex-1 flex-col text-ui-sm">
      <Split
        direction="column"
        panes={[
          {
            key: "commits",
            min: 48,
            sized: { id: "git.log.commits", label: P.chosenCommits, initial: { px: 120 } },
            children: (
              <section className="flex min-h-0 flex-1 flex-col">
                <h3 className="flex-none px-2 py-1 font-semibold">
                  {strings.commits(selected.length)}
                </h3>
                <ul
                  aria-label={strings.commits(selected.length)}
                  className="min-h-0 flex-1 overflow-auto px-2"
                >
                  {selected.map((hash) => (
                    <li key={hash} className="flex gap-2 truncate">
                      <TextButton
                        className="shrink-0 font-mono"
                        onClick={() => props.onSelectCommit(hash)}
                      >
                        {short(hash)}
                      </TextButton>
                      <span className="truncate">{props.subjectOf?.(hash) ?? ""}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ),
          },
          {
            key: "files",
            min: 66,
            children: (
              <section className="flex min-h-0 flex-1 flex-col">
                {changes?.kind === "done" ? (
                  <>
                    <h3 className="flex-none px-2 py-1 font-semibold">
                      {strings.files(changes.value.files.length)}
                    </h3>
                    <ChangeTree
                      key={key}
                      files={changes.value.files}
                      label={strings.files(changes.value.files.length)}
                      worktree={source?.worktree}
                      listed={combinedListed}
                      marks="end"
                      generated={strings.generated}
                      onOpen={(file: CombinedFile) => props.onOpenDiff?.(combinedDiffSpec(file))}
                    />
                  </>
                ) : changes?.kind === "error" ? (
                  <p className="p-2 text-ui-danger">{strings.failed(changes.message)}</p>
                ) : (
                  <p className="p-2 text-ui-muted-foreground">{strings.filesLoading}</p>
                )}
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}
