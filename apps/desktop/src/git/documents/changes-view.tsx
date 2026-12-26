// 바뀐 파일 트리 + 고른 파일의 diff(커밋 상세 · 두 커밋 비교가 함께 쓴다, 10-ui.md 「에디터 영역 문서 타입」 의 커밋 상세 행).
//
// - 트리는 git/files/change-tree.tsx 다. 처음에는 첫 파일을 고르고, 여럿을 고르면 마지막에 고른 파일의 diff 를 보인다.
// - 파일 diff 의 접기(13-m2-plan M2-04 · F5-3): 생성 파일(`generated` — `Cargo.lock` 등 Linguist 규칙 · `linguist-generated`)은 접힌
//   채로 열고 [펼치기]로 연다(문서마다 기억한다). 너무 큰 파일(`tooLarge`)은 hunk 가 없어 「너무 큼」. 응답 상한에 걸려 hunk 가 빠진
//   파일(`hunksOmitted`)은 고를 때 그 파일만 다시 묻는다. 바이너리 · 서브모듈 포인터 · 읽지 못함은 그 까닭을 보인다.
// - 위 막대: 보기(나란히 / 통합 — 창 안에서 모든 diff 가 함께 쓴다), 공백 무시(이 문서의 `git.diff` 를 `ignoreWhitespace` 로 다시
//   묻는다), 이전 · 다음 차이(`⇧F7` · `F7` 과 같다).
// - 코드 글꼴(`[editor] font_family` · `font_size`)을 diff 뷰에 넘긴다. 확장 지점(`slots`)과 다시 읽기(`reloadKey`)는 커밋 툴 윈도우의
//   미리보기(M2-16 — git/commit/staging-changes.tsx)가 쓴다.

import type { DiffFile, DiffSide, GitDiff, GitDiffPair } from "@pitwall/rpc-client";
import { Checkbox, Segment, SegmentedControl } from "@develma/ui";
import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { create } from "zustand";

import { useEditorFont } from "../../editor/editor-font";
import { type ProjectStrings, useProjectStrings } from "../../layout/strings";
import { Button } from "../../ui/button";
import { Split } from "../../ui/split";
import {
  type DiffContent,
  type DiffController,
  type DiffMode,
  DiffView,
  type DiffViewSlots,
} from "../diff/diff-view";
import { ChangeTree } from "../files/change-tree";
import type { ListedFile } from "../files/file-menu";
import { gitDocumentSource, loadFileTexts, sidesOf } from "./source";

/** 창 안 diff 뷰가 함께 쓰는 보기(나란히 · 통합). 기억하지 않는다 — 창을 새로 열면 나란히. */
export const diffPreferences = create<{ mode: DiffMode }>(() => ({ mode: "split" }));

type DocStrings = ProjectStrings["git"]["documents"];

function Notice({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div
      role="status"
      className="flex h-full flex-col items-center justify-center gap-2 bg-editor-background px-4 text-center text-ui-muted-foreground"
    >
      <p>{text}</p>
      {children}
    </div>
  );
}

const short = (hash: string | null | undefined) => (hash ? hash.slice(0, 7) : "");

/** 파일 머리의 부가 설명(이름 바뀜 · 모드). */
function fileFacts(file: DiffFile, T: DocStrings["diff"]): string[] {
  const facts: string[] = [];
  if (file.oldPath) facts.push(T.renamed(file.oldPath));
  if (file.oldMode && file.newMode && file.oldMode !== file.newMode)
    facts.push(T.modeChange(file.oldMode, file.newMode));
  return facts;
}

type Loaded =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "unreadable" }
  | { kind: "ready"; content: DiffContent };

/** 고른 파일 하나의 diff(접기 · 안내 · 내용 읽기). */
function FileDiffPane({
  diff,
  file,
  from,
  to,
  worktree,
  pair,
  ignoreWhitespace,
  expanded,
  onExpand,
  onController,
  slots,
}: {
  diff: GitDiff;
  file: DiffFile;
  from: DiffSide | undefined;
  to: DiffSide;
  worktree: string | undefined;
  pair: GitDiffPair | undefined;
  ignoreWhitespace: boolean;
  expanded: boolean;
  onExpand(): void;
  onController(c: DiffController | undefined): void;
  slots?: DiffViewSlots;
}) {
  const T = useProjectStrings().git.documents;
  const source = gitDocumentSource((s) => s.source);
  const mode = diffPreferences((s) => s.mode);
  const font = useEditorFont();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const collapsedGenerated = file.generated && !expanded;
  const skip =
    collapsedGenerated ||
    file.binary ||
    file.tooLarge ||
    file.submodule !== null ||
    file.error !== null;

  useEffect(() => {
    if (skip || !source) return;
    let current = true;
    setLoaded({ kind: "loading" });
    void (async () => {
      let target = file;
      let base = diff;
      if (file.hunksOmitted) {
        // 응답 상한에 걸려 빠진 hunk — 그 파일만 다시 묻는다(M2-04).
        base = await source.diff(
          {
            from,
            to,
            ...(pair ? { pair } : { paths: [file.path, ...(file.oldPath ? [file.oldPath] : [])] }),
            ignoreWhitespace,
          },
          worktree,
        );
        target = base.files.find((f) => f.path === file.path) ?? file;
      }
      const texts = await loadFileTexts(source, base, target, sidesOf(base, from, to), worktree);
      if (!current) return;
      if (texts.old.kind !== "text" || texts.new.kind !== "text") {
        setLoaded({ kind: "unreadable" });
        return;
      }
      setLoaded({
        kind: "ready",
        content: {
          file: target,
          oldText: texts.old.text,
          newText: texts.new.text,
          language: texts.old.highlight && texts.new.highlight ? texts.language : null,
        },
      });
    })().catch((e: unknown) => {
      if (current)
        setLoaded({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      current = false;
    };
    // `pair` 는 `diff` 를 물은 것과 같다 — 바뀌면 `diff` 도 새로 온다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff, file, from, to, worktree, ignoreWhitespace, skip, source]);

  const resizeLabel = useProjectStrings().panes.diffOld;
  const phrases = useMemo(() => ({ "$ unchanged lines": T.diff.unchangedLines }), [T]);

  let body: ReactNode;
  if (file.error !== null) body = <Notice text={T.diff.error(file.error)} />;
  else if (file.submodule)
    body = (
      <Notice
        text={T.diff.submodule(
          short(file.submodule.old) || T.diff.submoduleNone,
          // 작업 트리 쪽 서브모듈 안에 커밋하지 않은 변경이 있으면 git 처럼 `-dirty` 를 붙인다(M2-16).
          (short(file.submodule.new) || T.diff.submoduleNone) +
            (file.submodule.dirty ? "-dirty" : ""),
        )}
      />
    );
  else if (file.binary) body = <Notice text={T.diff.binary} />;
  else if (file.tooLarge) body = <Notice text={T.diff.tooLarge} />;
  else if (collapsedGenerated)
    body = (
      <Notice text={T.diff.generated(file.added, file.removed)}>
        <Button data-git-expand="" onClick={onExpand}>
          {T.diff.expand}
        </Button>
      </Notice>
    );
  else if (loaded.kind === "loading") body = <Notice text={T.loading} />;
  else if (loaded.kind === "failed") body = <Notice text={T.failed(loaded.message)} />;
  else if (loaded.kind === "unreadable") body = <Notice text={T.diff.sideUnreadable} />;
  else if (loaded.content.file.hunks.length === 0 && !file.hunksOmitted)
    body = <Notice text={T.diff.noContentChange} />;
  else
    body = (
      <DiffView
        content={loaded.content}
        mode={mode}
        syntax={source?.syntax}
        phrases={phrases}
        resizeLabel={resizeLabel}
        font={font}
        slots={slots}
        onController={onController}
      />
    );

  const facts = fileFacts(file, T.diff);
  return (
    <div className="flex h-full min-h-0 flex-col" data-git-file-diff={file.path}>
      {facts.length > 0 && (
        <div className="flex-none truncate border-b border-ui-border px-2 py-0.5 text-ui-sm text-ui-muted-foreground">
          {facts.join(" · ")}
        </div>
      )}
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

function DiffToolbar({
  ignoreWhitespace,
  onIgnoreWhitespace,
  controller,
  path,
}: {
  ignoreWhitespace: boolean;
  onIgnoreWhitespace(value: boolean): void;
  controller: DiffController | undefined;
  path: string | undefined;
}) {
  const T = useProjectStrings().git.documents.diff;
  const mode = diffPreferences((s) => s.mode);
  return (
    <div className="flex flex-none items-center gap-2 border-b border-ui-border bg-ui-toolbar px-2 py-0.5 text-ui-sm">
      <span className="min-w-0 flex-1 truncate" title={path}>
        {path}
      </span>
      {controller && (
        <span data-git-diff-count="" className="text-ui-muted-foreground">
          {T.changes(controller.model.groups.length)}
        </span>
      )}
      <Button
        variant="ghost"
        size="icon"
        aria-label={T.previous}
        disabled={!controller}
        onClick={() => controller?.go(-1)}
      >
        <ChevronUp size={12} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={T.next}
        disabled={!controller}
        onClick={() => controller?.go(1)}
      >
        <ChevronDown size={12} aria-hidden />
      </Button>
      <span data-git-ignore-whitespace="" className="flex-none">
        <Checkbox isSelected={ignoreWhitespace} onChange={onIgnoreWhitespace}>
          <span className="text-ui-sm">{T.ignoreWhitespace}</span>
        </Checkbox>
      </span>
      <SegmentedControl
        size="sm"
        aria-label={T.mode}
        value={mode}
        onChange={(value) => diffPreferences.setState({ mode: value as DiffMode })}
      >
        <Segment value="split">{T.split}</Segment>
        <Segment value="unified">{T.unified}</Segment>
      </SegmentedControl>
    </div>
  );
}

/** 메뉴가 그 파일로 할 수 있는 일. 지운 파일은 지우기 전 커밋의 것이고, `from` 이 없으면 첫 부모다(`git.diff` 의 규칙). */
export function listedFile(
  file: Pick<DiffFile, "status" | "path" | "oldPath">,
  from: DiffSide | undefined,
  to: DiffSide,
): ListedFile {
  const rev =
    file.status !== "deleted"
      ? to.kind === "commit"
        ? to.rev
        : undefined
      : from === undefined && to.kind === "commit"
        ? `${to.rev}^`
        : from?.kind === "commit"
          ? from.rev
          : undefined;
  return {
    path: file.path,
    ...(rev !== undefined && { at: { rev, path: file.path } }),
    diff: {
      kind: "diff",
      ...(from && { from }),
      to,
      path: file.path,
      ...(file.oldPath && { oldPath: file.oldPath }),
    },
  };
}

/**
 * `git.diff { from, to }` 의 바뀐 파일과 diff. `header` 는 위에 두는 것(커밋 메시지 · 비교 머리). 파일을 다 읽은 뒤 첫 파일을 고른다.
 */
export function ChangesView({
  from,
  to,
  worktree,
  header,
  paths,
  pair,
  tree = true,
  slots,
  reloadKey,
}: {
  from: DiffSide | undefined;
  to: DiffSide;
  worktree: string | undefined;
  header?: ReactNode;
  /** 이 경로들만(`git.diff` 의 `paths`). */
  paths?: readonly string[];
  /** 이 짝 하나만(`git.diff` 의 `pair` — 이름 바뀜을 다시 찾지 않는다). `paths` 와 함께 쓰지 않는다. */
  pair?: GitDiffPair;
  /** 파일 트리를 둔다. 파일 하나의 diff 문서는 두지 않는다. */
  tree?: boolean;
  /** diff 뷰의 확장 지점. 공백 무시 여부를 받는다 — 같은 값이면 같은 객체를 돌려준다. */
  slots?: (ignoreWhitespace: boolean) => DiffViewSlots | undefined;
  /** 바뀌면 `git.diff` 를 다시 읽는다(스테이징한 뒤 등). */
  reloadKey?: unknown;
}) {
  const strings = useProjectStrings();
  const T = strings.git.documents;
  const P = strings.panes;
  const source = gitDocumentSource((s) => s.source);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "failed"; message: string } | { kind: "ready"; diff: GitDiff }
  >({ kind: "loading" });
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [controller, setController] = useState<DiffController>();

  useEffect(() => {
    if (!source) return;
    let current = true;
    source
      .diff(
        { from, to, ignoreWhitespace, ...(paths && { paths: [...paths] }), ...(pair && { pair }) },
        worktree,
      )
      .then(
        (diff) => {
          if (!current) return;
          setState({ kind: "ready", diff });
          setSelected((s) =>
            s !== undefined && diff.files.some((f) => f.path === s) ? s : diff.files[0]?.path,
          );
        },
        (e: unknown) => {
          if (current)
            setState({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
        },
      );
    return () => {
      current = false;
    };
    // `from` · `to` 는 문서마다 바뀌지 않는 값이다 — 모양으로 견준다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    source,
    JSON.stringify(from),
    JSON.stringify(to),
    JSON.stringify(paths),
    JSON.stringify(pair),
    worktree,
    ignoreWhitespace,
    reloadKey,
  ]);

  const diff = state.kind === "ready" ? state.diff : undefined;
  const file = diff?.files.find((f) => f.path === selected);
  return (
    <div className="flex h-full min-h-0 flex-col bg-editor-background">
      {header}
      <Split
        direction="row"
        panes={[
          ...(tree
            ? [
                {
                  key: "files",
                  min: 140,
                  sized: { id: "git.changes", label: P.changesTree, initial: { px: 280 } },
                  children: (
                    <>
                      <div className="flex-none border-b border-ui-border px-2 py-0.5 text-ui-sm text-ui-muted-foreground">
                        {diff
                          ? diff.files.length > 0
                            ? T.files(diff.files.length)
                            : T.noFiles
                          : T.loading}
                      </div>
                      {diff && (
                        <ChangeTree
                          files={diff.files}
                          label={T.files(diff.files.length)}
                          worktree={worktree}
                          listed={(f) => listedFile(f, from, to)}
                          marks="start"
                          initial={selected}
                          onLead={(f) => setSelected(f.path)}
                        />
                      )}
                    </>
                  ),
                },
              ]
            : []),
          {
            key: "diff",
            min: 240,
            children: (
              <div className="flex min-w-0 flex-1 flex-col">
                <DiffToolbar
                  ignoreWhitespace={ignoreWhitespace}
                  onIgnoreWhitespace={setIgnoreWhitespace}
                  controller={controller}
                  path={file?.path}
                />
                <div className="min-h-0 flex-1">
                  {state.kind === "failed" ? (
                    <Notice text={T.failed(state.message)} />
                  ) : !diff ? (
                    <Notice text={T.loading} />
                  ) : !file ? (
                    <Notice text={diff.files.length > 0 ? T.pickFile : T.noFiles} />
                  ) : (
                    <FileDiffPane
                      key={file.path}
                      diff={diff}
                      file={file}
                      from={from}
                      to={to}
                      worktree={worktree}
                      pair={pair}
                      ignoreWhitespace={ignoreWhitespace}
                      expanded={expanded.has(file.path)}
                      onExpand={() => setExpanded((s) => new Set(s).add(file.path))}
                      onController={setController}
                      slots={slots?.(ignoreWhitespace)}
                    />
                  )}
                </div>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
