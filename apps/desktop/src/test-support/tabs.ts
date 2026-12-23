// 탭 줄이 든 화면(App)의 시험이 넘기는 가짜 네이티브. 부른 명령을 `calls` 에 적고, `emit` 으로 탭 목록을 보낸다.

import type { TabList } from "../tabs/contract";
import type { TabsNative } from "../tabs/native";

export function fakeTabsNative() {
  const calls: unknown[][] = [];
  const listeners = new Set<(list: TabList) => void>();
  const call =
    (name: string) =>
    async (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const native: TabsNative = {
    self: () => "welcome-1",
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    show: call("show"),
    close: call("close"),
    reorder: call("reorder"),
    newTab: call("newTab"),
    newWindow: call("newWindow"),
    openHere: call("openHere"),
    move: call("move"),
    moveTargets: async () => [],
    dragMove: async () => undefined,
    dragEnd: () => {},
    drop: async () => true,
    onDragOver: () => () => {},
    dragSlots: async () => {},
    guardClose: () => () => {},
    setTitle: call("setTitle"),
    setMarks: call("setMarks"),
    // 사람의 조작이 아니라 적지 않는다.
    rendered: async () => {},
    setVisible: async () => {},
    onFailure: () => () => {},
    reload: call("reload"),
  };
  return {
    native,
    calls,
    emit: (list: TabList) => listeners.forEach((listener) => listener(list)),
  };
}
