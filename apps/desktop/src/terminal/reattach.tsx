// 다시 연 창이 [두고 닫기] 로 남겨 둔 다른 머신에 다시 붙는다(실기 3회차 O-11 · O-13 — 확인 창의 「다시 열면 다시 붙는다」).
//
// - 창을 닫을 때 다른 머신에 셸 · 실행을 남기면 창 상태(`state.json` 의 `leftOn`)에 그 머신 id 와 종류만 적는다(remote-close.tsx 의
//   `onLeft`) — 경로 · 명령 · 출력은 적지 않는다.
// - 다시 연 창은 **그 머신만** 쥔다(`CheckoutHosts.retain` — 사람이 연 창의 활성 체크아웃과 같은 `remote.connect` 길). 남긴 것이 없는
//   묶음 창은 지금처럼 다른 머신에 붙지 않는다(D56 「연결은 쓰는 머신만」). 활성 체크아웃과 상관없다.
// - 붙으면 터미널(`TerminalTabs.follow` — 떼어진 셸)과 실행(`RunFeature` 가 이 머신들도 따라간다 — `run.list`)이 그 머신 탭을 다시
//   연다. 둘 다 목록을 받으면 상태에서 그 머신을 지우고, 그 머신의 탭(터미널 · 실행)이 하나라도 열려 있는 동안 계속 쥔다 — 탭이
//   보이는데 링크가 닫혀 다시 끊기지 않게. 마지막 탭이 닫히면 놓는다.
// - 못 붙으면(시한 · 실패 상태 · 다른 머신이 답함) 놓고 창 안에 배너([다시 시도]). 상태의 기록은 남긴다 — 다음에 다시 열 때 또 붙는다.
//   그 머신이 이제 묶음 멤버가 아니면(빠졌거나 머신 id 가 바뀜) 붙지 않고 배너로 알리고 기록을 지운다.

import type { RemoteStatus } from "@pitwall/rpc-client";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import {
  CLIENT_WAIT_MS,
  type CheckoutHosts,
  useCheckoutHosts,
  useLocalHost,
  windowBundle,
} from "../checkout/checkout-hosts";
import { LOCAL_MACHINE } from "../checkout/checkout";
import { useMachineName } from "../checkout/machine-mark";
import { type LeftOn, type ProjectState } from "../layout/project-state";
import { useProjectStrings } from "../layout/strings";
import { useRpcQueryOn } from "../rpc/host";
import { type RunTabs, windowRuns } from "../run/run-tabs";
import { type TerminalTabs, windowTerminals } from "./terminal-tabs";

/** 붙지 못한 까닭: 닿지 못함 · 그 호스트에 다른 머신이 답함 · 이제 묶음 멤버가 아님. */
export type ReattachReason = "unreachable" | "changed" | "gone";

export interface ReattachFailure {
  machine: string;
  reason: ReattachReason;
}

export interface ReattachState {
  /** 지금 다시 붙는 중인 머신(실행 배선이 이 머신들도 따라간다). */
  machines: string[];
  /** 붙지 못한 머신(배너). */
  failed: ReattachFailure[];
}

export interface ReattachDeps {
  hosts: CheckoutHosts;
  terminals: TerminalTabs;
  runs: RunTabs;
  /** 아직 다시 붙지 못한 남긴 것을 창 상태에 쓴다. */
  save(left: LeftOn[]): void;
  /** 붙기를 기다리는 시간. 기본 `CLIENT_WAIT_MS`. */
  waitMs?: number;
}

/** 붙지 못한 것으로 볼 링크 상태(사람이 끊음 · 실패한 끊김 · 백오프 · 다른 머신). */
function failure(status: RemoteStatus | undefined): ReattachReason | undefined {
  if (!status) return undefined;
  if (status.state === "machineChanged") return "changed";
  if (status.state === "reconnecting") return "unreachable";
  if (status.state === "disconnected" && (status.byUser || status.error !== null))
    return "unreachable";
  return undefined;
}

export class Reattach {
  readonly store: StoreApi<ReattachState> = createStore<ReattachState>()(() => ({
    machines: [],
    failed: [],
  }));
  /** 아직 다시 붙지 못한 남긴 것(붙는 중 · 실패) — 창을 다시 닫을 때 상태에 남긴다. */
  private remaining: LeftOn[] = [];
  private deps: ReattachDeps | undefined;
  /** 머신 → 지금 붙기를 멈추는 것. */
  private readonly attempts = new Map<string, () => void>();
  /** 머신 → 다시 붙은 뒤 탭이 남은 동안의 쥠을 놓는 것. */
  private readonly holds = new Map<string, () => void>();

  /**
   * 창 상태의 남긴 것으로 붙기를 시작한다. `members` 는 창 묶음의 다른 머신 멤버(모르면 `undefined` — 그때는 멤버 판정 없이 붙어 본다).
   * 돌려준 함수로 멈춘다(창이 내려갈 때 — 쥔 것을 모두 놓는다, 상태는 건드리지 않는다).
   */
  begin(
    deps: ReattachDeps,
    left: readonly LeftOn[],
    members: ReadonlySet<string> | undefined,
  ): () => void {
    this.deps = deps;
    const failed: ReattachFailure[] = [];
    this.remaining = [];
    for (const l of left) {
      if (l.machine === LOCAL_MACHINE) continue;
      if (members && !members.has(l.machine)) failed.push({ machine: l.machine, reason: "gone" });
      else this.remaining.push(l);
    }
    this.store.setState({ machines: [], failed });
    if (failed.length > 0) deps.save(this.remaining);
    for (const l of this.remaining) this.attempt(l.machine);
    return () => {
      for (const stop of this.attempts.values()) stop();
      this.attempts.clear();
      for (const release of this.holds.values()) release();
      this.holds.clear();
      if (this.deps === deps) this.deps = undefined;
      this.store.setState({ machines: [] });
    };
  }

  /** 아직 다시 붙지 못한 남긴 것. */
  unresolved(): LeftOn[] {
    return [...this.remaining];
  }

  /** 배너의 [다시 시도]. */
  retry(machine: string): void {
    if (!this.remaining.some((l) => l.machine === machine)) return;
    this.attempt(machine);
  }

  /** 배너를 걷는다(기록은 그대로 — 다음에 다시 열면 또 붙는다). */
  dismiss(machine: string): void {
    const { failed } = this.store.getState();
    this.store.setState({ failed: failed.filter((f) => f.machine !== machine) });
  }

  /** 시험이 다음 창을 위해 비운다. */
  reset(): void {
    for (const stop of this.attempts.values()) stop();
    this.attempts.clear();
    for (const release of this.holds.values()) release();
    this.holds.clear();
    this.remaining = [];
    this.deps = undefined;
    this.store.setState({ machines: [], failed: [] });
  }

  private attempt(machine: string) {
    const deps = this.deps;
    if (!deps || this.attempts.has(machine)) return;
    const { hosts, terminals, runs } = deps;
    const release = hosts.retain(machine);
    const { machines, failed } = this.store.getState();
    this.store.setState({
      machines: [...machines.filter((m) => m !== machine), machine],
      failed: failed.filter((f) => f.machine !== machine),
    });
    let done = false;
    const finish = () => {
      done = true;
      clearTimeout(timer);
      offStatus();
      this.attempts.delete(machine);
      const now = this.store.getState().machines;
      this.store.setState({ machines: now.filter((m) => m !== machine) });
    };
    const fail = (reason: ReattachReason) => {
      if (done) return;
      finish();
      release();
      const now = this.store.getState().failed.filter((f) => f.machine !== machine);
      this.store.setState({ failed: [...now, { machine, reason }] });
    };
    const timer = setTimeout(() => fail("unreachable"), deps.waitMs ?? CLIENT_WAIT_MS);
    const check = () => {
      const reason = failure(hosts.connection(machine).status);
      if (reason) fail(reason);
    };
    const offStatus = hosts.store.subscribe(check);
    this.attempts.set(machine, () => {
      if (done) return;
      finish();
      release();
    });
    void Promise.all([terminals.whenListed(machine), runs.whenListed(machine)]).then(() => {
      if (done) return;
      finish();
      this.remaining = this.remaining.filter((l) => l.machine !== machine);
      deps.save(this.remaining);
      this.holdWhileTabs(machine, release, terminals, runs);
    });
    check();
  }

  /** 그 머신의 탭(터미널 · 실행)이 하나라도 열려 있는 동안 쥔다. 마지막 탭이 닫히면 놓는다. */
  private holdWhileTabs(
    machine: string,
    release: () => void,
    terminals: TerminalTabs,
    runs: RunTabs,
  ) {
    const open = () =>
      terminals.store.getState().tabs.some((t) => t.machine === machine) ||
      runs.store.getState().tabs.some((t) => t.machine === machine);
    if (!open()) {
      release();
      return;
    }
    const stop = () => {
      offTerminals();
      offRuns();
      this.holds.delete(machine);
      release();
    };
    const sync = () => {
      if (!open()) stop();
    };
    const offTerminals = terminals.store.subscribe(sync);
    const offRuns = runs.store.subscribe(sync);
    this.holds.get(machine)?.();
    this.holds.set(machine, stop);
  }
}

let current: Reattach | undefined;

/** 이 창의 다시 붙기. */
export function windowReattach(): Reattach {
  current ??= new Reattach();
  return current;
}

/**
 * 창 상태를 읽은 뒤 남긴 머신에 다시 붙는다. 프로젝트 창의 기능 자리에 한 번 둔다(활성 체크아웃이 바뀌어도 다시 그리지 않는 자리).
 */
export function ReattachFeature({
  state,
  ready,
  windowId,
  reattach = windowReattach(),
  terminals = windowTerminals(),
  runs = windowRuns(),
}: {
  state: ProjectState;
  /** 창 상태를 읽었는가. */
  ready: boolean;
  /** 창 쿼리의 id(로컬 프로젝트 id 또는 묶음 id). */
  windowId: string | undefined;
  reattach?: Reattach;
  terminals?: TerminalTabs;
  runs?: RunTabs;
}) {
  const hosts = useCheckoutHosts();
  const bundles = useRpcQueryOn(useLocalHost(), "bundle.list", null, { retry: false });
  const settled = bundles.data !== undefined || bundles.error != null;
  const members = bundles.data
    ? (windowBundle(bundles.data, windowId)
        ?.members.map((m) => m.machine)
        .filter((m) => m !== LOCAL_MACHINE)
        .sort()
        .join("\u0000") ?? "")
    : undefined;
  useEffect(() => {
    if (!hosts || !ready || !settled) return;
    const known = members === undefined ? undefined : new Set(members.split("\u0000"));
    return reattach.begin(
      { hosts, terminals, runs, save: (left) => state.setLeftOn(left) },
      state.leftOn(),
      known,
    );
  }, [hosts, ready, settled, members, reattach, terminals, runs, state]);
  return null;
}

/** 다시 붙지 못한 머신의 배너(창 위). */
export function ReattachBanner({ reattach = windowReattach() }: { reattach?: Reattach }) {
  const T = useProjectStrings().terminal.reattach;
  const name = useMachineName();
  const failed = useStore(reattach.store, (s) => s.failed);
  const rows = useMemo(() => failed.map((f) => ({ ...f, name: name(f.machine) })), [failed, name]);
  if (rows.length === 0) return null;
  return (
    <div data-testid="reattach-banner" role="status" className="flex flex-col">
      {rows.map((f) => (
        <div
          key={f.machine}
          data-machine={f.machine}
          data-reason={f.reason}
          className="flex items-center gap-2 border-b border-ui-border bg-ui-panel px-3 py-1 text-[12px] text-ui-foreground"
        >
          <span className="min-w-0 flex-1">
            {f.reason === "gone"
              ? T.gone(f.name)
              : f.reason === "changed"
                ? T.changed(f.name)
                : T.failed(f.name)}
          </span>
          {f.reason !== "gone" && (
            <button
              type="button"
              data-action="retry"
              className="rounded-sm border border-ui-border px-2 hover:bg-ui-hover"
              onClick={() => reattach.retry(f.machine)}
            >
              {T.retry}
            </button>
          )}
          <button
            type="button"
            data-action="dismiss"
            className="rounded-sm px-2 hover:bg-ui-hover"
            onClick={() => reattach.dismiss(f.machine)}
          >
            {T.dismiss}
          </button>
        </div>
      ))}
    </div>
  );
}
