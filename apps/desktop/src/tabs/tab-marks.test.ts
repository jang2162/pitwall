// 표지를 알리는 차례: 겹쳐 부르지 않고, 기다리는 사이의 것은 마지막만 보내고, 실패하면 다음에 바뀔 때 다시 보낸다.

import { expect, it, vi } from "vitest";

import type { TabMarks } from "./contract";
import { marksSender } from "./tab-marks";

const marks = (approvals: number): TabMarks => ({ unsaved: false, approvals, machine: null });

it("waits for the command before it sends the latest marks, and skips what is already shown", async () => {
  const pending: (() => void)[] = [];
  const set = vi.fn<(marks: TabMarks) => Promise<void>>(
    () => new Promise((done) => pending.push(done)),
  );
  const send = marksSender(set);
  await send(marks(0));
  expect(set, "새 문서의 표지는 이미 비어 있다").not.toHaveBeenCalled();
  void send(marks(1));
  void send(marks(2));
  void send(marks(3));
  expect(set).toHaveBeenCalledTimes(1);
  pending.shift()!();
  await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(2));
  expect(set).toHaveBeenLastCalledWith(marks(3));
  pending.shift()!();
  await vi.waitFor(async () => {
    await send(marks(3));
    expect(set).toHaveBeenCalledTimes(2);
  });
});

it("sends again on the next change after a failure", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const set = vi.fn<(marks: TabMarks) => Promise<void>>(async () => {});
  set.mockRejectedValueOnce(new Error("gone"));
  const send = marksSender(set);
  await send(marks(1));
  expect(warned).toHaveBeenCalledTimes(1);
  await send(marks(1));
  expect(set).toHaveBeenCalledTimes(2);
  warned.mockRestore();
});
