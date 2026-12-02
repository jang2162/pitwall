// 사람에게 보이는 RPC 오류 문장(창의 UI 언어). Host 가 보내는 `message` 는 영어 고정이라(에이전트 · 로그가 읽는다), 사람이 읽을
// 문장이 따로 있는 오류만 여기서 바꾼다 — 나머지는 와이어 그대로다. `I18nProvider` 가 언어마다 다시 건다
// (packages/rpc-client `setRpcErrorDescriber`).

import { isMessageTooLarge, type RpcError } from "@pitwall/rpc-client";

import type { AppStrings } from "./app-strings";

const MIB = 1024 * 1024;

export function rpcErrorDescriber(
  T: AppStrings,
  locale: string,
): (error: RpcError) => string | undefined {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const size = (bytes: number) => `${number.format(bytes / MIB)} MiB`;
  return (error) =>
    isMessageTooLarge(error)
      ? T.rpcErrors.messageTooLarge(size(error.data.bytes), size(error.data.limit))
      : undefined;
}
