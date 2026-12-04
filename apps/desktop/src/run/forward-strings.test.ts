// 이 컴퓨터의 포워딩이 방금 놓아 아직 잡힌 포트(19-v1-plan V1-32 — 끝난 연결의 TIME_WAIT)는 「다른 프로그램이 쓴다」 와 다른
// 문장으로 보인다 — 실행 탭(`port`)과 포워딩 목록(`forwards`) 둘 다, 두 언어 모두.

import { describe, expect, it } from "vitest";

import { bundledTranslator } from "../i18n/testing";
import { runStrings } from "./strings";

describe("a port a forward here just released", () => {
  it.each(["en", "ko"])("is told apart from a port in use in %s", (locale) => {
    const T = runStrings(bundledTranslator(locale));
    for (const [justUsed, inUse] of [
      [T.port.forwardJustUsed(5173), T.port.forwardInUse(5173)],
      [T.forwards.portJustUsed(5173), T.forwards.portInUse(5173)],
    ]) {
      expect(justUsed).toContain("5173");
      expect(justUsed).not.toBe(inUse);
      expect(justUsed).not.toContain("run-");
    }
  });

  it("differs between the two languages", () => {
    const en = runStrings(bundledTranslator("en"));
    const ko = runStrings(bundledTranslator("ko"));
    expect(en.port.forwardJustUsed(1)).not.toBe(ko.port.forwardJustUsed(1));
    expect(en.forwards.portJustUsed(1)).not.toBe(ko.forwards.portJustUsed(1));
  });
});
