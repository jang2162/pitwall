// 복사 액션 `files.copy`(copy-files.ts)와, 메뉴가 부르는 같은 일.

import type { Action } from "@pitwall/keymap";
import { useCallback, useMemo, useRef } from "react";

import { useRegisterActions } from "../keymap/keymap-provider";
import { useProjectStrings } from "../layout/strings";
import { useNotify } from "../notifications/notifications";
import { type CopiedFile, copyFiles, focusedCopySource } from "./copy-files";

type Files = readonly CopiedFile[] | Promise<readonly CopiedFile[]>;

/** 고른 것을 복사하고, 이름이 바뀌었거나 넣지 못했으면 알린다. */
export function useCopyFiles(): (files: Files) => void {
  const notify = useNotify();
  const T = useProjectStrings().git.files;
  const latest = useRef({ notify, T });
  latest.current = { notify, T };
  return useCallback((files) => {
    void Promise.resolve(files)
      .then(copyFiles)
      .then(({ quoted, hidden }) => {
        const { notify, T } = latest.current;
        if (quoted > 0) notify({ level: "warning", title: T.copiedQuoted(quoted) });
        if (hidden > 0) notify({ level: "warning", title: T.copiedHidden(hidden) });
      })
      .catch((e: unknown) => {
        const { notify, T } = latest.current;
        notify({ level: "error", title: T.failed(e instanceof Error ? e.message : String(e)) });
      });
  }, []);
}

export const fileCopyAction = (label: string, copy: (files: Files) => void): Action => ({
  id: "files.copy",
  label,
  keywords: ["Copy", "Copy File", "Copy File Name"],
  enabled: () => focusedCopySource()?.any() ?? false,
  run: () => {
    const source = focusedCopySource();
    if (source) copy(source.files());
  },
});

/** 프로젝트 창에 하나 둔다. */
export function FileCopy() {
  const label = useProjectStrings().git.files.copyAction;
  const copy = useCopyFiles();
  const actions = useMemo(() => [fileCopyAction(label, copy)], [label, copy]);
  useRegisterActions(actions);
  return null;
}
