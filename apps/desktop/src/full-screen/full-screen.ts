// macOS 의 전체 화면에서는 신호등이 없어 맨 윗줄이 왼쪽 끝에서 시작한다(docs/design/10-ui.md 「전체 화면」). 이 웹뷰가 든 창의 상태를 문서 루트에
// 적고, 자리는 styles.css 의 `--app-traffic-lights` 가 정한다. 언제 바뀌는지는 네이티브가 고른다(src-tauri/src/full_screen.rs).

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { WINDOW_FULL_SCREEN_CHANGED_EVENT } from "../tabs/contract";
import { pageDocument } from "../window/app-windows";

/** 신호등 자리의 폭(styles.css 의 `--app-traffic-lights`). */
export const TRAFFIC_LIGHTS = 78;

const root = () => pageDocument.documentElement;

/** 창이 전체 화면이라 비우지 않은 신호등 자리. 보통 창에서의 위치를 셈할 때 더한다. */
export function missingTrafficLights(): number {
  return root().dataset.platform === "mac" && "fullScreen" in root().dataset ? TRAFFIC_LIGHTS : 0;
}

/** 페이지가 뜰 때 한 번 부른다. 사는 동안 듣는다 — 탭은 다른 창으로 옮겨 갈 수 있다. */
export async function followFullScreen() {
  let told = false;
  const apply = (on: boolean) => void root().toggleAttribute("data-full-screen", on);
  try {
    await getCurrentWebviewWindow().listen<boolean>(
      WINDOW_FULL_SCREEN_CHANGED_EVENT,
      ({ payload }) => {
        told = true;
        apply(payload);
      },
    );
    const now = await invoke<boolean>("window_full_screen");
    // 묻는 사이에 온 알림이 더 새것이다.
    if (!told) apply(now);
  } catch (error) {
    console.warn("[window] 전체 화면인지 듣지 못했다", error);
  }
}
