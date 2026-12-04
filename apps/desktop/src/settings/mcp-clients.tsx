// 설정 > MCP 의 「자동 등록」(05-mcp.md 「클라이언트 자동 등록」 · F10-5, 19-v1-plan V1-23): 에이전트 클라이언트(Claude Code · Codex ·
// Cursor)마다 전역 · 고른 프로젝트의 `pitwall` 항목을 보이고, 등록 · 해제 · 바꾸기를 「계획 → 승인 → 해시」 로 한다.
//
// - 판정은 Host 가 한다(`crates/pw-mcp-clients`): 설치 여부 · 항목 상태 · 쓰는 길(공식 CLI 또는 파일)은 `mcp.clients.detect`, 바뀔
//   내용(파일 diff 또는 부를 CLI 명령줄)은 `mcp.clients.plan`. 화면은 그것을 그대로 보인다.
// - 사람이 「승인하고 쓰기」 를 누를 때만 `mcp.clients.apply` 를 그 계획의 `digest` 와 부른다 — Host 는 계획을 다시 세워 해시가
//   다르면 쓰지 않는다(`CONFLICT` · `stale` → 새 계획을 다시 보인다).
// - 다른 `pitwall` 항목이 있으면 등록 계획은 `conflict` 이고, 사람이 「바꾸는 변경 보기」 를 고른 뒤에만 `replace` 계획을 세운다.
// - 프로젝트 범위는 위 「프로젝트」 고르기의 프로젝트다. 프로젝트 파일은 커밋될 수 있다는 것을 승인 화면에 보인다.

import {
  ERROR_CODE,
  type McpClientAction,
  type McpClientId,
  type McpClientPlan,
  type McpClientPlanParams,
  type McpClientTarget,
  RpcCallError,
} from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { type McpStrings, useMcpStrings } from "../mcp/strings";
import { useHost, useRpcQuery } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";

const BUTTON =
  "rounded-sm border border-ui-border bg-ui-panel px-2 py-0.5 hover:bg-ui-hover disabled:opacity-50";
const NOTE = "text-[12px] text-ui-muted-foreground";
const ALERT = "text-[12px] text-ui-accent";
const PRE =
  "max-h-64 overflow-auto rounded-sm border border-ui-border p-2 font-mono text-[11px] whitespace-pre";

type C = McpStrings["settings"]["clients"];

/** 제품 이름 — 번역하지 않는다. */
const CLIENT_NAMES: Record<McpClientId, string> = {
  claudeCode: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

/** 명령줄을 사람이 읽게 — 공백이 든 인자만 따옴표로 감싼다(보이기만 한다. Host 는 배열 그대로 넘긴다). */
export function commandLine(argv: readonly string[]): string {
  return argv.map((a) => (/[\s"']/.test(a) || a === "" ? JSON.stringify(a) : a)).join(" ");
}

type Pending = {
  params: McpClientPlanParams;
  plan?: McpClientPlan;
  /** 다시 세운 계획이다(보는 사이 파일이 바뀌었다). */
  stale?: boolean;
  error?: string;
  busy?: boolean;
};

export function ClientRegistration({ projectId }: { projectId: string }) {
  const C = useMcpStrings().settings.clients;
  const { client, key } = useHost();
  const queryClient = useQueryClient();
  const detect = useRpcQuery(
    "mcp.clients.detect",
    { projectId: projectId || null },
    { retry: false },
  );
  const [pending, setPending] = useState<Pending>();
  const [done, setDone] = useState<string>();

  const plan = async (params: McpClientPlanParams, stale = false) => {
    if (!client) return;
    setDone(undefined);
    setPending({ params, busy: true });
    try {
      const result = await client.call("mcp.clients.plan", params);
      setPending({ params, plan: result, stale });
    } catch (e) {
      setPending({ params, error: message(e) });
    }
  };

  const approve = async (p: Pending) => {
    if (!client || p.plan?.kind !== "ready") return;
    setPending({ ...p, busy: true });
    try {
      await client.call("mcp.clients.apply", { ...p.params, digest: p.plan.digest });
      setPending(undefined);
      setDone(targetKey(p.params));
      await queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "mcp.clients.detect") });
    } catch (e) {
      if (e instanceof RpcCallError && e.code === ERROR_CODE.CONFLICT) {
        await plan(p.params, true);
        return;
      }
      setPending({ ...p, busy: false, error: C.applyFailed(message(e)) });
    }
  };

  const start = (target: McpClientTarget, action: McpClientAction) =>
    void plan({
      client: target.client,
      scope: target.scope,
      projectId: target.scope === "project" ? projectId : null,
      action,
      replace: false,
    });

  const view = detect.data;
  return (
    <div data-setting="clients" className="flex flex-col gap-1">
      <span>{C.title}</span>
      <span className={NOTE}>{C.intro}</span>
      {!view && !detect.error && <span className={NOTE}>{C.loading}</span>}
      {detect.error && (
        <span role="alert" className={ALERT}>
          {C.failed(message(detect.error))}
        </span>
      )}
      {view && (
        <>
          {view.command ? (
            <span data-clients-command="" className={NOTE}>
              {C.command(view.command.program)}
            </span>
          ) : (
            <span role="alert" className={ALERT}>
              {C.commandProblem(view.commandProblem ?? "")}
            </span>
          )}
          {view.targets.map((t) => {
            const id = targetKey(t);
            const open = pending && targetKey(pending.params) === id ? pending : undefined;
            return (
              <div key={id} data-client={id} className="flex flex-col gap-0.5">
                <TargetRow
                  target={t}
                  canRegister={view.command !== null}
                  disabled={pending?.busy === true}
                  onAction={(action) => start(t, action)}
                  C={C}
                />
                {done === id && (
                  <span role="status" className={NOTE}>
                    {C.done}
                  </span>
                )}
                {open && (
                  <Approval
                    pending={open}
                    C={C}
                    onApprove={() => void approve(open)}
                    onReplace={() => void plan({ ...open.params, replace: true })}
                    onCancel={() => setPending(undefined)}
                  />
                )}
              </div>
            );
          })}
          {!projectId && <span className={NOTE}>{C.projectHint}</span>}
        </>
      )}
    </div>
  );
}

function targetKey(t: { client: McpClientId; scope: string }): string {
  return `${t.client}-${t.scope}`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function TargetRow({
  target,
  canRegister,
  disabled,
  onAction,
  C,
}: {
  target: McpClientTarget;
  canRegister: boolean;
  disabled: boolean;
  onAction(action: McpClientAction): void;
  C: C;
}) {
  const entry = target.entry;
  const state =
    entry.kind === "unreadable"
      ? C.entry.unreadable(entry.reason)
      : entry.kind === "linked"
        ? C.entry.linked(entry.link)
        : C.entry[entry.kind];
  const blocked = entry.kind === "unreadable" || entry.kind === "linked";
  const writer = target.writer.kind === "cli" ? C.writerCli(target.writer.version) : C.writerFile;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-56 shrink-0">
        {CLIENT_NAMES[target.client]} ({C.scope[target.scope]})
      </span>
      <span data-entry={entry.kind} className={blocked ? ALERT : undefined}>
        {state}
      </span>
      {!target.installed && <span className={NOTE}>{C.notInstalled}</span>}
      <code className="font-mono text-[11px] text-ui-muted-foreground">{target.configPath}</code>
      {!blocked && <span className={NOTE}>{writer}</span>}
      {entry.kind === "absent" && (
        <button
          type="button"
          data-action="register"
          className={BUTTON}
          disabled={disabled || !canRegister}
          onClick={() => onAction("register")}
        >
          {C.register}
        </button>
      )}
      {entry.kind === "different" && (
        <button
          type="button"
          data-action="replace"
          className={BUTTON}
          disabled={disabled || !canRegister}
          onClick={() => onAction("register")}
        >
          {C.replace}
        </button>
      )}
      {(entry.kind === "same" || entry.kind === "different") && (
        <button
          type="button"
          data-action="unregister"
          className={BUTTON}
          disabled={disabled}
          onClick={() => onAction("unregister")}
        >
          {C.unregister}
        </button>
      )}
    </div>
  );
}

function Approval({
  pending,
  C,
  onApprove,
  onReplace,
  onCancel,
}: {
  pending: Pending;
  C: C;
  onApprove(): void;
  onReplace(): void;
  onCancel(): void;
}) {
  const { plan, error, busy, stale, params } = pending;
  // Codex 는 신뢰한 프로젝트의 `.codex/config.toml` 만 읽는다(05 「클라이언트 자동 등록」).
  const codexTrust = params.client === "codex" && params.scope === "project" && (
    <span data-codex-trust="" className={NOTE}>
      {C.approvalCodexTrust}
    </span>
  );
  const cancel = (
    <button type="button" data-action="cancel" className={BUTTON} onClick={onCancel}>
      {C.cancel}
    </button>
  );
  return (
    <div
      data-approval=""
      role="group"
      aria-label={C.approvalTitle}
      className="ml-4 flex flex-col gap-1 rounded-sm border border-ui-border p-2"
    >
      {stale && (
        <span role="status" className={ALERT}>
          {C.stale}
        </span>
      )}
      {codexTrust}
      {plan?.kind === "ready" && (
        <>
          <span className="font-semibold">{C.approvalTitle}</span>
          {plan.change.kind === "cli" ? (
            <>
              <span className={NOTE}>{C.approvalCli}</span>
              {plan.change.commands.map((c, i) => (
                <div key={i} data-command={i} className="flex flex-col">
                  <code className="font-mono text-[12px] whitespace-pre-wrap">
                    {commandLine(c.argv)}
                  </code>
                  <span className={NOTE}>{C.approvalCwd(c.cwd)}</span>
                </div>
              ))}
            </>
          ) : (
            <>
              <span className={NOTE}>{C.approvalFile}</span>
              {plan.change.via && (
                <span data-via="" className={ALERT}>
                  {C.approvalVia(plan.change.via, plan.change.path)}
                </span>
              )}
              <pre data-diff="" className={PRE}>
                {plan.change.diff}
              </pre>
              {plan.change.created && <span className={NOTE}>{C.approvalCreated}</span>}
            </>
          )}
          {plan.committable && (
            <span data-committable="" className={ALERT}>
              {C.approvalCommittable}
            </span>
          )}
          {plan.backup && <span className={NOTE}>{C.approvalBackup(plan.backup)}</span>}
          <div className="flex gap-2">
            <button
              type="button"
              data-action="approve"
              className={BUTTON}
              disabled={busy}
              onClick={onApprove}
            >
              {C.approve}
            </button>
            {cancel}
          </div>
        </>
      )}
      {plan?.kind === "conflict" && (
        <>
          <span className={ALERT}>{C.conflict}</span>
          <pre data-existing="" className={PRE}>
            {plan.existing}
          </pre>
          <div className="flex gap-2">
            <button type="button" data-action="show-replace" className={BUTTON} onClick={onReplace}>
              {C.conflictReplace}
            </button>
            {cancel}
          </div>
        </>
      )}
      {plan?.kind === "unchanged" && (
        <>
          <span role="status" className={NOTE}>
            {C.unchanged[plan.reason]}
          </span>
          {cancel}
        </>
      )}
      {plan?.kind === "linked" && (
        <>
          <span role="alert" className={ALERT}>
            {C.entry.linked(plan.link)}
          </span>
          {cancel}
        </>
      )}
      {plan?.kind === "unreadable" && (
        <>
          <span role="alert" className={ALERT}>
            {C.entry.unreadable(plan.reason)}
          </span>
          {cancel}
        </>
      )}
      {error && (
        <>
          <span role="alert" className={ALERT}>
            {error}
          </span>
          {!plan && cancel}
        </>
      )}
    </div>
  );
}
