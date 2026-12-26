// 외부 변경 배너(12-m1-plan M1-13, F3-6 · F4-2): 디스크의 파일이 이 탭의 문서와 달라졌을 때 텍스트 뷰어 위에 뜬다. 상태는
// 문서 모델의 `disk`(documents.ts)다 — 미저장 편집이 없으면 문서가 새 내용을 바로 받으므로 배너가 뜨지 않는다.
//
// - 바뀜(미저장이 있어 받지 않음 · 저장이 `CONFLICT`): [디스크 것 받기] [내 것 유지] [비교]. [비교] 는 뷰어 자리에 두 내용을
//   나란히(`@codemirror/merge` 의 MergeView, 왼쪽 내 것 · 오른쪽 디스크) 보인다. 읽기만 한다 — 고르는 것은 배너의 두 단추다.
// - 지워짐: 저장하면 다시 만든다는 안내와 [닫기].
// - 이름 바뀜(지워진 것과 같은 때 같은 내용의 파일이 생김): [새 이름으로 열기] [닫기].
// 같은 문서를 보는 탭마다 배너가 뜬다 — 단추는 문서에 하므로 한 탭에서 고르면 모두 걷힌다.

import { MergeView } from "@codemirror/merge";
import { EditorState, type Text } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import type { FsRead } from "@pitwall/rpc-client";
import { editorTheme } from "./extensions/theme";
import { type CSSProperties, useEffect, useRef } from "react";

import { useProjectStrings } from "../layout/strings";
import { Button } from "../ui/button";
import { useSplit } from "../ui/split";
import { tooltipAttributes } from "../ui/tooltip-dom";
import type { TextDocumentState } from "./documents";
import { useEditorWorkspace } from "./editor-workspace";
import { editorTooltips, followTab, useTooltipTab } from "./tooltip-layer";

export function DiskBanner({
  path,
  worktree,
  doc,
  comparing,
  onCompare,
}: {
  path: string;
  /** 탭의 워크트리. 새 이름도 그 워크트리로 연다. */
  worktree: string | undefined;
  doc: TextDocumentState;
  comparing: boolean;
  onCompare(): void;
}) {
  const T = useProjectStrings().editor.disk;
  const workspace = useEditorWorkspace();
  const { documents } = workspace;
  const { disk } = doc;
  if (disk.kind === "same") return null;
  const text =
    disk.kind === "changed" ? T.changed : disk.kind === "deleted" ? T.deleted : T.renamed(disk.to);
  const failed = (e: unknown) => console.warn("[editor] banner action failed", path, e);
  return (
    <div
      role="alert"
      data-testid="disk-banner"
      data-disk={disk.kind}
      className="flex flex-none flex-wrap items-center gap-2 border-b border-ui-warning bg-ui-panel px-2 py-1 text-ui-sm"
    >
      <span className="min-w-8 flex-1 truncate" {...tooltipAttributes(text)}>
        {text}
      </span>
      {disk.kind === "changed" && (
        <>
          <Button className="flex-none" onClick={() => void documents.takeDisk(path).catch(failed)}>
            {T.take}
          </Button>
          <Button className="flex-none" onClick={() => documents.keepMine(path)}>
            {T.keep}
          </Button>
          {disk.read.content.kind === "text" && (
            <Button className="flex-none" aria-pressed={comparing} onClick={onCompare}>
              {comparing ? T.compareClose : T.compare}
            </Button>
          )}
        </>
      )}
      {disk.kind === "renamed" && (
        <Button
          className="flex-none"
          onClick={() => void workspace.open({ path: disk.to, worktree })}
        >
          {T.openRenamed}
        </Button>
      )}
      {disk.kind !== "changed" && (
        <Button className="flex-none" onClick={() => documents.keepMine(path)}>
          {T.dismiss}
        </Button>
      )}
    </div>
  );
}

/** 비교의 한쪽. 쪽마다 부른다 — 툴팁 층의 호스트는 뷰마다 하나다(./tooltip-layer.ts). */
const readOnlySide = () => [
  lineNumbers(),
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  editorTheme,
  EditorView.theme({ "&": { height: "100%" } }),
  // 툴팁은 패널에 잘리지 않게 툴팁 층에.
  editorTooltips(),
];

/** 내 것(편집 중)과 디스크를 나란히. 연 순간의 두 내용을 보인다. */
export function CompareView({ mine, disk }: { mine: Text; disk: FsRead }) {
  const T = useProjectStrings().editor.disk;
  const P = useProjectStrings().panes;
  const host = useRef<HTMLDivElement>(null);
  const split = useSplit("row", [
    {
      min: 120,
      sized: { id: "git.diff", label: P.diffOld, initial: { share: 0.5 }, divides: "documents" },
    },
    { min: 120 },
  ]);
  const mineWidth = split.size("git.diff");
  const diskText = disk.content.kind === "text" ? disk.content.text : "";
  const tab = useTooltipTab();
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const view = new MergeView({
      parent,
      a: { doc: mine, extensions: readOnlySide() },
      b: { doc: diskText, extensions: readOnlySide() },
      gutter: true,
      highlightChanges: true,
    });
    view.dom.classList.add("pw-diff-split");
    // 두 쪽의 툴팁이 탭의 보임을 따른다.
    const unfollow = [view.a, view.b].map((v) => followTab(v, tab));
    return () => {
      for (const u of unfollow) u();
      view.destroy();
    };
  }, [mine, diskText, tab]);
  return (
    <div
      ref={split.root}
      data-testid="disk-compare"
      data-split="row"
      className="relative flex min-h-0 flex-1 flex-col"
      style={{ "--diff-old": mineWidth } as CSSProperties}
    >
      <div className="absolute inset-y-0 flex" style={{ left: mineWidth }}>
        {split.handle("git.diff", "start")}
      </div>
      <div
        className="grid flex-none border-b border-ui-border text-ui-sm text-ui-muted-foreground"
        style={{ gridTemplateColumns: `${mineWidth} minmax(0, 1fr)` }}
      >
        <span className="px-2 py-0.5">{T.compareMine}</span>
        <span className="px-2 py-0.5">{T.compareDisk}</span>
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-auto select-text" />
    </div>
  );
}
