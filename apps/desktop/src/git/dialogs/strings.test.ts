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
