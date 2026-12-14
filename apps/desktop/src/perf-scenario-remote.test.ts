// @vitest-environment happy-dom
import type { RemoteStatus } from "@pitwall/rpc-client";
import { afterEach, expect, it } from "vitest";

import {
  declineTrust,
  holdLink,
  popupBlockers,
  remoteCheckoutShown,
  remoteTreeRow,
  summary,
} from "./perf-scenario-remote";

afterEach(() => {
  document.body.replaceChildren();
});

/** 기다림마다 시계를 미는 가짜 바깥(타이머 대신). */
function fakeEnv() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

async function* statuses(list: RemoteStatus[], signal: AbortSignal) {
  for (const s of list) {
    if (signal.aborted) return;
    yield s;
    await new Promise((r) => setTimeout(r, 0));
  }
  // 붙은 뒤에는 스트림이 열린 채로 있다 — 놓을 때까지.
  await new Promise<void>((r) => signal.addEventListener("abort", () => r()));
}

it("holds the link until connected and records the stages it went through", async () => {
  const link = holdLink((signal) =>
    statuses(
      [
        { state: "connecting", stage: "ssh" },
        { state: "connecting", stage: "install" },
        { state: "connecting", stage: "install" },
        { state: "connecting", stage: "handshake" },
        { state: "connected", machine: "m-1" },
      ],
      signal,
    ),
  );
  await expect(link.machine(fakeEnv())).resolves.toBe("m-1");
  expect(link.stages).toEqual(["ssh", "install", "handshake"]);
  link.release();
});

it("a failed or other-machine link is an error, not a wait until the timeout", async () => {
  const failed = holdLink((signal) =>
    statuses(
      [
        {
          state: "disconnected",
          byUser: false,
          error: { stage: "install", kind: "install", message: "no relay" },
        } as RemoteStatus,
      ],
      signal,
    ),
  );
  await expect(failed.machine(fakeEnv())).rejects.toThrow(/the link failed: .*no relay/);
  failed.release();
  const other = holdLink((signal) =>
    statuses([{ state: "machineChanged", expected: "a", found: "b" }], signal),
  );
  await expect(other.machine(fakeEnv())).rejects.toThrow(/another machine answered \(b/);
  other.release();
  // 붙지 않으면 시한에 실패한다.
  const never = holdLink((signal) => statuses([{ state: "connecting", stage: "ssh" }], signal));
  await expect(never.machine(fakeEnv(), 1000)).rejects.toThrow(
    /timed out waiting for the remote link/,
  );
  never.release();
});

it("declines the remote trust prompt with its first button and finds only remote tree rows", () => {
  const dialog = document.createElement("div");
  dialog.dataset.testid = "trust-dialog";
  let answer: boolean | undefined;
  for (const value of [false, true]) {
    const b = document.createElement("button");
    b.addEventListener("click", () => (answer = value));
    dialog.append(b);
  }
  document.body.append(dialog);
  expect(declineTrust(document)).toBe(true);
  expect(answer).toBe(false);
  dialog.remove();
  expect(declineTrust(document)).toBe(false);

  const tree = document.createElement("div");
  tree.dataset.toolWindow = "project";
  const local = document.createElement("div");
  local.dataset.path = "/work/graph/perf";
  tree.append(local);
  document.body.append(tree);
  expect(remoteTreeRow(document, "perf")).toBeNull();
  const remote = document.createElement("div");
  remote.dataset.path = "pitwall-remote://m-1/Users/me/pitwall-perf-m7/graph/perf";
  tree.replaceChildren(remote);
  expect(remoteTreeRow(document, "perf")).toBe(remote);
  // 활성 체크아웃 연결은 그 머신의 경로 그대로를 돌려준다 — 원격 체크아웃 뿌리 아래의 행이면 원격이다.
  const raw = document.createElement("div");
  raw.dataset.path = "/Users/me/pitwall-perf-m7/graph/perf";
  tree.dataset.machine = "m-1";
  tree.replaceChildren(local, raw);
  expect(remoteTreeRow(document, "perf")).toBeNull();
  expect(remoteTreeRow(document, "perf", "/Users/me/pitwall-perf-m7/graph")).toBe(raw);
  expect(remoteTreeRow(document, "perf", "/Users/me/pitwall-perf-m7/graph/")).toBe(raw);
  tree.remove();
});

it("picks the remote tree row over a local row at the same path", () => {
  // 로컬 체크아웃이 원격 루트와 같은 절대 경로에 있어도 행의 머신(트리의 `data-machine`)으로 가른다.
  const root = "/Users/me/pitwall-perf-m7/graph";
  const tree = (machine: string) => {
    const el = document.createElement("div");
    el.dataset.toolWindow = "project";
    el.dataset.machine = machine;
    const row = document.createElement("div");
    row.dataset.path = `${root}/perf`;
    el.append(row);
    return { el, row };
  };
  const local = tree("local");
  const remote = tree("m-1");
  document.body.append(local.el, remote.el);
  expect(remoteTreeRow(document, "perf", root)).toBe(remote.row);
  remote.el.remove();
  expect(remoteTreeRow(document, "perf", root)).toBeNull();
  local.el.remove();
});

it("summarizes values as median and max", () => {
  expect(summary([])).toEqual({ n: 0, p50: null, max: null });
  expect(summary([3, 1, 2, 10])).toEqual({ n: 4, p50: 2, max: 10 });
});

it("names a trust prompt still in the DOM when the go-to-file popup does not open", () => {
  expect(popupBlockers(document)).toBe("trust dialog absent, dialogs 0, focus body");
  document.body.innerHTML = `<div role="dialog" data-testid="trust-dialog"><button disabled>Don't trust</button></div>`;
  expect(popupBlockers(document)).toBe(
    'trust dialog in the DOM (first button disabled), dialogs 1 ["trust-dialog"], focus body',
  );
});

it("the remote checkout counts as shown only once the trust prompt has left the DOM", () => {
  const tree = document.createElement("div");
  tree.dataset.toolWindow = "project";
  const row = document.createElement("div");
  row.dataset.path = "pitwall-remote://m-1/Users/me/pitwall-perf-m7/files/dir0";
  tree.append(row);
  document.body.append(tree);
  const prompt = document.createElement("div");
  prompt.dataset.testid = "trust-dialog";
  // 「신뢰하지 않음」 을 누른 뒤 답을 저장하는 동안 — 버튼이 비활성인 채 묻기가 남아 있다.
  prompt.innerHTML = "<button disabled>Don't trust</button>";
  document.body.append(prompt);
  expect(remoteCheckoutShown(document)).toBeNull();
  prompt.remove();
  expect(remoteCheckoutShown(document)).toBe(row);
});
