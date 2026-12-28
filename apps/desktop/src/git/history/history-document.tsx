// 파일 히스토리 문서(F5-16, 13-m2-plan M2-18 — 10-ui.md 「에디터 영역 문서 타입」 의 파일 히스토리 행): 에디터 탭 하나에 위는 그
// 파일의 커밋 목록, 아래는 고른 커밋에서의 그 파일 diff.
//
// - 목록은 `git.fileHistory`(M2-05 — `git log --follow` 와 같은 커밋 · 차례 · 그때 경로)이고 HEAD 에서 시작한다. HEAD 가 움직이면
//   (`git.refsChanged`, 이 창의 `git.watch` 가 낸다) 다시 받는다 — 고른 커밋은 해시로 남는다. 보이는 행만 그린다(TanStack Virtual).
// - 행: 바뀜 글자(A · M · D · R · C · T, 색 + 글자) · 짧은 해시 · 제목 · 작성자 · 날짜. 이름이 바뀐(복사된) 커밋은 「이름 바뀜 옛 →
//   새」 를 단다(`git.renamed` 색). 그때 경로가 지금 경로와 다른 행은 툴팁에 그 경로를 적는다.
// - diff 는 M2-15 의 diff 뷰(changes-view.tsx)다: 그 커밋과 첫 부모(루트 커밋은 빈 트리)를 **그 커밋에서의 경로**(이름 바뀜이면
//   옛 경로도)로 거른 `git.diff`. 더블클릭 · `Enter` 는 같은 diff 를 탭으로 연다(params.git 의 `diff`).
// - 여럿 고르기는 ⌘클릭 · ⇧클릭 · ⇧화살표다. 둘을 고르면 아래에 두 버전의 차이를 보인다(옛것 → 새것, 저마다 그때 경로로).
// - 우클릭: 선택한 두 버전 비교 · Git 로그에서 선택(`git.log.reveal`) · 커밋 상세(`git.showCommit`) · diff 탭 · 리비전의 파일(`git.openRevisionFile`,
//   지운 커밋은 끈다) · 해시 복사. 다른 행의 액션은 이 창에 있을 때만 둔다(`isAvailable`).

import { useI18n } from "../../i18n/i18n-provider";
import type { FileChangeKind, FileHistoryRow } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useEditorWorkspace } from "../../editor/editor-workspace";
import { useKeymap } from "../../keymap/keymap-provider";
import { keymapPlatform } from "../../keymap/platform";
import { FOCUS_RING_THIN } from "../../ui/focus-ring";
import { Split } from "../../ui/split";
import { useProjectStrings } from "../../layout/strings";
import { useNotify } from "../../notifications/notifications";
import { useHost, targetProjectId } from "../../rpc/host";
import { ChangesView } from "../documents/changes-view";
import { openGitDocument } from "../documents/git-documents";
import { type FileRequest, useFileList } from "../files/file-menu";
import {
  keep,
  NOTHING,
  pick,
  pickAll,
  type Picked,
  type PickMode,
  pickMode,
} from "../../ui/tree/selection";
import type { GitDocumentSpec } from "../documents/spec";
import { HistoryModel, type HistorySource } from "./history-model";
import { type GitHistoryStrings, useGitHistoryStrings } from "./strings";
import { MenuItem } from "../../ui/context-menu";

/** 목록 행 높이(px). */
export const ROW_HEIGHT = 22;

const short = (hash: string) => hash.slice(0, 7);
const baseName = (path: string) => path.split("/").pop() ?? path;

const CHANGE: Record<FileChangeKind, { letter: string; tone: string }> = {
  added: { letter: "A", tone: "text-git-added" },
  modified: { letter: "M", tone: "text-git-modified" },
  deleted: { letter: "D", tone: "text-git-deleted" },
  renamed: { letter: "R", tone: "text-git-renamed" },
  copied: { letter: "C", tone: "text-git-added" },
  typeChanged: { letter: "T", tone: "text-git-modified" },
};

/** 커밋 시각(유닉스 초)을 고른 UI 언어로 쓰는 함수(07-extensibility.md 「UI 언어 (i18n)」 — 시스템 로캘이 아니다). */
function useFormatDate(): (seconds: number) => string {
  const locale = useI18n().locales[0];
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
    return (seconds: number) => format.format(new Date(seconds * 1000));
  }, [locale]);
}

/** 그 커밋의 그 파일 diff(params.git 의 `diff` — 첫 부모와, 그때 경로로). */
export function rowDiffSpec(row: FileHistoryRow): GitDocumentSpec {
  return {
    kind: "diff",
    to: { kind: "commit", rev: row.hash },
    path: row.path,
    ...(row.oldPath !== null && { oldPath: row.oldPath }),
  };
}

/** 그 커밋에서 `git.diff` 를 거를 경로: 그때 경로와 이름 바뀜 · 복사의 원래 경로. */
export function rowPaths(row: FileHistoryRow): string[] {
  return row.oldPath !== null ? [row.path, row.oldPath] : [row.path];
}

/** 두 버전의 차이. `rows` 는 목록 차례(새것부터)다. */
export function versionsSpec(
  rows: readonly [FileHistoryRow, FileHistoryRow],
): Extract<GitDocumentSpec, { kind: "pair" }> {
  const [newer, older] = rows;
  return {
    kind: "pair",
    from: { kind: "commit", rev: older.hash },
    to: { kind: "commit", rev: newer.hash },
    oldPath: older.path,
    path: newer.path,
  };
}

function RenameNote({ row, strings: T }: { row: FileHistoryRow; strings: GitHistoryStrings }) {
  if (row.oldPath === null) return null;
  const text =
    row.change === "copied" ? T.copied(row.oldPath, row.path) : T.renamed(row.oldPath, row.path);
  return (
    <span data-git-history-rename="" className="min-w-0 shrink truncate text-git-renamed">
      {text}
    </span>
  );
}

function HistoryRow({
  row,
  selected,
  current,
  start,
  strings: T,
  onSelect,
  onOpen,
}: {
  row: FileHistoryRow;
  selected: boolean;
  /** 지금(목록 맨 위) 경로. 다르면 툴팁에 그때 경로를 적는다. */
  current: string | undefined;
  start: number;
  strings: GitHistoryStrings;
  onSelect(row: FileHistoryRow, mode: PickMode): void;
  onOpen(row: FileHistoryRow): void;
}) {
  const formatDate = useFormatDate();
  const mac = keymapPlatform(navigator.userAgent) === "mac";
  const change = CHANGE[row.change];
  return (
    <div
      id={`git-history-${row.hash}`}
      role="option"
      aria-selected={selected}
      data-git-history-row={row.hash}
      data-path={row.path}
      title={row.path !== current ? T.pathAt(row.path) : undefined}
      onPointerDown={(e) => {
        const mode = pickMode(e, mac);
        // 고른 줄을 우클릭하면 고른 것을 그대로 둔다.
        if (e.button === 0) onSelect(row, mode);
        else if (e.button === 2 && !selected) onSelect(row, "single");
      }}
      onDoubleClick={() => onOpen(row)}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: ROW_HEIGHT,
        transform: `translateY(${start}px)`,
      }}
      className={`flex cursor-default items-center gap-2 px-2 text-ui-sm ${
        selected ? "bg-ui-active" : "hover:bg-ui-hover"
      }`}
    >
      <span
        role="img"
        aria-label={T.change[row.change]}
        title={T.change[row.change]}
        className={`w-3 flex-none text-center font-mono font-semibold ${change.tone}`}
      >
        {change.letter}
      </span>
      <span className="flex-none font-mono text-ui-muted-foreground">{short(row.hash)}</span>
      <span className="min-w-0 flex-1 truncate">{row.subject}</span>
      <RenameNote row={row} strings={T} />
      <span className="w-[120px] flex-none truncate text-ui-muted-foreground">
        {row.authorName}
      </span>
      <span className="w-[110px] flex-none truncate text-right text-ui-muted-foreground">
        {formatDate(row.authorTime)}
      </span>
    </div>
  );
}

/** diff 칸 위의 머리: 고른 커밋의 제목 · 해시 · 작성자 · 그때 경로. */
function CommitLine({ row, strings: T }: { row: FileHistoryRow; strings: GitHistoryStrings }) {
  const formatDate = useFormatDate();
  return (
    <div
      data-git-history-commit={row.hash}
      className="flex flex-none flex-wrap items-center gap-x-3 border-b border-ui-border px-3 py-1 text-ui-sm"
    >
      <span className="font-semibold text-ui-foreground">{row.subject}</span>
      <span className="font-mono text-ui-muted-foreground select-text">{short(row.hash)}</span>
      <span className="text-ui-muted-foreground">
        {row.authorName} · {formatDate(row.authorTime)}
      </span>
      <span className="font-mono text-ui-muted-foreground">{row.path}</span>
      <RenameNote row={row} strings={T} />
    </div>
  );
}

export function HistoryDocument({
  path,
  worktree,
}: {
  path: string;
  worktree: string | undefined;
}) {
  const T = useGitHistoryStrings();
  const D = useProjectStrings().git.documents;
  const P = useProjectStrings().panes;
  const { client, target } = useHost();
  const projectId = targetProjectId(target);
  const { registry } = useKeymap();
  const workspace = useEditorWorkspace();
  const notify = useNotify();
  const [model] = useState(() => new HistoryModel());
  useSyncExternalStore(model.subscribe, model.getVersion);
  // 액션이 등록 · 해제되면 다시 그린다(메뉴 항목을 둘지가 바뀐다).
  useSyncExternalStore(registry.subscribe, registry.getVersion);
  const [state, setState] = useState<Picked>(NOTHING);

  const source: HistorySource | undefined = useMemo(
    () => (client && projectId ? { client, projectId, worktree } : undefined),
    [client, projectId, worktree],
  );

  useEffect(() => () => model.dispose(), [model]);
  useEffect(() => {
    if (source) void model.load(source, path);
  }, [model, source, path]);

  // HEAD 가 움직이면(커밋 · 체크아웃 · reset) 다시 받는다.
  useEffect(() => {
    if (!source) return;
    let stopped = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    void source.client
      .subscribe(
        { projectId: source.projectId, topics: ["git.refsChanged"] },
        (event) => {
          const changed = event.payload as { worktree?: string | null } | null;
          if (stopped || (changed?.worktree ?? undefined) !== source.worktree) return;
          void model.load(source, path);
        },
        // 바뀜 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17): 다시 받는다.
        () => {
          if (!stopped) void model.load(source, path);
        },
      )
      .then(
        (s) => {
          unsubscribe = () => s.unsubscribe();
          if (stopped) void unsubscribe().catch(() => {});
        },
        (e: unknown) => console.warn("[git] file history could not follow ref changes", e),
      );
    return () => {
      stopped = true;
      void unsubscribe?.().catch(() => {});
    };
  }, [model, source, path]);

  const rows = model.rows;
  const keys = useMemo(() => rows.map((r) => r.hash), [rows]);
  // 고른 커밋은 해시로 든다. 목록에 없으면(처음 · 다시 받았더니 빠짐) 맨 위 행.
  const picked = useMemo(() => {
    const has = new Set(keys);
    const kept = keep(state, (k) => has.has(k));
    return kept.selected.length === 0 && keys[0] !== undefined
      ? pick(keys, NOTHING, keys[0], "single")
      : kept;
  }, [state, keys]);
  const chosen = useMemo(() => new Set(picked.selected), [picked]);
  const chosenRows = rows.filter((r) => chosen.has(r.hash));
  const index = Math.max(0, keys.indexOf(picked.lead ?? ""));
  const row = rows[index];
  const versions = chosenRows.length === 2 ? versionsSpec([chosenRows[0]!, chosenRows[1]!]) : null;

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    // 시험 환경(크기를 재지 못함)에서도 앞 행들이 그려지게 처음 높이를 준다.
    initialRect: { width: 800, height: 300 },
  });

  const select = (next: number, extend: boolean) => {
    const to = Math.min(rows.length - 1, Math.max(0, next));
    const key = keys[to];
    if (key === undefined) return;
    setState(pick(keys, picked, key, extend ? "range" : "single"));
    virtual.scrollToIndex(to);
  };
  const openDiff = (r: FileHistoryRow) =>
    openGitDocument(
      workspace,
      rowDiffSpec(r),
      D.revisionTitle(baseName(r.path), short(r.hash)),
      worktree,
    );
  const openVersions = (spec: NonNullable<typeof versions>) =>
    openGitDocument(
      workspace,
      spec,
      `${baseName(spec.path)} (${T.compared(short(chosenRows[1]!.hash), short(chosenRows[0]!.hash))})`,
      worktree,
    );
  const copyHashes = (of: readonly FileHistoryRow[]) =>
    void navigator.clipboard.writeText(of.map((r) => r.hash).join("\n")).then(
      () => notify({ level: "info", title: T.copiedHash }),
      (e: unknown) => console.warn("[git] could not copy", e),
    );

  /** 고른 커밋에서의 파일(그때 경로 · 그때 내용 · 그때 diff)과 커밋의 항목. */
  const request = (of: readonly FileHistoryRow[] = chosenRows): FileRequest => {
    const one = of.length === 1 ? of[0] : undefined;
    const reason = one ? undefined : T.rowMenu.one;
    return {
      worktree,
      noHistory: true,
      // 줄은 커밋이지 파일이 아니다.
      rows: [],
      files: of.map((r) => ({
        path: r.path,
        now: path,
        diff: rowDiffSpec(r),
        ...(r.change !== "deleted" && { at: { rev: r.hash, path: r.path } }),
      })),
      extra: (
        <>
          <MenuItem
            disabled={!versions || of.length !== 2}
            disabledReason={of.length === 2 ? undefined : T.rowMenu.compareTwo}
            textValue={T.rowMenu.compare}
            onSelect={() => versions && openVersions(versions)}
          >
            {T.rowMenu.compare}
          </MenuItem>
          {registry.isAvailable("git.log.reveal") && (
            <MenuItem
              disabled={!one}
              disabledReason={reason}
              textValue={T.rowMenu.reveal}
              onSelect={() => one && registry.run("git.log.reveal", { rev: one.hash })}
            >
              {T.rowMenu.reveal}
            </MenuItem>
          )}
          {registry.isAvailable("git.showCommit") && (
            <MenuItem
              disabled={!one}
              disabledReason={reason}
              textValue={T.rowMenu.showCommit}
              onSelect={() => one && registry.run("git.showCommit", { rev: one.hash })}
            >
              {T.rowMenu.showCommit}
            </MenuItem>
          )}
          <MenuItem onSelect={() => copyHashes(of)}>{T.rowMenu.copyHash}</MenuItem>
        </>
      ),
    };
  };
  const list = useFileList(
    () => request(),
    () => setState(pickAll(keys, picked)),
  );

  const page = () => Math.max(1, Math.floor((scroller.current?.clientHeight ?? 0) / ROW_HEIGHT));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (
      row &&
      list.openMenu(e, e.currentTarget.ownerDocument.getElementById(`git-history-${row.hash}`))
    )
      return;
    // 다른 키와 함께 누른 것은 키맵의 것이다(`⌘↓` 는 파일 열기).
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown") select(index + 1, e.shiftKey);
    else if (e.key === "ArrowUp") select(index - 1, e.shiftKey);
    else if (e.key === "PageDown") select(index + page(), e.shiftKey);
    else if (e.key === "PageUp") select(index - page(), e.shiftKey);
    else if (e.key === "Home") select(0, e.shiftKey);
    else if (e.key === "End") select(rows.length - 1, e.shiftKey);
    else if (e.key === "Enter" && versions) openVersions(versions);
    else if (e.key === "Enter" && row) openDiff(row);
    else return;
    e.preventDefault();
  };

  const failure =
    model.status.kind === "error"
      ? model.status.submodule !== undefined
        ? T.submodule(model.status.submodule)
        : T.failed(model.status.message)
      : undefined;
  const status =
    failure !== undefined
      ? failure
      : model.status.kind === "loading" && rows.length === 0
        ? T.loading
        : model.status.kind === "done" && rows.length === 0
          ? T.empty
          : T.count(rows.length);

  const current = rows[0]?.path;
  return (
    <div data-git-history={path} className="flex h-full min-h-0 flex-col bg-editor-background">
      <div className="flex flex-none items-center gap-2 border-b border-ui-border bg-ui-toolbar px-2 py-0.5 text-ui-sm text-ui-muted-foreground">
        <span className="min-w-0 truncate font-mono" title={path}>
          {path}
        </span>
        <span data-git-history-status="" role="status" className="ml-auto flex-none">
          {status}
        </span>
      </div>
      <Split
        direction="column"
        panes={[
          {
            key: "list",
            min: 88,
            sized: { id: "git.history", label: P.history, initial: { share: 0.38 } },
            children: (
              <div
                ref={scroller}
                role="listbox"
                aria-multiselectable
                aria-label={T.list}
                aria-activedescendant={row ? `git-history-${row.hash}` : undefined}
                tabIndex={0}
                data-git-history-list=""
                {...list.listProps}
                onKeyDown={onKeyDown}
                // 줄은 누르는 순간 골라졌다(`HistoryRow`).

                onContextMenu={(e) => {
                  const hash = (e.target as Element)
                    .closest("[role=option]")
                    ?.getAttribute("data-git-history-row");

                  const target = rows.find((r) => r.hash === hash);

                  if (target)
                    list.openMenu(
                      e,
                      null,
                      request(chosen.has(target.hash) ? chosenRows : [target]),
                    );
                  else e.preventDefault();
                }}
                className={`min-h-0 flex-1 overflow-auto ${FOCUS_RING_THIN} focus-visible:ring-inset`}
              >
                <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
                  {virtual.getVirtualItems().map((item) => {
                    const r = rows[item.index];
                    if (!r) return null;
                    return (
                      <HistoryRow
                        key={r.hash}
                        row={r}
                        selected={chosen.has(r.hash)}
                        current={current}
                        start={item.start}
                        strings={T}
                        onSelect={(x, mode) => setState(pick(keys, picked, x.hash, mode))}
                        onOpen={openDiff}
                      />
                    );
                  })}
                </div>
              </div>
            ),
          },
          {
            key: "diff",
            min: 120,
            children: versions ? (
              <ChangesView
                key={`${versions.oldPath}:${JSON.stringify([versions.from, versions.to])}`}
                from={versions.from}
                to={versions.to}
                worktree={worktree}
                pair={{ oldPath: versions.oldPath, newPath: versions.path }}
                tree={false}
                header={
                  <div
                    data-git-history-versions=""
                    className="flex-none border-b border-ui-border px-3 py-1 font-mono text-ui-sm"
                  >
                    {T.compared(short(chosenRows[1]!.hash), short(chosenRows[0]!.hash))}
                  </div>
                }
              />
            ) : row ? (
              <ChangesView
                key={row.hash}
                from={undefined}
                to={{ kind: "commit", rev: row.hash }}
                worktree={worktree}
                paths={rowPaths(row)}
                tree={false}
                header={<CommitLine row={row} strings={T} />}
              />
            ) : (
              <div
                role="status"
                className="flex h-full items-center justify-center px-4 text-center text-ui-muted-foreground"
              >
                {failure ?? (model.status.kind === "done" ? T.empty : T.pick)}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
