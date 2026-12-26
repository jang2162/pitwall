// 묶음 창(`project-b-…`)이 연 뒤 그 묶음의 체크아웃 구성이 바뀐 것(19-v1-plan V1-06). 창 연결은 연 때의 묶음으로 정해진다 — 묶음
// 창은 로컬 멤버 프로젝트 범위로 연결한다(src-tauri/src/ipc.rs `window_target`). 그 묶음이 로컬 멤버를 잃으면(원격만이 됨) 또는
// 사라지면(멤버를 빼 다시 암묵 묶음이 됨) 그 연결은 옛 범위라 창 상태를 엉뚱한 자리로 겨눈다(Host 는 거절한다 — pw-core
// `Registry::may_write_project_state`). 그래서:
//
// - 창은 연 때의 묶음 보기(로컬 멤버 · 묶음)를 붙잡는다 — 아래 기능이 그 순간 무너지지 않고, 미저장 편집을 사람이 볼 수 있다.
// - 배너 「이 프로젝트의 체크아웃 구성이 바뀌었다 [다시 열기]」 를 띄우고, 그동안 창 상태를 쓰지 않는다(project-state.ts `stop`).
// - [다시 열기]: 남은 실행 · 미저장 편집을 창 닫기처럼 묻고, 탭 묶음을 상태에 적어 그 상태와 함께 지금 묶음 id(묶음이 사라졌으면
//   옛 로컬 멤버가 든 묶음 — 대개 그 로컬 프로젝트의 암묵 묶음)로 다시 연다(src-tauri/src/launch.rs `reopen_bundle_window`).
//
// 로컬 프로젝트 id 창(`project-<로컬 id>`)이 보던 행 있는 묶음이 바뀌는 것은 여기서 다루지 않는다 — 그 창의 연결 범위(그 로컬
// 프로젝트)와 창 상태 자리는 그대로 맞다.

import type { ProjectBundle } from "@pitwall/rpc-client";
import { TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";

import {
  useWindowBundles,
  useWindowProject,
  windowBundle,
  type WindowProject,
} from "../checkout/checkout-hosts";
import { Button } from "../ui/button";
import { tooltipAttributes } from "../ui/tooltip-dom";
import { useProjectStrings } from "./strings";

/** 바뀐 묶음 창: 다시 열 곳. 갈 곳을 모르면(옛 로컬 멤버도 사라짐) 없다 — 그때는 다시 열기를 내지 않는다. */
export interface BundleChange {
  target: string | undefined;
}

/** 연 때의 보기와 지금 묶음을 견준다. 로컬 멤버를 잃었거나 묶음이 사라졌으면 바뀐 것이다. */
export function bundleChange(
  first: WindowProject,
  now: WindowProject,
  bundles: readonly ProjectBundle[] | undefined,
): BundleChange | undefined {
  if (!first.bundleWindow || first.localProject === undefined || !now.settled) return undefined;
  if (now.bundle !== undefined && now.localProject === first.localProject) return undefined;
  // 묶음 목록을 다시 읽는 사이(아직 없음)는 바뀐 것으로 보지 않는다.
  if (now.bundle === undefined && bundles === undefined) return undefined;
  const target = now.bundle?.id ?? windowBundle(bundles, first.localProject)?.id;
  return { target };
}

/**
 * 창 id 의 묶음 보기. 묶음 창의 묶음이 바뀌면 연 때의 보기를 붙잡고 `change` 를 낸다(머리 주석). 한 번 바뀌면 다시 열 때까지 그대로다.
 */
export function usePinnedWindowProject(windowId: string | undefined): {
  windowProject: WindowProject;
  change: BundleChange | undefined;
} {
  const now = useWindowProject(windowId);
  const bundles = useWindowBundles();
  const first = useRef<WindowProject | undefined>(undefined);
  const [change, setChange] = useState<BundleChange>();
  if (first.current === undefined && now.settled && now.bundle !== undefined) first.current = now;
  const found = change ?? (first.current ? bundleChange(first.current, now, bundles) : undefined);
  if (found !== undefined && change === undefined) setChange(found);
  return { windowProject: found && first.current ? first.current : now, change: found };
}

/** 배너. [다시 열기] 는 `reopen` 이 끝날 때까지 누를 수 없다. */
export function BundleChangeBanner({
  change,
  reopen,
}: {
  change: BundleChange;
  reopen?: () => Promise<void>;
}) {
  const T = useProjectStrings().bundleChanged;
  const [busy, setBusy] = useState(false);
  return (
    <div
      role="alert"
      data-testid="bundle-changed"
      className="flex flex-none items-center gap-2 border-b border-ui-border bg-ui-panel px-3 py-1 text-ui-foreground"
    >
      <TriangleAlert size={12} aria-hidden className="flex-none" />
      <span className="min-w-0 flex-1 truncate" {...tooltipAttributes(T.text)}>
        {T.text}
      </span>
      {change.target !== undefined && reopen && (
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void reopen().finally(() => setBusy(false));
          }}
        >
          {T.reopen}
        </Button>
      )}
    </div>
  );
}
