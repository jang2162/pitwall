// 이 창의 label 과 앱 포커스(Tauri) — 서버의 `window/showDocument` 를 보일 창을 가르고(Host 가 이벤트에 그 창의 label 을 싣는다),
// `takeFocus` 일 때 창을 앞으로 가져온다(15-m4-plan M4-08 리뷰 M2). Tauri 밖(시험)에서는 label 이 없고(`null`) 창을 건드리지 않는다.
// 앞으로 가져오는 일은 Rust 명령이다 — 탭 웹뷰는 `getCurrentWebviewWindow().setFocus()` 로 자기 창을 찾지 못하고
// `getAllWebviewWindows` 에 탭이 들지 않는다(20-project-tabs.md 「바꿀 자리」).

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { pageDocument, setPageRaiser } from "../window/app-windows";

/** 이 창의 label(Host 의 `Caller::window` 와 같은 값). Tauri 밖이면 `null`. */
export function windowLabel(): string | null {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return null;
  }
}

/**
 * 이 웹뷰를 보이고 그 창을 앞으로 가져온다 — 앱이 포커스를 가지고 있을 때만(`window_bring_forward` 가 본다). 이 웹뷰가 이미 포커스를
 * 가졌으면 할 일이 없고, 사람이 다른 앱을 쓰는 중이면 그 앱에서 포커스를 빼앗지 않는다.
 */
export async function bringForward(): Promise<void> {
  if (pageDocument?.hasFocus()) return;
  try {
    await invoke("window_bring_forward");
  } catch {
    // Tauri 밖이거나 창이 닫히는 중 — 앞으로 가져오지 않는다.
  }
}

setPageRaiser(() => void bringForward());
