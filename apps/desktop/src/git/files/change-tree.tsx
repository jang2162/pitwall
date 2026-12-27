// 바뀐 파일 트리 — Git 로그의 커밋 상세(합친 변경 포함) · 커밋 상세 탭 · 두 커밋 비교 탭이 함께 쓴다(10-ui.md 「파일 목록」).
//
// - 폴더로 묶고 하나뿐인 하위 폴더는 이어 붙인다(`src/git`, IntelliJ 와 같다). 폴더를 누르면 접고, 접히면 그 안의 파일은 고른 것에서
//   빠진다(보이지 않는 파일에 동작이 닿지 않게). 폴더를 우클릭하면 그 아래 파일을 모두 고른다.
// - 여럿 고르기는 selection.ts, 우클릭 메뉴와 단축키는 file-menu.tsx 다. 행이 많아도 보이는 것만 그린다(TanStack Virtual).

import type { DiffFile } from "@pitwall/rpc-client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useId, useMemo, useRef, useState } from "react";

import { keymapPlatform } from "../../keymap/platform";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../../ui/focus-ring";
import { type ListedFile, useFileList } from "./file-menu";
import { keep, move, moveOf, NOTHING, pick, pickAll, pickMode, type Picked } from "./selection";
import { pageDocument } from "../../window/app-windows";

/** 트리에 두는 파일: 단일 커밋의 `DiffFile` 과 합친 변경의 `CombinedFile` 이 함께 갖는 칸. */
export type TreeFile = Pick<DiffFile, "status" | "path" | "oldPath" | "generated">;

const STATUS: Record<DiffFile["status"], { letter: string; tone: string }> = {
  added: { letter: "A", tone: "text-git-added" },
  modified: { letter: "M", tone: "text-git-modified" },
  deleted: { letter: "D", tone: "text-git-deleted" },
  renamed: { letter: "R", tone: "text-git-renamed" },
  typeChanged: { letter: "T", tone: "text-git-modified" },
};

export interface TreeRow<F extends TreeFile = TreeFile> {
  key: string;
  depth: number;
  name: string;
  /** 폴더 행이면 없다. */
  file?: F;
  /** 폴더 행의 경로(접음 열쇠). */
  dir?: string;
}

interface Dir<F> {
  dirs: Map<string, Dir<F>>;
  files: F[];
}

// 파일이 수천 개면 `localeCompare` 는 부를 때마다 규칙을 다시 찾아 느리다.
const { compare } = new Intl.Collator();

/** 경로들의 트리 행(폴더 먼저, 이름순). 접힌 폴더의 안은 빼고, 하나뿐인 하위 폴더는 이어 붙인다. */
export function treeRows<F extends TreeFile>(
  files: readonly F[],
  collapsed: ReadonlySet<string>,
): TreeRow<F>[] {
  const root: Dir<F> = { dirs: new Map(), files: [] };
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
  const rows: TreeRow<F>[] = [];
  /** UTF-8 이 아닌 이름은 다른 파일이라도 같은 글이 될 수 있다. */
  const used = new Map<string, number>();
  const walk = (dir: Dir<F>, prefix: string, depth: number) => {
    for (const name of [...dir.dirs.keys()].sort(compare)) {
      let child = dir.dirs.get(name)!;
      let label = name;
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [only, next] = [...child.dirs][0]!;
        label = `${label}/${only}`;
        child = next;
      }
      const path = prefix ? `${prefix}/${label}` : label;
      rows.push({ key: `d:${path}`, depth, name: label, dir: path });
      if (!collapsed.has(path)) walk(child, path, depth + 1);
    }
    for (const file of [...dir.files].sort((a, b) => compare(a.path, b.path))) {
      const n = used.get(file.path) ?? 0;
      used.set(file.path, n + 1);
      rows.push({
        key: n === 0 ? `f:${file.path}` : `f:${file.path}\0${n}`,
        depth,
        name: file.path.slice(file.path.lastIndexOf("/") + 1),
        file,
      });
    }
  };
  walk(root, "", 0);
  return rows;
}

const ROW = 22;

export function ChangeTree<F extends TreeFile>({
  files,
  label,
  worktree,
  listed,
  marks,
  generated,
  initial,
  onLead,
  onOpen,
}: {
  files: readonly F[];
  /** 트리의 접근성 이름. */
  label: string;
  worktree: string | undefined;
  /** 메뉴 · 단축키가 그 파일로 할 수 있는 일(file-menu.tsx). */
  listed(file: F): ListedFile;
  /** 상태 글자의 자리: 이름 앞 · 줄 끝. */
  marks: "start" | "end";
  /** 생성 파일의 꼬리표(줄 끝). 없으면 흐리게만 한다. */
  generated?: string;
  /** 처음에 고를 파일의 경로. */
  initial?: string | undefined;
  /** 마지막으로 고른 파일이 바뀌었다. */
  onLead?(file: F): void;
  /** 더블클릭 · Enter. */
  onOpen?(file: F): void;
}) {
  const mac = keymapPlatform(navigator.userAgent) === "mac";
  const id = useId();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(() => treeRows(files, collapsed), [files, collapsed]);
  const { keys, byKey } = useMemo(() => {
    const byKey = new Map(rows.flatMap((r) => (r.file ? [[r.key, r.file] as const] : [])));
    return { keys: [...byKey.keys()], byKey };
  }, [rows]);
  const [state, setState] = useState<Picked>(() =>
    initial === undefined ? NOTHING : pick(keys, NOTHING, `f:${initial}`, "single"),
  );
  // 목록이 바뀌거나 폴더를 접어 보이지 않게 된 파일은 고른 것이 아니다.
  const picked = useMemo(() => keep(state, (k) => byKey.has(k)), [state, byKey]);
  const chosen = useMemo(() => new Set(picked.selected), [picked]);
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 10,
    // 시험 환경(크기를 재지 못함)에서도 앞 행들이 그려지게 처음 높이를 준다.
    initialRect: { width: 280, height: 600 },
  });

  const set = (next: Picked, file = byKey.get(next.lead ?? "")) => {
    setState(next);
    if (file && next.lead !== picked.lead) onLead?.(file);
  };
  const request = (of: Picked = picked) => {
    // 고른 차례가 아니라 보이는 차례로 준다(복사한 줄의 차례).
    const wanted = of === picked ? chosen : new Set(of.selected);
    return {
      files: keys.flatMap((k) => (wanted.has(k) ? [listed(byKey.get(k)!)] : [])),
      worktree,
    };
  };
  const list = useFileList(request, () => set(pickAll(keys, picked)));
  const rowOf = (key: string | undefined) => rows.findIndex((r) => r.key === key);
  const domId = (index: number) => `${id}-${index}`;

  /** 폴더 아래의 파일을 모두 고르고 그것의 메뉴를 연다. 접혀 있으면 펼친다 — 고른 것이 보이게. */
  const openFolderMenu = (e: MouseEvent, dir: string) => {
    const open = new Set([...collapsed].filter((c) => c !== dir && !c.startsWith(`${dir}/`)));
    const inside = treeRows(files, open).filter((r) => r.file?.path.startsWith(`${dir}/`));
    if (open.size !== collapsed.size) setCollapsed(open);
    const selected = inside.map((r) => r.key);
    set({ selected, anchor: selected[0], lead: selected[0] }, inside[0]?.file);
    list.openMenu(e, null, { files: inside.map((r) => listed(r.file!)), worktree });
  };

  const leadRow = rowOf(picked.lead);
  const onKeyDown = (e: KeyboardEvent) => {
    if (list.openMenu(e, pageDocument.getElementById(domId(leadRow)))) {
      e.preventDefault();
      return;
    }
    const to = moveOf(e);
    if (to) {
      const next = move(keys, picked, to, e.shiftKey);
      if (next) {
        set(next);
        virtual.scrollToIndex(rowOf(next.lead));
      }
    } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && picked.lead !== undefined)
      onOpen?.(byKey.get(picked.lead)!);
    else return;
    e.preventDefault();
  };

  return (
    <div className={`min-h-0 flex-1 ${FOCUS_FRAME}`}>
      <div
        ref={scroller}
        role="tree"
        tabIndex={0}
        aria-label={label}
        aria-multiselectable
        aria-activedescendant={leadRow >= 0 ? domId(leadRow) : undefined}
        data-git-changes-tree=""
        {...list.listProps}
        onKeyDown={onKeyDown}
        className={`h-full overflow-auto ${FOCUS_FRAME_CHILD}`}
      >
        <div role="presentation" style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index]!;
            const style = {
              position: "absolute" as const,
              top: 0,
              left: 0,
              right: 0,
              height: ROW,
              transform: `translateY(${item.start}px)`,
              paddingLeft: 6 + row.depth * 14,
            };
            const { dir, file } = row;
            if (dir !== undefined || !file) {
              const open = !collapsed.has(dir!);
              return (
                <div
                  key={row.key}
                  role="treeitem"
                  aria-expanded={open}
                  style={style}
                  onClick={() =>
                    setCollapsed((s) => {
                      const next = new Set(s);
                      if (open) next.add(dir!);
                      else next.delete(dir!);
                      return next;
                    })
                  }
                  onContextMenu={(e) => openFolderMenu(e, dir!)}
                  className="flex cursor-default items-center gap-1 truncate text-ui-muted-foreground hover:bg-ui-hover"
                >
                  {open ? (
                    <ChevronDown size={12} aria-hidden />
                  ) : (
                    <ChevronRight size={12} aria-hidden />
                  )}
                  {row.name}
                </div>
              );
            }
            const mark = STATUS[file.status];
            const active = chosen.has(row.key);
            const letter = (
              <span
                className={`flex-none font-mono ${marks === "start" ? "text-ui-xs" : "ml-auto"} ${mark.tone}`}
              >
                {mark.letter}
              </span>
            );
            return (
              <div
                key={row.key}
                id={domId(item.index)}
                role="treeitem"
                aria-selected={active}
                data-git-change-path={file.path}
                title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                style={style}
                onClick={(e) => set(pick(keys, picked, row.key, pickMode(e, mac)))}
                onDoubleClick={(e) => {
                  if (pickMode(e, mac) === "single") onOpen?.(file);
                }}
                onContextMenu={(e) => {
                  // 고른 것 위에서 누르면 고른 것 전부, 밖이면 그 줄만.
                  const of = active ? picked : pick(keys, picked, row.key, "single");
                  if (!active) set(of);
                  list.openMenu(e, null, request(of));
                }}
                className={`flex cursor-default items-center gap-1.5 truncate pr-2 ${active ? "bg-ui-active" : "hover:bg-ui-hover"} ${file.generated ? "text-ui-muted-foreground" : ""}`}
              >
                <span className="w-3 flex-none" />
                {marks === "start" && letter}
                <span className="truncate">{row.name}</span>
                {marks === "end" && letter}
                {file.generated && generated && (
                  <span className="flex-none text-ui-sm">{generated}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
