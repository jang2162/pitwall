// 현황(docs/design/23-overview-plan.md): 새 탭 화면의 첫 화면. 기다리는 요청 · 도는 실행 · 모든 프로젝트를 위에서부터 보인다. 요청 이력은 왼쪽
// 메뉴의 다른 화면이다.
//
// - 기다리는 요청의 허용은 내용을 연 창(`ApprovalDialog`)에서만 한다. 목록에는 [내용 보기] · [프로젝트로 이동] · [거부] 뿐이고, 같은 규칙을
//   Host 도 지킨다(`mcp.approval.open`). 줄의 자리는 waiting-rows.ts 가 지킨다.
// - 에이전트가 적은 글(이름 · 툴 · 요약 · 등록한 프로젝트의 이름)은 `AgentText` 로만 그린다.
// - 실행 · git · 마지막 호출은 이 화면이 보이는 동안만 모은다. git 은 화면에 들어온 줄만 센다. 대기는 늘 듣는다(mcp/waiting.tsx).

import { NativeSelect } from "@develma/ui";
import type {
  GitOverview,
  McpApprovalAnswer,
  McpApprovalRequest,
  McpRequestRow,
  McpRequestState,
  McpRequestsPage,
  McpWaitingRequest,
  Project,
  RpcClient,
  RunOverview,
} from "@pitwall/rpc-client";
import { type Ago, useNow } from "../i18n/ago";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Bot, ExternalLink, FileDiff, GitBranch, Play, TriangleAlert } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { MachineMark } from "../checkout/machine-mark";
import { useI18n } from "../i18n/i18n-provider";
import { useWaitingFlows, WaitingFlowLine } from "../flow/waiting-flows";
import { agentLine } from "../mcp/agent-text";
import { ApprovalDialog } from "../mcp/approval-dialog";
import { clock } from "../mcp/clock";
import { useApprovalClock } from "../mcp/approvals-host";
import {
  approvalStore,
  type ApprovalStore,
  createApprovalStore,
  currentRequest,
  opened,
  resetApprovals,
  reveal,
} from "../mcp/approvals";
import { answeredWith, type Press } from "../mcp/repeat-press";
import { useMcpSessions } from "../mcp/sessions";
import { useMcpStrings } from "../mcp/strings";
import { useLatest } from "../mcp/waiting";
import { useHost, useRpcQuery } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";
import { useRunStrings } from "../run/strings";
import { Button } from "../ui/button";
import { FOCUS_RING_THIN } from "../ui/focus-ring";
import { useWelcomeStrings } from "./strings";
import type { Source } from "./linked-machines";
import { runsUnasked } from "./remote-access";
import {
  answerable,
  type Asked,
  dropGone,
  mergeRows,
  settled,
  type WaitingRow,
} from "./waiting-rows";

/** 현황에서 연 요청. 프로젝트 없는 요청의 승인 창(App.tsx)은 이것이 떠 있는 동안 기다린다. */
export const overviewApprovals = createApprovalStore();
export const OVERVIEW_APPROVALS: readonly ApprovalStore[] = [overviewApprovals];

const NAME_CHARS = 80;
const TOOLTIP_CHARS = 300;

/**
 * 한 줄 자리의 에이전트 글. 보이지 않는 글자와 줄바꿈은 표지가 되고(agent-text.ts), 따로 떼어(`bdi`) 오른쪽에서 왼쪽으로 쓰는 글자가 옆 칸의
 * 차례를 바꾸지 못하며, 넘치면 잘린다.
 */
function AgentText({
  text,
  max = NAME_CHARS,
  className = "",
}: {
  text: string;
  max?: number;
  className?: string;
}) {
  return (
    <bdi className={`inline-block max-w-full truncate align-bottom ${className}`}>
      {agentLine(text, max)}
    </bdi>
  );
}

const runsOf = (client: RpcClient, signal: AbortSignal): AsyncIterable<RunOverview> =>
  client.stream("run.overview", null, { signal });

/** 모든 프로젝트의 도는 실행. `on` 인 동안만 듣는다. */
export function useRuns(on: boolean): RunOverview | undefined {
  return useLatest(useHost().client, runsOf, on);
}

export function Section({
  title,
  count = 0,
  aside,
  children,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="pt-3">
      <div className="flex h-[24px] items-center gap-2 px-3">
        <h2 className="text-ui-sm font-semibold">{title}</h2>
        {count > 0 && (
          <span className="text-ui-sm text-ui-muted-foreground tabular-nums">{count}</span>
        )}
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

/** 프로젝트의 이름과 가는 길. `machine` 은 다른 머신의 프로젝트일 때 그 머신이다. 레지스트리에서 지운 프로젝트의 요청 · 기록이 남아 있을 수 있다. */
export interface ProjectNames {
  nameOf(projectId: string | null, machine?: string): string;
  known(projectId: string | null, machine?: string): projectId is string;
  /** 이 화면을 남기고 그 프로젝트의 탭을 연다. */
  goTo(projectId: string, machine?: string): void;
}

const reasonOf = (error: unknown) => (error as { data?: { reason?: string } }).data?.reason;

/** 에이전트가 승인 없이 명령을 보낼 수 있는 원격 호스트. 없으면 그리지 않는다. 누르면 원격 호스트 목록으로 간다. */
export function OpenHosts({ onOpen }: { onOpen(): void }) {
  const S = useWelcomeStrings().overview;
  const hosts = useRpcQuery("remote.hosts.list", null).data?.hosts ?? [];
  const open = hosts.filter((h) => runsUnasked(h.access));
  if (open.length === 0) return null;
  return (
    <p
      data-testid="overview-open-hosts"
      className="flex flex-wrap items-center gap-x-2 px-3 pt-3 text-ui-sm"
    >
      <TriangleAlert size={13} aria-hidden className="flex-none text-ui-warning" />
      <span>{S.openHosts}:</span>
      {open.map((h) => (
        <Button key={h.name} variant="ghost" onClick={onOpen}>
          {h.name}
        </Button>
      ))}
    </p>
  );
}

/** 기다리는 요청. 없으면 그리지 않는다. */
export function WaitingRequests({
  asked,
  linked,
  names,
  armDelayMs,
}: {
  asked: readonly Asked[];
  /** 요청이 온 그 연결이 아직 열려 있는가. */
  linked(source: Source): boolean;
  names: ProjectNames;
  /** 허용 버튼을 잠그는 시간. 시험만 바꾼다. */
  armDelayMs?: number;
}) {
  const { client } = useHost();
  const S = useWelcomeStrings().overview;
  const [rows, setRows] = useState<readonly WaitingRow[]>([]);
  const latest = useRef(rows);
  latest.current = rows;
  /** 요청이 어떻게 끝났는가. 모르는 동안은 없다. */
  const [ends, setEnds] = useState<ReadonlyMap<string, string>>(new Map());
  const [failure, setFailure] = useState<string>();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const flows = useWaitingFlows(client);
  const now = useNow(1000, rows.length > 0 || flows.length > 0);
  /** 누름을 보냈고 답이 오지 않은 요청. */
  const busy = useRef(new Set<string>());
  useApprovalClock(overviewApprovals);
  const shown = useStore(overviewApprovals);
  // 저장소에는 하나만 넣는다 — 그 id 는 다른 머신의 요청과 겹칠 수 있어, 누구의 것인지는 줄의 열쇠로 안다.
  const front = useRef<string>(undefined);
  const current = currentRequest(shown);
  const currentRow = current && rows.find((r) => r.key === front.current);

  const end = useCallback(
    (key: string, how: string) => setEnds((m) => new Map(m).set(key, how)),
    [],
  );
  const closeDialog = useCallback((key?: string) => {
    if (key !== undefined && front.current !== key) return;
    front.current = undefined;
    resetApprovals(overviewApprovals);
  }, []);

  useEffect(() => setRows((r) => mergeRows(r, asked, performance.now())), [asked]);
  const held = hovered || focused;
  useEffect(() => setRows((r) => dropGone(r, held, performance.now())), [held, now]);

  // 연결이 바뀌면 이 화면이 열어 둔 요청은 그 연결의 것이 아니다.
  useEffect(() => () => closeDialog(), [client, closeDialog]);

  // 남이 끝낸 요청: 승인 창을 내리고 이유를 묻는다. 끝난 요청은 열리지 않고 이유만 온다. 연결이 끊긴 것이면 물을 곳이 없다.
  useEffect(() => {
    for (const row of rows) {
      const { key, source, request } = row;
      if (answerable(row)) continue;
      closeDialog(key);
      if (row.goneAt === undefined || ends.has(key)) continue;
      if (!linked(source)) {
        end(key, S.stale(S.justNow));
        continue;
      }
      if (busy.current.has(key)) continue;
      busy.current.add(key);
      source.client
        .call("mcp.approval.open", { id: request.id })
        .then(
          () => undefined,
          (error: unknown) => end(key, reasonOf(error) === "answered" ? S.answered : S.ended),
        )
        .finally(() => busy.current.delete(key));
    }
  }, [rows, ends, end, linked, closeDialog, S]);

  if (!client) return null;

  /** 요청이 끝나 있었으면 그 줄에, 아니면 목록 아래에 알린다. */
  const failed = (key: string) => (error: unknown) => {
    const reason = reasonOf(error);
    if (reason === "answered" || reason === "ended")
      end(key, reason === "answered" ? S.answered : S.ended);
    else {
      setEnds((m) => new Map([...m].filter(([other]) => other !== key)));
      setFailure(S.answerFailed);
    }
  };
  const open = ({ key, source, request: { id } }: WaitingRow, press: Press) => {
    if (busy.current.has(key)) return;
    setFailure(undefined);
    // 이어진 둘째 누름이 같은 자리에 뜬 창의 [거부] 에 닿아도 답이 아니다.
    answeredWith(press);
    // 이 화면이 받은 프로젝트 없는 요청은 그 승인 창이 이미 있다. 그 저장소는 이 머신의 것이다.
    if (
      source.machine === undefined &&
      approvalStore.getState().requests.some((r) => r.id === id)
    ) {
      reveal(approvalStore, id);
      return;
    }
    busy.current.add(key);
    source.client
      .call("mcp.approval.open", { id })
      .then((request: McpApprovalRequest) => {
        // 내용이 오는 사이 끝났거나 끊겼거나 다른 요청의 창이 떴으면 띄우지 않는다.
        const row = latest.current.find((r) => r.key === key);
        if (!row || !answerable(row) || currentRequest(overviewApprovals.getState())) return;
        front.current = key;
        opened(overviewApprovals, {
          ...request,
          answers: request.answers.filter((a) => a === "deny" || a === "once"),
        });
      })
      .catch(failed(key))
      .finally(() => busy.current.delete(key));
  };
  /** 그 요청이 온 연결로만 답한다. */
  const answer = ({ key }: WaitingRow, choice: McpApprovalAnswer) => {
    const row = latest.current.find((r) => r.key === key);
    if (!row || !answerable(row)) return;
    setFailure(undefined);
    closeDialog(key);
    end(key, S.state(choice === "deny" ? "denied" : "allowed"));
    row.source.client
      .call("mcp.approval.answer", { id: row.request.id, answer: choice })
      .catch(failed(key));
  };
  const alive = rows.filter((r) => r.goneAt === undefined);
  return (
    <>
      {(rows.length > 0 || flows.length > 0) && (
        <Section title={S.waiting} count={alive.length + flows.length}>
          {/* 요청이 많아도 실행과 프로젝트를 화면 밖으로 밀지 않는다. */}
          <ul
            className="max-h-[40vh] overflow-y-auto"
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={(e) => setFocused(e.currentTarget.contains(e.relatedTarget))}
          >
            {rows.map((row) => (
              <RequestLine
                key={row.key}
                request={row.request}
                machine={row.source.machine}
                names={names}
                // 끝난 줄에는 버튼을 두지 않는다 — 이유를 아직 모르면 비워 둔다. 링크가 이어 붙는 동안도 답할 수 없다.
                end={
                  ends.get(row.key) ??
                  (answerable(row) ? undefined : row.goneAt === undefined ? S.stale(S.justNow) : "")
                }
                now={now}
                onOpen={(e) => settled(row, e) && open(row, e)}
                onDeny={(e) => {
                  if (!settled(row, e)) return;
                  answeredWith(e);
                  answer(row, "deny");
                }}
              />
            ))}
            {flows.map((f) => (
              <WaitingFlowLine
                key={`flow:${f.runId}`}
                item={f}
                project={names.nameOf(f.projectId)}
                now={now}
                onGo={names.known(f.projectId) ? () => names.goTo(f.projectId) : undefined}
              />
            ))}
          </ul>
        </Section>
      )}
      {failure !== undefined && (
        <p role="alert" className="px-3 py-1 text-ui-sm text-ui-danger">
          {failure}
        </p>
      )}
      {current && currentRow && (
        <ApprovalDialog
          key={shown.shown.get(current.id)}
          request={current}
          origin={currentRow.source.machine}
          project={names.nameOf(current.projectId, currentRow.source.machine)}
          index={alive.indexOf(currentRow) + 1}
          total={alive.length}
          now={now}
          onAnswer={(choice) => answer(currentRow, choice)}
          onDismiss={() => closeDialog(currentRow.key)}
          armDelayMs={armDelayMs}
        />
      )}
    </>
  );
}

function RequestLine({
  request: r,
  machine,
  names,
  end,
  now,
  onOpen,
  onDeny,
}: {
  request: McpWaitingRequest;
  machine: string | undefined;
  names: ProjectNames;
  /** 끝났으면 그 결과. */
  end: string | undefined;
  now: number;
  onOpen(press: Press): void;
  onDeny(press: Press): void;
}) {
  const S = useWelcomeStrings().overview;
  const A = useMcpStrings().approval;
  const project = agentLine(names.nameOf(r.projectId, machine), NAME_CHARS);
  const label = (action: string) => S.onRequest(action, project, agentLine(r.tool, NAME_CHARS));
  const { projectId } = r;
  // 끝나면 누르려던 버튼이 사라진다. 포커스가 문서로 빠지지 않게 그 줄이 받는다. 지운 요소의 blur 는 오지 않으므로 받은 것만 적는다.
  const line = useRef<HTMLLIElement>(null);
  const onButton = useRef(false);
  const over = end !== undefined;
  useLayoutEffect(() => {
    if (over && onButton.current) line.current?.focus();
    if (over) onButton.current = false;
  }, [over]);
  return (
    <li
      ref={line}
      data-testid="overview-request"
      data-request={r.id}
      data-origin={machine}
      tabIndex={-1}
      className={`flex min-h-[30px] flex-wrap items-center gap-x-2 px-3 py-0.5 ${FOCUS_RING_THIN} focus-visible:ring-inset`}
    >
      <span className="w-[180px] flex-none truncate font-semibold max-[760px]:w-auto max-[760px]:max-w-full">
        <AgentText text={names.nameOf(r.projectId, machine)} />
      </span>
      <MachineMark machine={machine} />
      <span
        className="flex min-w-0 flex-1 basis-[220px] items-baseline gap-2 overflow-hidden"
        title={agentLine(r.summary, TOOLTIP_CHARS)}
      >
        {/* 긴 에이전트 이름이 무엇을 청했는지를 밀어내지 못하게 툴과 등급은 줄지 않는다. */}
        <AgentText text={r.tool} className="max-w-[60%] flex-none font-mono text-ui-sm" />
        <span
          className={`flex-none text-ui-sm ${r.tier === "dangerous" ? "font-semibold text-ui-danger" : "text-ui-muted-foreground"}`}
        >
          {A.tier[r.tier]}
        </span>
        {r.client === null ? (
          <span className="min-w-0 truncate text-ui-sm text-ui-muted-foreground">
            {A.unknownAgent}
          </span>
        ) : (
          <AgentText text={r.client} className="min-w-0 text-ui-sm text-ui-muted-foreground" />
        )}
      </span>
      {/* 결과가 이 자리에 나타날 때 읽히게 늘 둔다. */}
      <span
        role="status"
        data-testid="overview-request-end"
        className={end ? "min-w-0 text-ui-sm text-ui-muted-foreground" : "sr-only"}
      >
        {end}
      </span>
      {end === undefined && (
        <span
          className="flex flex-none items-center gap-1"
          onFocus={() => (onButton.current = true)}
          onBlur={() => (onButton.current = false)}
        >
          <span className="pr-1 text-ui-sm text-ui-muted-foreground tabular-nums">
            {A.remaining(clock(r.expiresAt - now))}
          </span>
          <Button aria-label={label(S.view)} onClick={onOpen}>
            {S.view}
          </Button>
          {names.known(projectId, machine) && (
            <Button
              variant="ghost"
              aria-label={label(S.goTo)}
              onClick={() => names.goTo(projectId, machine)}
            >
              {S.goTo}
            </Button>
          )}
          <Button variant="ghost" aria-label={label(A.deny)} onClick={onDeny}>
            {A.deny}
          </Button>
        </span>
      )}
    </li>
  );
}

function GoToButton({
  projectId,
  machine,
  names,
}: {
  projectId: string;
  machine?: string;
  names: ProjectNames;
}) {
  const S = useWelcomeStrings().overview;
  return (
    <Button
      variant="ghost"
      size="icon"
      muted
      aria-label={`${S.goTo}: ${agentLine(names.nameOf(projectId, machine), NAME_CHARS)}`}
      tooltip={S.goTo}
      onClick={() => names.goTo(projectId, machine)}
    >
      <ExternalLink size={13} aria-hidden />
    </Button>
  );
}

export interface RunningRun {
  readonly run: RunOverview["runs"][number];
  /** 다른 머신에서 돌면 그 머신. */
  readonly machine?: string;
  /** 그 머신과 끊겼으면 끊긴 때. 그때의 상태다. */
  readonly staleAt?: number;
}

/** 도는 실행. 없으면 그리지 않는다. */
export function RunningNow({
  runs,
  names,
  ago,
}: {
  runs: readonly RunningRun[];
  names: ProjectNames;
  ago: Ago;
}) {
  const S = useWelcomeStrings().overview;
  const T = useRunStrings();
  if (runs.length === 0) return null;
  return (
    <Section title={S.running} count={runs.length}>
      <ul>
        {runs.map(({ run: r, machine, staleAt }) => (
          <li
            key={`${machine ?? ""}/${r.runId}`}
            data-testid="overview-run"
            className={`flex min-h-[26px] items-center gap-2 px-3 ${staleAt === undefined ? "" : "text-ui-muted-foreground"}`}
          >
            <span className="w-[180px] flex-none truncate font-semibold max-[760px]:w-[120px]">
              <AgentText text={names.nameOf(r.projectId, machine)} />
            </span>
            <MachineMark machine={machine} />
            {staleAt === undefined && (
              <span className="size-[7px] flex-none rounded-full bg-git-added" aria-hidden />
            )}
            {/* 구성은 에이전트도 만든다(`run_config_upsert`). */}
            <AgentText text={r.name} className="min-w-0" />
            <span className="flex-none text-ui-sm text-ui-muted-foreground">
              {staleAt !== undefined
                ? S.stale(ago(staleAt))
                : r.phase
                  ? T.phase(r.phase.kind)
                  : r.ready?.state === "waiting"
                    ? T.ready.waiting
                    : r.ready?.state === "timedOut"
                      ? T.ready.timedOut
                      : T.state(r.state)}
            </span>
            {r.byAgent && (
              <Bot
                size={12}
                role="img"
                aria-label={S.byAgent}
                className="flex-none text-ui-muted-foreground"
              />
            )}
            <span className="flex-1" />
            <span className="flex-none text-ui-sm text-ui-muted-foreground">
              {ago(r.startedAt)}
            </span>
            {names.known(r.projectId, machine) && (
              <GoToButton projectId={r.projectId} machine={machine} names={names} />
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export interface ProjectState {
  running: number;
  agents: number;
  lastAt: number | undefined;
}

/** 프로젝트마다의 실행 수 · 에이전트 수 · 마지막 활동. */
export function useProjectStates(
  projects: readonly Project[],
  runs: RunOverview | undefined,
  on: boolean,
): ReadonlyMap<string, ProjectState> {
  const sessions = useMcpSessions();
  const calls = useRpcQuery("mcp.audit.last", null, { enabled: on });
  const states = new Map<string, ProjectState>(
    projects.map((p) => [p.id, { running: 0, agents: 0, lastAt: p.openedAt ?? undefined }]),
  );
  const later = (id: string, at: number) => {
    const state = states.get(id);
    if (state) state.lastAt = Math.max(state.lastAt ?? 0, at);
  };
  for (const l of runs?.last ?? []) later(l.projectId, l.at);
  for (const c of calls.data ?? []) later(c.projectId, c.at);
  for (const r of runs?.runs ?? []) {
    const state = states.get(r.projectId);
    if (state) state.running += 1;
  }
  for (const s of sessions) {
    const state = s.projectId === null ? undefined : states.get(s.projectId);
    if (state) state.agents += 1;
  }
  return states;
}

/** 이 요소가 화면에 들어왔는가. */
function useOnScreen() {
  const ref = useRef<HTMLSpanElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver((entries) =>
      setOn(entries.at(-1)?.isIntersecting === true),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, on] as const;
}

/** 프로젝트 줄의 오른쪽: 브랜치 · 변경 · 푸시하지 않은 커밋 · 실행 · 에이전트 · 마지막 활동. 읽지 못하면 이유와 [다시 시도]. */
export function ProjectCells({
  project,
  state,
  ago,
  on,
}: {
  project: Project;
  state?: ProjectState;
  ago: Ago;
  /** 현황이 보이는가. 거짓이면 git 을 세지 않는다. */
  on: boolean;
}) {
  const S = useWelcomeStrings();
  const O = S.overview;
  const { client, key } = useHost();
  const queries = useQueryClient();
  const [ref, onScreen] = useOnScreen();
  const [retrying, setRetrying] = useState(false);
  const params = { projectId: project.id, fresh: false };
  const git = useRpcQuery("git.overview", params, { retry: false, enabled: on && onScreen });
  const retry = async () => {
    if (!client) return;
    setRetrying(true);
    try {
      const next = await client.call("git.overview", { projectId: project.id, fresh: true });
      queries.setQueryData(rpcQueryKey(key, "git.overview", params), next);
    } catch {
      // 이유가 바뀌었을 수 있다.
      await git.refetch();
    } finally {
      setRetrying(false);
    }
  };
  const g: GitOverview | undefined = git.data;
  const branch = g?.head?.kind === "branch" ? g.head.name : undefined;
  const cell = "flex flex-none items-center gap-1 text-ui-sm text-ui-muted-foreground";
  const mark = (n: number | null | undefined, icon: ReactNode, label: (n: number) => string) => (
    <span className={`${cell} w-[34px] tabular-nums`}>
      {n ? (
        <span className="flex items-center gap-1" title={label(n)} role="img" aria-label={label(n)}>
          {icon}
          {n}
        </span>
      ) : null}
    </span>
  );
  return (
    <span ref={ref} className="flex min-w-0 flex-none items-center gap-2">
      {git.error ? (
        <>
          <span role="alert" className="flex items-center gap-1 text-ui-sm text-ui-danger">
            <TriangleAlert size={12} aria-hidden className="flex-none" />
            {reasonOf(git.error) === "rootMissing" ? O.rootMissing : O.gitFailed}
          </span>
          <Button variant="ghost" disabled={retrying} onClick={() => void retry()}>
            {O.retry}
          </Button>
        </>
      ) : (
        <>
          <span className={`${cell} w-[130px]`}>
            {branch && (
              <span
                data-testid="welcome-branch"
                aria-label={S.list.branch(branch)}
                title={S.list.branch(branch)}
                role="img"
                className="flex min-w-0 items-center gap-1"
              >
                <GitBranch size={11} aria-hidden className="flex-none" />
                <span className="truncate">{branch}</span>
              </span>
            )}
          </span>
          {mark(g?.changes, <FileDiff size={11} aria-hidden />, O.changes)}
          {mark(g?.ahead, <ArrowUp size={11} aria-hidden />, O.ahead)}
          {mark(state?.running, <Play size={11} aria-hidden />, O.runs)}
          {mark(state?.agents, <Bot size={12} aria-hidden />, O.agents)}
          <span className={`${cell} w-[72px] justify-end`}>
            {state?.lastAt !== undefined && ago(state.lastAt)}
          </span>
        </>
      )}
    </span>
  );
}

const STATES: readonly McpRequestState[] = [
  "allowed",
  "denied",
  "timedOut",
  "cancelled",
  "appClosed",
  "noWindow",
  "backlog",
  "changed",
  "auto",
];

const PAGE = 50;
const MAX_PAGE = 500;

/** 요청 이력. 지난 요청을 다시 허용하는 길은 없다. `changes` 가 바뀌면 보이던 만큼 다시 읽는다. */
export function RequestHistory({
  names,
  ago,
  changes,
}: {
  names: ProjectNames;
  ago: Ago;
  changes: number;
}) {
  const S = useWelcomeStrings().overview;
  const M = useMcpStrings();
  const { client } = useHost();
  const locale = useI18n().locales[0];
  const [state, setState] = useState<McpRequestState | "">("");
  const [page, setPage] = useState<McpRequestsPage>();
  const [failed, setFailed] = useState(false);
  // 앞 요청의 늦은 답이 새 목록을 덮지 않게.
  const asked = useRef(0);
  const shown = useRef(0);
  shown.current = page?.entries.length ?? 0;

  const read = useCallback(
    async (cursor: string | null, limit: number) => {
      if (!client) return;
      const mine = ++asked.current;
      try {
        const next = await client.call("mcp.requests.list", {
          projectId: null,
          state: state === "" ? null : state,
          auto: false,
          cursor,
          limit,
        });
        if (mine !== asked.current) return;
        setFailed(false);
        setPage((p) =>
          cursor === null || !p ? next : { ...next, entries: [...p.entries, ...next.entries] },
        );
      } catch (error) {
        console.warn("[overview] could not read the request history", error);
        if (mine === asked.current) setFailed(true);
      }
    },
    [client, state],
  );
  useEffect(() => {
    void read(null, Math.min(MAX_PAGE, Math.max(PAGE, shown.current)));
  }, [read, changes]);

  const rows = page?.entries ?? [];
  const how = (r: McpRequestRow) =>
    r.state !== "allowed"
      ? S.state(r.state)
      : r.outcome === "error"
        ? S.allowedFailed
        : r.approval === "session"
          ? S.allowedSession
          : S.allowedOnce;
  return (
    <Section
      title={S.history}
      aside={
        <NativeSelect
          aria-label={S.historyFilter}
          size="sm"
          value={state}
          onChange={(e) => {
            shown.current = 0;
            setPage(undefined);
            setState(e.currentTarget.value as McpRequestState | "");
          }}
        >
          <option value="">{S.historyAll}</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {S.state(s)}
            </option>
          ))}
        </NativeSelect>
      }
    >
      {failed && (
        <p role="alert" className="flex items-center gap-2 px-3 py-1 text-ui-danger">
          {S.historyFailed}
          <Button onClick={() => void read(null, PAGE)}>{S.retry}</Button>
        </p>
      )}
      {page && rows.length === 0 && (
        <p className="px-3 py-1 text-ui-muted-foreground">
          {state === "" ? S.historyEmpty : S.historyNoMatch}
        </p>
      )}
      <ul>
        {rows.map((r) => (
          <li
            key={r.id}
            data-testid="overview-history"
            className="flex min-h-[26px] flex-wrap items-center gap-x-2 px-3"
          >
            <span className="w-[180px] flex-none truncate max-[760px]:w-[120px]">
              <AgentText text={names.nameOf(r.projectId)} />
            </span>
            <span
              className={`w-[150px] flex-none truncate text-ui-sm ${r.state === "changed" || (r.state === "allowed" && r.outcome === "error") ? "text-ui-danger" : ""}`}
              title={how(r)}
            >
              {how(r)}
            </span>
            <span className="flex min-w-0 flex-1 basis-[160px] items-baseline gap-2 overflow-hidden">
              <AgentText text={r.tool} className="max-w-[60%] flex-none font-mono text-ui-sm" />
              <RequestTarget row={r} />
              {r.client === null ? (
                <span className="min-w-0 truncate text-ui-sm text-ui-muted-foreground">
                  {M.approval.unknownAgent}
                </span>
              ) : (
                <AgentText
                  text={r.client}
                  className="min-w-0 text-ui-sm text-ui-muted-foreground"
                />
              )}
            </span>
            <span
              className="flex-none text-ui-sm text-ui-muted-foreground"
              title={new Date(r.at).toLocaleString(locale)}
            >
              {ago(r.at)}
            </span>
            <span className="w-[24px] flex-none">
              {names.known(r.projectId) && <GoToButton projectId={r.projectId} names={names} />}
            </span>
          </li>
        ))}
      </ul>
      {page?.nextCursor != null && (
        <Button
          variant="ghost"
          className="mx-2 my-1"
          onClick={() => void read(page.nextCursor, PAGE)}
        >
          {S.historyMore}
        </Button>
      )}
    </Section>
  );
}

function RequestTarget({ row }: { row: McpRequestRow }) {
  const target = requestTarget(row);
  if (target === undefined) return null;
  return (
    <span data-testid="overview-history-target" className="flex min-w-0 text-ui-sm">
      <AgentText text={target} />
    </span>
  );
}

/** 그 툴이 겨누는 것의 인자 이름. 앞의 것이 먼저다. */
const TARGETS = ["host", "configId", "connectionId", "id", "path", "root"] as const;

/**
 * 무엇을 겨눈 요청인가(구성 · 연결 · 호스트 · 흐름 · 파일). 인자 요약에는 SQL 이 없고 글자 수만 있다 — 명령과 값은 여기 보이지 않는다.
 * 길어서 잘린 요약은 JSON 이 아니라 아무것도 보이지 않는다.
 */
function requestTarget({ tool, args }: McpRequestRow): string | undefined {
  let named: Record<string, unknown>;
  try {
    named = JSON.parse(args) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  // `key` 는 Redis 툴에서는 데이터의 키다.
  if (tool === "settings_set" || tool === "settings_get")
    return typeof named.key === "string" ? named.key : undefined;
  for (const name of TARGETS) {
    const value = named[name];
    if (typeof value !== "string" || value === "") continue;
    return name === "path" && typeof named.line === "number" ? `${value}:${named.line}` : value;
  }
  return undefined;
}
