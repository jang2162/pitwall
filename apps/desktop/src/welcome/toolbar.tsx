// 새 탭 화면의 툴바(docs/design/20-project-tabs.md 「새 탭 화면 (옛 S1)」): 프로젝트 검색 칸 · [새 프로젝트…] · [폴더 열기…]. 프로젝트 탭의
// 툴바(layout/project-toolbar.tsx, styles.css `.titlebar[data-toolbar]`)와 오가며 보는 줄이라 높이 · 배경 · 글자 크기 · 검색 칸의 크기를 그
// 줄과 같게 둔다. 빈자리는 창을 끄는 손잡이다.

import { FolderOpen, Plus } from "lucide-react";
import type { Ref } from "react";

import { useFirstShortcut } from "../keymap/keymap-provider";
import { useProjectStrings } from "../layout/strings";
import { Button } from "../ui/button";
import { rovingToolbarRef } from "../ui/toolbar-keys";
import { useWelcomeStrings } from "./strings";

export function WelcomeToolbar({
  searchRef,
  readOnly,
  onNewProject,
  onOpenFolder,
}: {
  /** 검색 칸을 그릴 자리(welcome-window.tsx 가 포털로 그린다). */
  searchRef: Ref<HTMLDivElement>;
  /** 레지스트리에 쓸 수 없다. */
  readOnly: boolean;
  onNewProject(): void;
  onOpenFolder(): void;
}) {
  const T = useWelcomeStrings().buttons;
  const label = useProjectStrings().toolbar.label;
  const newProjectKey = useFirstShortcut("project.new");
  const openFolderKey = useFirstShortcut("project.openFolder");
  return (
    <div
      ref={rovingToolbarRef}
      role="toolbar"
      aria-label={label}
      data-tauri-drag-region
      className="flex h-[28px] flex-none items-center gap-1 bg-ui-toolbar px-1.5 text-ui-sm"
    >
      {/* 양옆이 같은 폭을 나눠 가져 검색 칸이 창 가운데에 온다. */}
      <div data-tauri-drag-region className="h-full flex-1" />
      <div ref={searchRef} className="relative flex w-[360px] min-w-[120px] items-center" />
      <div data-tauri-drag-region className="flex flex-1 items-center justify-end gap-1">
        <Button
          variant="ghost"
          size="bar"
          className="flex-none whitespace-nowrap"
          tooltip={T.newProject}
          shortcut={newProjectKey}
          disabled={readOnly}
          onClick={onNewProject}
        >
          <Plus size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
          {T.newProject}
        </Button>
        <Button
          variant="ghost"
          size="bar"
          className="flex-none whitespace-nowrap"
          tooltip={T.openFolder}
          shortcut={openFolderKey}
          onClick={onOpenFolder}
        >
          <FolderOpen size={13} aria-hidden className="flex-none text-ui-muted-foreground" />
          {T.openFolder}
        </Button>
      </div>
    </div>
  );
}
