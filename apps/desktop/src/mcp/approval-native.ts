// 승인 요청의 OS 알림(16-m5-plan M5-14) — 네이티브(Tauri) 쪽은 src-tauri/src/approval_notice.rs. 시험 · 브라우저에서는 이 인터페이스를
// 갈아 끼운다.
//
// - 명령 `mcp_approval_notify { request, machine, title, body }`: 이 창이 앞에 있으면 아무것도 하지 않는다. 앞에 없으면 OS 알림을 내고
//   (이 창이 다시 앞에 올 때까지는 한 번만 — 요청이 여럿 와도 알림이 쌓이지 않게), 알림을 낼 수 없으면(권한 없음 · 실패) 창의
//   주의 요청(macOS 의 Dock 아이콘 튀기기)으로 대신한다.
// - 이벤트 `mcp-approval-reveal`(payload `{ request, machine }`): 사람이 그 알림을 눌렀다 — 네이티브가 이 창을 앞으로 가져온 뒤
//   보낸다. 창은 **그 머신 허브의** 그 요청 다이얼로그만 다시 연다(Esc 로 닫았던 것이어도). 요청 id 는 허브마다 세므로 이 Desktop 의
//   허브와 다른 머신 Relay 의 허브가 같은 id 를 낸다 — 머신으로 가른다(18-m7-plan M7-29).

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export const REVEAL_EVENT = "mcp-approval-reveal";

export interface ApprovalNotice {
  /** 요청 id. */
  request: number;
  /** 요청을 낸 허브의 머신(다른 머신 Relay). 이 Desktop 의 허브면 `null`. */
  machine: string | null;
  title: string;
  body: string;
}

export interface ApprovalNative {
  notify(notice: ApprovalNotice): void;
  /** 듣는 탭이 없는 요청이 늘었다. 앱에 한 번만, 탭 창이 하나도 앞에 없을 때만 알린다. 누르면 현황이 열린다. */
  notifyWaiting(notice: { title: string; body: string }): void;
  /** 알림을 눌러 이 창이 앞에 왔다. 해제 함수를 돌려준다. */
  onReveal(listener: (reveal: ApprovalReveal) => void): () => void;
}

/** 누른 알림의 요청(네이티브 src-tauri/src/approval_notice.rs 의 `ApprovalReveal`). */
export interface ApprovalReveal {
  request: number;
  machine: string | null;
}

const LOG = "[mcp]";

export const tauriApprovalNative: ApprovalNative = {
  notify: (notice) => {
    invoke("mcp_approval_notify", { ...notice }).catch((error: unknown) =>
      console.warn(LOG, "could not announce the approval request", error),
    );
  },
  notifyWaiting: (notice) => {
    invoke("mcp_waiting_notify", { ...notice }).catch((error: unknown) =>
      console.warn(LOG, "could not announce the waiting request", error),
    );
  },
  onReveal: (listener) => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    try {
      getCurrentWebviewWindow()
        .listen<ApprovalReveal>(REVEAL_EVENT, (e) => listener(e.payload))
        .then((off) => (disposed ? off() : (unlisten = off)))
        .catch((error: unknown) => console.warn(LOG, `${REVEAL_EVENT} listen failed`, error));
    } catch {
      // Tauri 밖(브라우저 · 시험) — 알림이 없다.
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
};
