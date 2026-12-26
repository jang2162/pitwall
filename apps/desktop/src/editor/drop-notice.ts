// 끈 글을 놓지 못했을 때의 알림(extensions/text-drag.ts 의 `onDropFailed`). 글을 고칠 수 있는 편집기가 모두 쓴다.

import { useCallback, useRef } from "react";

import { useProjectStrings } from "../layout/strings";
import { useNotify } from "../notifications/notifications";
import type { EditorFeatureContext } from "./extensions";

/** 함수는 편집기가 사는 동안 같다. */
export function useDropNotice(): NonNullable<EditorFeatureContext["onDropFailed"]> {
  const T = useProjectStrings().editor;
  const notify = useNotify();
  const latest = useRef({ T, notify });
  latest.current = { T, notify };
  return useCallback((result) => {
    const { T, notify } = latest.current;
    notify({ level: "warning", ...(result === "kept" ? T.dropKept : T.dropRefused) });
  }, []);
}
