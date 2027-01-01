import type { RunHistoryEntry, RunInfo } from "@pitwall/rpc-client";
import { expect, it } from "vitest";

import { runInfo } from "./fake-run-host";
import { endTone, entryOf, KEPT_CONSOLES, pastRuns, spareTabs } from "./run-rows";
import { runKey, type RunTab } from "./run-tabs";

const tab = (runId: string, patch: Partial<RunInfo> = {}, machine = "local"): RunTab => ({
  key: runKey(machine, runId),
  machine,
  run: runInfo({ runId, state: "exited", exit: { code: 0, signal: null }, ...patch }),
  scrollLock: false,
});
const past = (runId: string, startedAt: number, patch: Partial<RunHistoryEntry> = {}) => ({
  ...entryOf(tab(runId).run),
  startedAt,
  ...patch,
});

it("puts a run that just ended among the past ones before the history is read again", () => {
  const ended = tab("r2", { startedAt: 20 });
  // 기록은 아직 그것을 도는 줄로 안다.
  const stale = [past("r2", 20, { outcome: "running" }), past("r1", 10)];
  expect(pastRuns(stale, "local", [ended], "")).toMatchObject([
    { id: "r2", tabKey: "r2", saved: false, entry: { outcome: "exited" } },
    { id: "r1", tabKey: undefined, saved: true },
  ]);
  // 다시 읽으면 같은 자리의 한 줄이다.
  expect(pastRuns([past("r2", 20), past("r1", 10)], "local", [ended], "")).toMatchObject([
    { id: "r2", tabKey: "r2", saved: true },
    { id: "r1" },
  ]);
});

it("does not list a run that is still going, whatever the history says", () => {
  const live = tab("r1", { state: "running", exit: null });
  expect(pastRuns([past("r1", 10)], "local", [live], "")).toEqual([]);
});

it("keeps what ended on another machine apart from a run with the same number here", () => {
  const there = tab("r1", { startedAt: 30, name: "there" }, "SHA256:mini");
  const rows = pastRuns([past("r1", 10, { name: "here" })], "local", [there], "");
  expect(rows.map((r) => [r.id, r.entry.name, r.saved])).toEqual([
    ["SHA256:mini/r1", "there", false],
    ["r1", "here", true],
  ]);
});

it("filters the runs that are only in this window as well", () => {
  const tabs = [tab("a", { config: "web" }), tab("b", { config: "test" })];
  expect(pastRuns([], "local", tabs, "test").map((r) => r.id)).toEqual(["b"]);
});

it("lets go of old consoles only when their log is saved and nobody looks at them", () => {
  const tabs = Array.from({ length: KEPT_CONSOLES + 4 }, (_, i) => tab(`r${i}`, { startedAt: i }));
  const entries = tabs.map((t) => past(t.run.runId, t.run.startedAt));
  // 오래된 넷(r0 ~ r3) 중 r0 은 보고 있고, r1 은 로그가 없고, r2 는 기록에 없다.
  entries[1] = { ...entries[1]!, log: "expired" };
  entries.splice(2, 1);
  expect(spareTabs(entries, "local", tabs, "r0")).toEqual(["r3"]);
  const live = { ...tabs[3]!, run: { ...tabs[3]!.run, state: "running" as const } };
  expect(spareTabs(entries, "local", [live, ...tabs.slice(4)], undefined)).toEqual([]);
});

it("marks what went wrong and says nothing about a run that ended well", () => {
  const remote = (reason: "stopped" | "connectionLost" | "notConnected") => ({
    code: null,
    signal: null,
    remote: { reason, mayStillRun: false },
  });
  const tone = (patch: Partial<RunHistoryEntry>) => endTone(past("r", 0, patch));
  expect(tone({})).toBeUndefined();
  expect(tone({ exit: { code: 1, signal: null } })).toBe("danger");
  expect(tone({ exit: { code: null, signal: "Killed: 9" } })).toBe("danger");
  expect(tone({ exit: { code: 0, signal: null }, unexpectedExit: true })).toBe("danger");
  expect(tone({ exit: remote("notConnected") })).toBe("danger");
  expect(tone({ exit: { code: 143, signal: null }, stopped: true })).toBe("muted");
  expect(tone({ exit: remote("stopped") })).toBe("muted");
  expect(tone({ exit: remote("connectionLost") })).toBe("warning");
  expect(tone({ exit: null, outcome: "unknown" })).toBe("warning");
});
