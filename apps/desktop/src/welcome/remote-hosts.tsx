// 웰컴 창의 「원격 호스트」 탭(10-ui.md S8, 18-m7-plan M7-08 ⑤). 목록은 `remote.hosts.list`(설정의 `[[remote_hosts]]` + `~/.ssh/config`
// 의 Host 이름), 상태가 바뀌면(`remote.status`) 다시 읽는다. [연결] 은 `remote.connect` 스트림을 이 창이 여는 동안 그 호스트를
// 「쓴다」 — 창이 닫히거나 탭을 떠나면 놓고, 쓰는 것이 모두 없어지면 Host 가 링크를 닫는다(연결은 쓰는 머신만).
//
// - 진단 칸: 직접 연결 → SSH → 설치 → 데몬 → 핸드셰이크 단계와 실패한 단계(해 보지 않은 단계는 ✓ 가 아니다 — `stageMarks`), 「연결 로그」(`remote.log` — ssh stderr 끝부분, askpass 답은 없다).
//   로그 · 실패 글은 원격이 준 글이 섞일 수 있어 그대로(번역 없이) 글자로만 보인다 — Host 가 제어 · 양방향 글자를 뺐다.
// - 머신이 바뀌었으면(`machineChanged`) 두 id 를 보이고 [이 머신을 새로 믿기] 만 둔다(메인 판정 M7-P6).
// - 붙은 뒤에는 그 링크에서 본 원격 Relay(`remote.relays` — 붙을 때마다 조사 · 정리가 한 번 돈다, 18-m7-plan M7-07b)를 보인다:
//   떠 있는 옛 판 데몬마다 남은 실행 · 터미널 수와 [옛 판 끝내기]. 끝내기는 **보인 값 그대로**(pid · 실행 · 터미널 · 붙은 링크 수와
//   조사한 머신 id)를 `remote.stopOld` 에 싣는다 — 그사이 바뀌었으면 Host 가 끝내지 않고 새 수를 보인다. 다른 Desktop 이 그 옛 판에
//   붙어 있으면 그 수와 「그 연결도 끊긴다」 를 보이고 단추 글도 다르다. 원격의 `pitwall` 명령 링크(`~/.local/bin/pitwall`)는 사람이
//   고를 때만 둔다(`remote.linkCommand` — 메인 판정 M7-P12).
// - 호스트 줄마다 그 호스트의 포트 포워딩 목록 · [끄기](`ForwardList` — 18-m7-plan M7-22 ⑤).
// - 에이전트 세션이 그 호스트의 링크를 쥐고 있으면(`agentSessions` — 다른 머신을 겨눈 MCP 호출, 18-m7-plan M7-29) 「에이전트 세션 n 이
//   쓰는 중」 을 보인다. 창이 모두 닫혀도 링크 · 데몬이 남는 까닭이다. 수가 바뀌면 Host 가 `remote.status` 를 한 번 더 낸다.
// - 직접 연결(18-m7-plan M7-24): 붙으면 무엇으로 붙었는지(`via` — 직접 연결(QUIC) · SSH)를 보인다. 직접 연결이 안 되어 SSH 로
//   떨어졌으면 SSH 다. SSH 로 닿는 호스트에는 [이 머신에 상주시키기](`remote.resident` — 사람이 고를 때만, 결정 M7-D2). 수동 배치
//   Relay 는 [코드로 Relay 붙이기…](`DirectPair` — 검색 · 주소 · 6자리 코드)로 더한다.
// - ssh 의 질문(호스트 키 확인 · 암호)은 `RemotePrompts` 가 `remote.prompts` 로 듣고 git 과 같은 askpass 다이얼로그로 묻는다 —
//   호스트 키 질문은 [취소](처음 포커스) · [예](`yes`)다(git-prompts.tsx).

import type {
  ProjectBundle,
  GitPromptAnswer,
  RemoteFailureKind,
  RemoteHostInfo,
  RemoteOldRelay,
  RemoteStage,
  RemoteStatus,
  RemoteVia,
} from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { AddCheckoutDialog, useRefreshBundles } from "../checkout/add-checkout";
import { RemoteDevices } from "./remote-devices";
import { DirectPair } from "./remote-direct";
import { type AskpassPrompt, AskpassDialog } from "../git/git-prompts";
import { useAppStrings } from "../i18n/app-strings";
import { useI18n } from "../i18n/i18n-provider";
import { useHost, useRpcQuery } from "../rpc/host";
import { connectEventInvalidation } from "../rpc/invalidation";
import { rpcQueryKey } from "../rpc/queries";
import { ForwardList } from "../run/forward-list";
import { type WelcomeStrings, useWelcomeStrings } from "./strings";

const LOG = "[remote]";
const BUTTON =
  "rounded-sm border border-ui-border bg-ui-panel px-2 py-0.5 hover:bg-ui-hover disabled:opacity-50";

export const STAGES: readonly RemoteStage[] = ["direct", "ssh", "install", "daemon", "handshake"];

/** `skipped` 는 이번 붙기가 건너뛴 단계(해 보지 않은 직접 연결 · 직접 연결로 붙어 거치지 않은 SSH 단계), `fellBack` 은 해 보았으나
 * 서지 않아 SSH 로 넘어간 직접 연결이다(18-m7-plan M7-30 — 해 보지 않은 단계를 ✓ 로 보이지 않는다). */
export type StageMark = "done" | "active" | "failed" | "pending" | "skipped" | "fellBack";

/** 이번 붙기가 지난 길: 직접 연결을 해 보았나(`RemoteHostInfo.directTried`), 직접 연결 링크가 섰나(`directStood` — 선 뒤에 링크가
 * 닫히거나 핸드셰이크 뒤에 거절돼도 참, M7-30 리뷰 F1). */
export type StagePath = { directTried: boolean; directStood: boolean };

/** 상태에서 단계마다의 표시: 지금 단계 앞은 끝남, 실패한 단계는 실패. 다만 해 보지 않은 단계는 끝남이 아니다(`path`). */
export function stageMarks(status: RemoteStatus, path: StagePath): Record<RemoteStage, StageMark> {
  const marks = byStatus(status);
  if (marks.direct === "done") {
    const stood = path.directTried && path.directStood;
    marks.direct = !path.directTried ? "skipped" : stood ? "done" : "fellBack";
    // 직접 연결로 섰으면 SSH 쪽 단계는 거치지 않았다(그 뒤의 실패 · 진행과 무관하게).
    if (stood)
      for (const stage of ["ssh", "install", "daemon"] as const)
        if (marks[stage] === "done") marks[stage] = "skipped";
  }
  return marks;
}

function byStatus(status: RemoteStatus): Record<RemoteStage, StageMark> {
  const marks = (at: number, last: StageMark): Record<RemoteStage, StageMark> =>
    Object.fromEntries(
      STAGES.map((s, i) => [s, i < at ? "done" : i === at ? last : "pending"]),
    ) as Record<RemoteStage, StageMark>;
  switch (status.state) {
    case "connecting":
      return marks(STAGES.indexOf(status.stage), "active");
    case "connected":
    case "resuming":
      return marks(STAGES.length, "done");
    case "reconnecting":
      return marks(STAGES.indexOf(status.error.stage), "failed");
    case "disconnected":
      return status.error
        ? marks(STAGES.indexOf(status.error.stage), "failed")
        : marks(-1, "pending");
    case "machineChanged":
      return marks(STAGES.indexOf("handshake"), "failed");
  }
}

/** 실패 글(`T.failure`)이 이미 [다시 시도] 를 말하는 갈래. */
const NAMES_RETRY: ReadonlySet<RemoteFailureKind> = new Set(["auth", "localNetworkBlocked"]);

/** [끊기] 전에 물을 것: 다른 창 · 에이전트 세션의 수, 또는 수를 읽지 못함(`unknown` — 묻는 쪽으로 기운다). */
export type DisconnectAsk = { windows: number; agents: number } | "unknown";

/** 상태 한 줄(사람의 말). */
export function statusText(status: RemoteStatus, T: WelcomeStrings["remote"]): string {
  switch (status.state) {
    case "disconnected":
      // 실패로 멈췄다 — 저절로 다시 붙지 않는다는 것을 함께 말한다(V1 실기 1회차 F-3 · O-3: 다시 붙기가 멈춘 것을 알 수 없었다).
      // 실패 글이 이미 [다시 시도] 를 말하는 갈래(인증 · 로컬 네트워크)에는 짧은 꼴을 붙인다 — 같은 단추를 두 번 말하지 않게(리뷰 P-4).
      if (status.error)
        return `${T.failed(T.stage[status.error.stage])} — ${T.failure[status.error.kind]} ${
          NAMES_RETRY.has(status.error.kind) ? T.stoppedShort : T.stopped
        }`;
      return status.byUser ? T.status.byUser : T.status.idle;
    case "connecting":
      return T.status.connecting(T.stage[status.stage]);
    case "connected":
      return T.status.connected;
    case "resuming":
      return T.status.resuming;
    case "reconnecting": {
      const next = T.status.reconnecting(Math.ceil(status.retryInMs / 1000), status.attempt);
      // 로컬 네트워크 차단일 수 있는 실패로 다시 붙는 중이면 할 일(허용 켜기)도 보인다 — 다시 붙기는 이어 간다(F-3). 그동안은
      // [다시 시도] 단추가 없으니 그 단추 대신 「다음 시도에서 저절로 붙는다」 를 말하는 글이다(리뷰 R-1).
      return status.error.kind === "localNetworkBlocked"
        ? `${next} — ${T.localNetworkRetrying}`
        : next;
    }
    case "machineChanged":
      return T.status.machineChanged(status.expected, status.found);
  }
}

/** 끊어도 Relay 가 그 머신의 실행 · 터미널을 쥐고 있는 상태인가(이어 붙기 시한 동안 — [끊기] 아래 안내, M7-09 리뷰 권고 7). */
export function holdsAfterDisconnect(status: RemoteStatus): boolean {
  // 이어 붙는 중(`resuming` — M7-14)도 같다: 링크는 아직 살아 있고, 끊으면 Relay 가 이어 붙기 시한 동안 쥔다.
  return status.state === "reconnecting" || status.state === "resuming";
}

/** 그 링크에서 본 원격 Relay: 옛 판 데몬과 [옛 판 끝내기], 답하지 않는 옛 판, `pitwall` 명령 링크. */
function Relays({
  name,
  canResident,
  T,
  onError,
}: {
  name: string;
  /** SSH 로 닿는 호스트인가(상주 단위는 그 머신의 셸에서 쓴다). */
  canResident: boolean;
  T: WelcomeStrings["remote"];
  onError(message: string): void;
}) {
  const { client } = useHost();
  const relays = useRpcQuery("remote.relays", { name });
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState(false);
  const data = relays.data;
  if (!data || !client) return null;
  const failed = (method: string) => (e: unknown) => {
    onError(String(e instanceof Error ? e.message : e));
    console.warn(LOG, method, "failed", e);
  };
  const stop = (seen: RemoteOldRelay) => {
    setBusy(true);
    setSaid(undefined);
    // 보인 값 그대로 — Host 가 지금 원격과 견준다.
    client
      .call("remote.stopOld", { name, machine: data.machine, seen })
      .then((outcome) => setSaid(T.old.outcome[outcome.outcome]))
      .catch(failed("remote.stopOld"))
      .finally(() => {
        setBusy(false);
        void relays.refetch();
      });
  };
  const link = (on: boolean) => {
    setBusy(true);
    client
      .call("remote.linkCommand", { name, machine: data.machine, on })
      .catch(failed("remote.linkCommand"))
      .finally(() => {
        setBusy(false);
        void relays.refetch();
      });
  };
  return (
    <section
      aria-label={T.old.title}
      data-testid="remote-relays"
      className="flex flex-col gap-1 text-[12px]"
    >
      {data.old.map((old) => (
        <div key={old.file} data-old-relay={old.file} className="flex flex-wrap items-center gap-2">
          <span>{T.old.left(old.version ?? old.file, old.runs, old.terminals)}</span>
          {old.links > 0 && <span className="text-ui-accent">{T.old.links(old.links)}</span>}
          <button type="button" className={BUTTON} disabled={busy} onClick={() => stop(old)}>
            {old.links > 0 ? T.old.stopLinks(old.links) : T.old.stop}
          </button>
        </div>
      ))}
      {data.silent.map((silent) => (
        <div key={silent.file} data-silent-relay={silent.file}>
          {T.old.silent(silent.version ?? silent.file)}
        </div>
      ))}
      {said && <div role="status">{said}</div>}
      <label className="flex items-center gap-1">
        <input
          type="checkbox"
          checked={data.command === "linked"}
          disabled={busy || data.command === "other"}
          onChange={(e) => link(e.currentTarget.checked)}
        />
        {T.command}
      </label>
      {data.command === "other" && (
        <span className="text-ui-muted-foreground">{T.commandOther}</span>
      )}
      {canResident && <Resident name={name} machine={data.machine} T={T} onError={onError} />}
    </section>
  );
}

/** [이 머신에 상주시키기](18-m7-plan M7-24 ⑤ — 사람이 고를 때만). 지금 상태는 `remote.residentStatus` 로 읽는다. */
function Resident({
  name,
  machine,
  T,
  onError,
}: {
  name: string;
  machine: string;
  T: WelcomeStrings["remote"];
  onError(message: string): void;
}) {
  const { client } = useHost();
  const status = useRpcQuery("remote.residentStatus", { name, machine }, { retry: false });
  const [busy, setBusy] = useState(false);
  if (!status.data || !client) return null;
  const set = (on: boolean) => {
    setBusy(true);
    client
      .call("remote.resident", { name, machine, on })
      .catch((e: unknown) => {
        onError(String(e instanceof Error ? e.message : e));
        console.warn(LOG, "remote.resident failed", e);
      })
      .finally(() => {
        setBusy(false);
        void status.refetch();
      });
  };
  return (
    <>
      <label className="flex items-center gap-1">
        <input
          type="checkbox"
          data-testid="remote-resident"
          checked={status.data.resident}
          disabled={busy}
          onChange={(e) => set(e.currentTarget.checked)}
        />
        {T.resident}
      </label>
      {/* 상주 단위는 이 판의 Relay 바이너리를 가리킨다 — 판을 올리면 다시 골라야 한다. Linux 는 로그아웃 뒤에도 살리려면 linger 가
          따로 든다(`resident on` 이 터미널에만 말하던 것 — 18-m7-plan M7-30 · A14). */}
      {status.data.resident && (
        <span data-testid="remote-resident-hint" className="text-ui-muted-foreground">
          {T.residentHint}
        </span>
      )}
    </>
  );
}

/** 이 창이 그 호스트를 쓰는 동안 `remote.connect` 스트림을 열어 둔다. StrictMode 의 붙였다 떼기는 열기 · 닫기의 짝이다. */
function HostUse({ name, onStatus }: { name: string; onStatus(status: RemoteStatus): void }) {
  const { client } = useHost();
  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const status of client.stream(
          "remote.connect",
          { name },
          { signal: abort.signal },
        )) {
          if (abort.signal.aborted) return;
          onStatus(status);
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn(LOG, "the connection stream ended", name, error);
      }
    })();
    return () => abort.abort();
  }, [client, name, onStatus]);
  return null;
}

function Stages({
  status,
  path,
  T,
}: {
  status: RemoteStatus;
  path: StagePath;
  T: WelcomeStrings["remote"];
}) {
  const marks = stageMarks(status, path);
  return (
    <ol aria-label={T.stages} className="flex gap-2 text-[11px]">
      {STAGES.map((stage) => (
        <li
          key={stage}
          data-stage={stage}
          data-mark={marks[stage]}
          className={
            marks[stage] === "failed"
              ? "text-ui-accent"
              : marks[stage] === "done" || marks[stage] === "active"
                ? ""
                : "text-ui-muted-foreground"
          }
          title={
            marks[stage] === "skipped"
              ? T.stageSkipped
              : marks[stage] === "fellBack"
                ? T.stageFellBack
                : undefined
          }
        >
          {
            { done: "✓ ", active: "… ", failed: "✕ ", pending: "", skipped: "– ", fellBack: "↷ " }[
              marks[stage]
            ]
          }
          {T.stage[stage]}
        </li>
      ))}
    </ol>
  );
}

function ConnectionLog({ name, T }: { name: string; T: WelcomeStrings["remote"] }) {
  const log = useRpcQuery("remote.log", { name });
  const { locales } = useI18n();
  const time = useMemo(
    () => new Intl.DateTimeFormat(locales[0], { timeStyle: "medium" }),
    [locales],
  );
  const lines = log.data ?? [];
  return (
    <section
      aria-label={T.logTitle(name)}
      data-testid="remote-log"
      className="max-h-[200px] overflow-y-auto border-t border-ui-border bg-ui-background px-2 py-1 font-mono text-[11px] whitespace-pre-wrap"
    >
      {lines.length === 0
        ? T.logEmpty
        : lines.map((line, i) => (
            <div key={i} className={line.level === "info" ? "" : "text-ui-accent"}>
              {`${time.format(line.at)} ${line.text}`}
            </div>
          ))}
    </section>
  );
}

function HostRow({
  host,
  status,
  via,
  using,
  logOpen,
  ask,
  onConnect,
  onDisconnect,
  onConfirmDisconnect,
  onCancelDisconnect,
  onRetry,
  onTrust,
  onToggleLog,
  onError,
  onAddCheckout,
}: {
  host: RemoteHostInfo;
  status: RemoteStatus;
  /** 붙어 있으면 무엇으로 붙었나(18-m7-plan M7-24 ④). */
  via: RemoteVia | null;
  using: boolean;
  logOpen: boolean;
  /** [끊기] 를 누른 뒤 묻는 중이면 그 내용. */
  ask: DisconnectAsk | undefined;
  onConnect(): void;
  onDisconnect(): void;
  onConfirmDisconnect(): void;
  onCancelDisconnect(): void;
  onRetry(): void;
  onTrust(found: string): void;
  onToggleLog(): void;
  onError(message: string): void;
  /** 이 머신의 경로로 원격만인 새 프로젝트를 만든다(18-m7-plan M7-11b ①). 붙어 있고 머신 id 를 알 때만 단추가 있다. */
  onAddCheckout?(machine: string): void;
}) {
  const T = useWelcomeStrings().remote;
  const connection = useHost();
  const addLabel = useAppStrings().checkoutAdd.action;
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { locales } = useI18n();
  const when = (at: number) =>
    new Intl.DateTimeFormat(locales[0], { dateStyle: "short", timeStyle: "short" }).format(at);
  const target = `${host.user ? `${host.user}@` : ""}${host.host}${host.port ? `:${host.port}` : ""}`;
  const directTried = host.directTried ?? false;
  const directStood = host.directStood ?? false;
  const failed =
    (status.state === "disconnected" && status.error !== null) || status.state === "reconnecting";
  const live =
    status.state === "connected" ||
    status.state === "connecting" ||
    status.state === "reconnecting" ||
    // 이어 붙는 동안에도 [끊기] 가 있다(리뷰 F2 — 그 안내는 M7-07b).
    status.state === "resuming";
  // 링크가 서 있다 — 이 창이 쥐었든(`using`) 다른 창 · 에이전트 세션이 쥐었든. 붙은 링크를 다루는 단추([끊기] · [기기] · 체크아웃 추가 ·
  // 상주)는 이것을 본다: 다른 창이 붙인 링크에 「연결됨」 만 보이고 단추가 없던 것(V1 실기 1회차 O-7). [끊기](`remote.disconnect`)는
  // 쓰는 수와 상관없이 끊는다(다른 창 · 에이전트 세션이 쓰면 먼저 묻는다 — `DisconnectAsk`). 다시 붙는 중도 서 있는 것으로 본다 —
  // 다른 창이 쥔 링크가 백오프하는 동안에도 [끊기] 가 있다(10-ui 「원격 호스트」, 후속 A 리뷰 P-5).
  const standing =
    status.state === "connected" || status.state === "resuming" || status.state === "reconnecting";
  const held = using || standing;
  return (
    <li
      data-remote-host={host.name}
      className="flex flex-col gap-1 border-b border-ui-border px-3 py-1.5"
    >
      <div className="flex items-center gap-2">
        <span className="w-[160px] flex-none truncate font-semibold">{host.name}</span>
        <span className="min-w-0 flex-1 truncate text-ui-muted-foreground" title={target}>
          {target}
        </span>
        <span className="flex-none rounded-sm border border-ui-border px-1 text-[11px]">
          {T.source[host.source]}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <span role="status" data-testid="remote-status" className="min-w-0 flex-1">
          {statusText(status, T)}
        </span>
        {(status.state === "connected" || status.state === "resuming") && via && (
          <span
            data-testid="remote-via"
            data-via={via}
            className="flex-none rounded-sm border border-ui-border px-1 text-[11px]"
          >
            {T.via[via]}
          </span>
        )}
        {(host.agentSessions ?? 0) > 0 && (
          // 에이전트 세션이 이 호스트의 링크를 쥐고 있다 — 창을 다 닫아도 링크 · 데몬이 남는 까닭(18-m7-plan M7-29 · m7-18-review R5).
          <span
            data-testid="remote-agents"
            title={T.agentsHint}
            className="flex-none rounded-sm border border-ui-border px-1 text-[11px]"
          >
            {T.agents(host.agentSessions ?? 0)}
          </span>
        )}
        {status.state === "machineChanged" ? (
          <button type="button" className={BUTTON} onClick={() => onTrust(status.found)}>
            {T.trust}
          </button>
        ) : held && live ? (
          <button type="button" className={BUTTON} onClick={onDisconnect}>
            {T.disconnect}
          </button>
        ) : using && (failed || (status.state === "disconnected" && status.byUser)) ? (
          <button type="button" className={BUTTON} onClick={onRetry}>
            {T.retry}
          </button>
        ) : !using && status.state === "disconnected" && status.error !== null ? (
          // 다른 창이 쥔 링크가 실패로 멈췄다 — 이 창은 쓰지 않으니(`remote.retry` 는 쓰는 것이 있어야 한다) 쓰기 시작해 다시 붙인다
          // (`remote.connect` — 멈춘 호스트는 곧바로 다시 붙는다). 글은 [다시 시도] — 상태 줄이 그 단추를 가리킨다(F-3).
          <button type="button" className={BUTTON} onClick={onConnect}>
            {T.retry}
          </button>
        ) : (
          !held && (
            <button type="button" className={BUTTON} onClick={onConnect}>
              {T.connect}
            </button>
          )
        )}
        {onAddCheckout && held && status.state === "connected" && host.machine !== null && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => host.machine !== null && onAddCheckout(host.machine)}
          >
            {addLabel}
          </button>
        )}
        {held && status.state === "connected" && (
          <button
            type="button"
            className={BUTTON}
            aria-expanded={devicesOpen}
            onClick={() => setDevicesOpen((open) => !open)}
          >
            {devicesOpen ? T.hideDevices : T.showDevices}
          </button>
        )}
        <button type="button" className={BUTTON} aria-expanded={logOpen} onClick={onToggleLog}>
          {logOpen ? T.hideLog : T.showLog}
        </button>
      </div>
      {ask !== undefined && (
        <div
          role="alertdialog"
          aria-label={T.disconnectAsk.title}
          data-testid="remote-disconnect-ask"
          className="flex flex-wrap items-center gap-2 text-[12px]"
        >
          <span className="text-ui-accent">
            {ask === "unknown"
              ? T.disconnectAsk.unknown
              : T.disconnectAsk.users(
                  [
                    ask.windows > 0 ? T.disconnectAsk.windows(ask.windows) : undefined,
                    ask.agents > 0 ? T.disconnectAsk.agents(ask.agents) : undefined,
                  ]
                    .filter((part) => part !== undefined)
                    .join(" · "),
                )}
          </span>
          <button type="button" className={BUTTON} autoFocus onClick={onCancelDisconnect}>
            {T.disconnectAsk.cancel}
          </button>
          <button type="button" className={BUTTON} onClick={onConfirmDisconnect}>
            {T.disconnect}
          </button>
        </div>
      )}
      {held && live && holdsAfterDisconnect(status) && (
        <span className="text-[11px] text-ui-muted-foreground">{T.disconnectHolds}</span>
      )}
      <Stages status={status} path={{ directTried, directStood }} T={T} />
      {held && status.state === "connected" && (
        <Relays name={host.name} canResident={host.ssh} T={T} onError={onError} />
      )}
      {/* 그 호스트의 포트 포워딩 · [끄기](18-m7-plan M7-22 ⑤) — 설정의 것은 붙을 때 열리고, 실행 탭의 것은 그 창이 연다. */}
      <ForwardList connection={connection} name={host.name} />
      {held && status.state === "connected" && devicesOpen && (
        <RemoteDevices name={host.name} machine={status.machine} T={T.devices} onError={onError} />
      )}
      {host.lastLink && !using && (
        <span className="text-[11px] text-ui-muted-foreground">
          {T.last[host.lastLink.state](when(host.lastLink.at))}
        </span>
      )}
      {logOpen && <ConnectionLog name={host.name} T={T} />}
    </li>
  );
}

/** 「원격 호스트」 탭. */
export function RemoteHostsPanel({
  onBundleAdded,
}: {
  /** 원격만인 새 프로젝트를 더했다 — 웰컴 창이 그 창을 연다. 없으면 [체크아웃 추가…] 가 없다. */
  onBundleAdded?(bundle: ProjectBundle): void;
} = {}) {
  const { client, key } = useHost();
  const [adding, setAdding] = useState<string>();
  const refreshBundles = useRefreshBundles();
  const queryClient = useQueryClient();
  const T = useWelcomeStrings().remote;
  const list = useRpcQuery("remote.hosts.list", null);
  const [using, setUsing] = useState<readonly string[]>([]);
  const [live, setLive] = useState<Readonly<Record<string, RemoteStatus>>>({});
  const [logOf, setLogOf] = useState<string>();
  const [error, setError] = useState<string>();
  const [pairing, setPairing] = useState(false);
  const [asking, setAsking] = useState<{ name: string; ask: DisconnectAsk }>();

  // `remote.status` 는 owner 만의 토픽이라 Host 범위 묶음 구독(host.tsx)에 넣지 않고 따로 연다.
  useEffect(() => {
    if (!client) return;
    const invalidation = connectEventInvalidation(client, queryClient, null, [
      {
        topic: "remote.status",
        keys: [
          rpcQueryKey(key, "remote.hosts.list"),
          rpcQueryKey(key, "remote.log"),
          rpcQueryKey(key, "remote.relays"),
        ],
      },
      {
        topic: "remote.relays",
        keys: [rpcQueryKey(key, "remote.relays"), rpcQueryKey(key, "remote.log")],
      },
    ]);
    return () => invalidation.dispose();
  }, [client, key, queryClient]);

  const onStatus = useMemo(() => {
    const cache = new Map<string, (status: RemoteStatus) => void>();
    return (name: string) => {
      let f = cache.get(name);
      if (!f) {
        f = (status) => setLive((now) => ({ ...now, [name]: status }));
        cache.set(name, f);
      }
      return f;
    };
  }, []);

  const call = (method: "remote.disconnect" | "remote.retry", name: string) =>
    client?.call(method, { name }).catch((e: unknown) => {
      setError(String(e instanceof Error ? e.message : e));
      console.warn(LOG, method, "failed", e);
    });

  // [끊기]: 지금 쓰는 수를 다시 읽어, 다른 창(이 창의 쓰기는 뺀다)이나 에이전트 세션이 그 링크를 쓰면 먼저 묻는다(후속 A 판정 —
  // 웰컴의 [끊기] 는 그 호스트를 쓰는 모든 창 · 에이전트 세션의 링크를 끊는다, 08 「창과 활성 체크아웃」). 읽지 못하면 묻는다.
  const disconnect = async (name: string, isUsing: boolean) => {
    setError(undefined);
    // 캐시를 다시 읽지 않고 곧바로 묻는다 — 질의의 재시도를 기다리지 않고, 실패는 실패로 본다.
    const now = await client?.call("remote.hosts.list", null).catch((e: unknown) => {
      console.warn(LOG, "could not read who uses the host before disconnecting", name, e);
      return undefined;
    });
    const info = now?.hosts.find((h) => h.name === name);
    if (!info) {
      setAsking({ name, ask: "unknown" });
      return;
    }
    const windows = Math.max(0, (info.windowUses ?? 0) - (isUsing ? 1 : 0));
    const agents = info.agentSessions ?? 0;
    if (windows > 0 || agents > 0) setAsking({ name, ask: { windows, agents } });
    else void call("remote.disconnect", name);
  };

  const hosts = list.data?.hosts ?? [];
  return (
    <section aria-label={T.label} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-2 border-b border-ui-border px-3 py-1 text-[12px]">
        <p className="min-w-0 flex-1 text-ui-muted-foreground">{T.addHint}</p>
        <button
          type="button"
          className={BUTTON}
          aria-expanded={pairing}
          onClick={() => setPairing((open) => !open)}
        >
          {T.direct.open}
        </button>
      </div>
      {pairing && (
        <DirectPair
          T={T.direct}
          taken={hosts.map((h) => h.name)}
          onClose={() => setPairing(false)}
          onPaired={() => void list.refetch()}
        />
      )}
      {using.map((name) => (
        <HostUse key={name} name={name} onStatus={onStatus(name)} />
      ))}
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {hosts.length === 0 && list.isSuccess && (
          <li className="px-3 py-2 text-ui-muted-foreground">{T.empty}</li>
        )}
        {hosts.map((host) => {
          const isUsing = using.includes(host.name);
          const status = (isUsing && live[host.name]) || host.status;
          return (
            <HostRow
              key={host.name}
              host={host}
              status={status}
              via={host.via ?? null}
              using={isUsing}
              logOpen={logOf === host.name}
              ask={asking?.name === host.name ? asking.ask : undefined}
              onConnect={() => {
                setError(undefined);
                setUsing((now) => (now.includes(host.name) ? now : [...now, host.name]));
              }}
              onDisconnect={() => void disconnect(host.name, isUsing)}
              onConfirmDisconnect={() => {
                setAsking(undefined);
                void call("remote.disconnect", host.name);
              }}
              onCancelDisconnect={() => setAsking(undefined)}
              onRetry={() => void call("remote.retry", host.name)}
              onTrust={(machine) =>
                void client
                  ?.call("remote.trustMachine", { name: host.name, machine })
                  .catch((e: unknown) => setError(String(e instanceof Error ? e.message : e)))
              }
              onToggleLog={() => setLogOf((now) => (now === host.name ? undefined : host.name))}
              onError={setError}
              onAddCheckout={onBundleAdded && setAdding}
            />
          );
        })}
      </ul>
      {error && (
        <div
          role="alert"
          className="flex-none truncate border-t border-ui-accent px-3 py-0.5 text-[12px]"
        >
          {error}
        </div>
      )}
      {adding !== undefined && onBundleAdded && (
        <AddCheckoutDialog
          client={client}
          bundle={undefined}
          machine={adding}
          onClose={() => setAdding(undefined)}
          onAdded={(bundle) => {
            setAdding(undefined);
            refreshBundles();
            onBundleAdded(bundle);
          }}
        />
      )}
    </section>
  );
}

/** 원격 호스트를 붙이는 ssh 의 질문(호스트 키 확인 · 암호). 웰컴 창이 떠 있는 동안 듣는다. 답의 값은 남기지 않는다. */
export function RemotePrompts() {
  const { client } = useHost();
  const [queue, setQueue] = useState<readonly AskpassPrompt[]>([]);
  useEffect(() => {
    if (!client) return;
    setQueue([]);
    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of client.stream("remote.prompts", null, { signal: abort.signal })) {
          if (abort.signal.aborted) return;
          if (event.kind === "closed") {
            setQueue((q) => q.filter((p) => p.promptId !== event.promptId));
          } else if (event.prompt.request.kind === "askpass") {
            const { promptId, request } = event.prompt;
            setQueue((q) => [...q, { promptId, text: request.text, hint: request.hint }]);
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn(LOG, "stopped listening for remote prompts", error);
      }
    })();
    return () => abort.abort();
  }, [client]);
  const current = queue[0];
  if (!current || !client) return null;
  const answer = (reply: GitPromptAnswer) => {
    setQueue((q) => q.filter((p) => p.promptId !== current.promptId));
    client
      .call("remote.prompt.answer", { promptId: current.promptId, answer: reply })
      .catch((error: unknown) =>
        console.warn(LOG, "could not answer the remote prompt", current.promptId, error),
      );
  };
  return <AskpassDialog key={current.promptId} prompt={current} onAnswer={answer} />;
}
