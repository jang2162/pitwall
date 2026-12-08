import { expect, it } from "vitest";

import { bundledTranslator } from "../../i18n/testing";
import { gitDialogStrings } from "./strings";

// 실기 V1 1회차 O-4 · V1 e2e1-b 리뷰: 화면 시험은 ko 로만 그리므로 새 문장의 en 을 여기서 지킨다.
it("words a push past the point and a cancelled fetch in both languages", () => {
  const ko = gitDialogStrings(bundledTranslator("ko"));
  const en = gitDialogStrings(bundledTranslator("en"));
  expect(ko.push.uncancellable).toBe("취소할 수 없음 — 끝을 기다린다");
  expect(en.push.uncancellable).toBe("Can no longer be cancelled — waiting for it to finish");
  expect(ko.fetch.cancelled).toBe("가져오기를 취소했다");
  expect(en.fetch.cancelled).toBe("Fetch cancelled");
});

// 실기 V1 e2e1 4절: 다른 머신의 체크아웃에서 연 푸시 · 풀 · fetch 는 다이얼로그 제목과 알림에 그 머신 이름을 단다. 이 컴퓨터면 달지 않는다.
it("puts another machine's name in front of a remote git title in both languages, and nothing for this computer", () => {
  const ko = gitDialogStrings(bundledTranslator("ko"));
  const en = gitDialogStrings(bundledTranslator("en"));
  expect(ko.common.onMachine("mini", ko.push.title)).toBe("mini: 푸시");
  expect(en.common.onMachine("mini", en.push.title)).toBe("mini: Push");
  expect(ko.common.onMachine("mini", ko.fetch.running)).toBe("mini: 원격을 가져오는 중…");
  expect(en.common.onMachine("mini", en.fetch.running)).toBe("mini: Fetching remotes…");
  expect(ko.common.onMachine(undefined, ko.pull.done)).toBe("업데이트했다");
  expect(en.common.onMachine(undefined, en.pull.done)).toBe("Updated");
});
