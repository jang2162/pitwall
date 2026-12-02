// @vitest-environment happy-dom
// 링크 틀 상한을 넘어 그 요청만 끝난 오류(crates/pw-link mux.rs — M7-32)가 사람에게 창의 언어로 보인다: 문장은 두 언어에 있고,
// `I18nProvider` 가 그 창의 RPC 오류에 건다(떼면 와이어 문장 그대로).

import { RpcCallError } from "@pitwall/rpc-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { HostConnectionProvider } from "../rpc/host";
import { appStrings } from "./app-strings";
import { I18nProvider } from "./i18n-provider";
import { rpcErrorDescriber } from "./rpc-errors";
import { bundledTranslator } from "./testing";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const tooLarge = {
  code: -32603,
  message: "the response is 70000000 bytes, over the 67108864 byte link frame limit",
  data: { reason: "messageTooLarge", bytes: 70_000_000, limit: 64 * 1024 * 1024 },
};

afterEach(() => localStorage.clear());

describe("rpcErrorDescriber", () => {
  it.each([
    ["en", "66.8 MiB", "64 MiB"],
    ["ko", "66.8 MiB", "64 MiB"],
  ])("says a too-large message in %s with its sizes", (locale, size, limit) => {
    const T = appStrings(bundledTranslator(locale));
    const text = rpcErrorDescriber(T, locale)(tooLarge);
    expect(text).toBe(T.rpcErrors.messageTooLarge(size, limit));
    expect(text).toContain(size);
    expect(text).not.toContain("frame limit");
  });

  it("leaves other errors as they came", () => {
    const describe = rpcErrorDescriber(appStrings(bundledTranslator("en")), "en");
    expect(describe({ code: -32603, message: "internal error", data: "search is busy" })).toBe(
      undefined,
    );
    expect(describe({ ...tooLarge, code: -32004 })).toBe(undefined);
  });

  it("differs between the two languages", () => {
    const en = rpcErrorDescriber(appStrings(bundledTranslator("en")), "en")(tooLarge);
    const ko = rpcErrorDescriber(appStrings(bundledTranslator("ko")), "ko")(tooLarge);
    expect(en).not.toBe(ko);
    expect(ko).toMatch(/[가-힣]/);
  });
});

it("the window's I18nProvider puts the sentence on its RPC errors until it unmounts", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // Host 응답 전의 첫 그림은 기억한 언어로 그린다(i18n-provider.tsx).
  localStorage.setItem("pitwall.i18n.locales", JSON.stringify(["ko", "en"]));
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <HostConnectionProvider
          connection={{ target: { hostId: "local" }, key: "host:local", client: undefined }}
        >
          <I18nProvider>
            <span />
          </I18nProvider>
        </HostConnectionProvider>
      </QueryClientProvider>,
    );
  });
  const ko = appStrings(bundledTranslator("ko")).rpcErrors.messageTooLarge("66.8 MiB", "64 MiB");
  expect(new RpcCallError(tooLarge).message).toBe(ko);
  await act(async () => root.unmount());
  expect(new RpcCallError(tooLarge).message).toBe(`${tooLarge.message} (-32603)`);
});
