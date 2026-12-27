// 허용하기 전에 보일 「바뀔 것 · 실행할 것」(`ToolPlan.changes`). MCP 승인 창(approval-dialog.tsx)과 흐름의 실행 확인(flow/flow-run-dialog.tsx)이
// 같은 것을 그린다. 에이전트의 글을 드러내는 규칙은 agent-text.ts, SQL · 파일을 보이는 규칙은 approval-dialog.tsx 의 머리 주석.

import type { PlanChange, SqlStatement } from "@pitwall/rpc-client";
import { memo, type ReactNode, useMemo } from "react";

import { ConnectionMark } from "../db/safety/connection-mark";
import { useDbSafetyStrings } from "../db/safety/strings";
import { FlowChange, isFlowFile } from "../flow/flow-change";
import { FlowInputsView, FlowStepView, type ResumeView, stepNames } from "../flow/plan-step";
import { useFlowStrings } from "../flow/strings";
import { DiffView } from "../git/diff/diff-view";
import { useRunStrings } from "../run/strings";
import { agentLine } from "./agent-text";
import { AgentBlock, AgentLine } from "./agent-view";
import { planDiff } from "./plan-diff";
import type { McpStrings } from "./strings";

type Strings = McpStrings["approval"];

/** 요약 · 경로의 글자 상한. */
export const SUMMARY_CHARS = 500;
/** 조회 문장을 보이는 수. 조회가 아닌 문장(쓰기 · 파괴 등)은 수와 상관없이 모두 보이고, 넘는 조회 문장만 접는다. */
export const STATEMENTS_SHOWN = 50;
/** 문장 하나의 원문을 보일 글자 상한. */
export const STATEMENT_CHARS = 2000;

/**
 * 목록에 보일 문장(원래 순서): 조회가 아닌 문장은 모두, 조회 문장은 앞에서부터 `STATEMENTS_SHOWN` 개까지. 파괴 · 쓰기 문장이 목록
 * 밖에 숨어 「이름을 쳐라」 만 보이는 일이 없게(M5-14 리뷰 F1) — 접히는 것은 조회 문장뿐이다.
 */
export function shownStatements(statements: readonly SqlStatement[]): SqlStatement[] {
  let reads = 0;
  return statements.filter((s) => s.grade !== "read" || ++reads <= STATEMENTS_SHOWN);
}

function FileChange({
  change,
  T,
  phrases,
}: {
  change: Extract<PlanChange, { kind: "file" }>;
  T: Strings;
  phrases: Record<string, string>;
}) {
  const content = useMemo(
    () => planDiff(change.path, change.before, change.after),
    [change.path, change.before, change.after],
  );
  const kind = change.before === null ? "added" : change.after === null ? "deleted" : "modified";
  return (
    <div data-testid="mcp-approval-file" data-status={kind} className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2">
        <span className="flex-none text-ui-sm font-semibold">{T.file[kind]}</span>
        <AgentLine text={change.path} max={SUMMARY_CHARS} T={T} testId="mcp-approval-path" />
      </span>
      {isFlowFile(change.path) && <FlowChange before={change.before} after={change.after} />}
      <div className="h-56 overflow-hidden rounded-sm border border-ui-border">
        <DiffView content={content} mode="unified" phrases={phrases} />
      </div>
    </div>
  );
}

/** 문장의 이름: 파일 여럿 · 파일 하나의 계획이면 그 파일과 줄(실행 구성의 `sql` 종류), 글이면 번호와 줄. */
function statementLabel(
  statement: SqlStatement,
  files: Extract<PlanChange, { kind: "sql" }>["files"],
  T: Strings,
): string {
  const file = statement.file === null ? undefined : files[statement.file];
  return file
    ? T.sql.statementIn(statement.index + 1, agentLine(file.path), statement.line)
    : T.sql.statement(statement.index + 1, statement.line);
}

function SqlChange({ change, T }: { change: Extract<PlanChange, { kind: "sql" }>; T: Strings }) {
  const grade = useDbSafetyStrings().grade;
  const shown = shownStatements(change.statements);
  const folded = change.statements.length - shown.length;
  return (
    <div data-testid="mcp-approval-sql" className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-ui-sm font-semibold">{T.sql.connection}</span>
        <ConnectionMark
          name={agentLine(change.connection.name)}
          production={change.connection.production}
          readOnly={change.connection.readOnly}
        />
      </span>
      {change.files.map((file, at) => (
        <span key={at} className="flex items-baseline gap-2">
          <span className="flex-none text-ui-sm font-semibold">{T.sql.file}</span>
          <AgentLine text={file.path} max={SUMMARY_CHARS} T={T} testId="mcp-approval-sql-file" />
        </span>
      ))}
      {change.transaction && (
        <p data-testid="mcp-approval-sql-transaction" className="text-ui-sm">
          {T.sql.transaction[change.transaction]}
        </p>
      )}
      {change.keepsOnFailure && change.transaction && change.transaction !== "all" && (
        <p role="alert" data-testid="mcp-approval-keeps-on-failure" className="text-ui-warning">
          {T.sql.keepsOnFailure[change.transaction]}
        </p>
      )}
      {change.irreversible && (
        <p role="alert" data-testid="mcp-approval-irreversible" className="text-ui-danger">
          {T.sql.irreversible}
        </p>
      )}
      <p className="text-ui-sm">{T.sql.statements(change.statements.length)}</p>
      <ol className="flex flex-col gap-2">
        {shown.map((statement: SqlStatement, at: number) => (
          <li
            key={at}
            data-testid="mcp-approval-statement"
            data-grade={statement.grade}
            className="flex flex-col gap-0.5"
          >
            <span className="flex items-center gap-2 text-ui-sm">
              <span className="text-ui-muted-foreground">
                {statementLabel(statement, change.files, T)}
              </span>
              <span
                data-testid="mcp-approval-statement-grade"
                className={`font-semibold ${statement.grade === "destructive" ? "text-ui-danger" : ""}`}
              >
                {grade[statement.grade]}
              </span>
            </span>
            <AgentBlock
              text={statement.text}
              max={STATEMENT_CHARS}
              T={T}
              testId="mcp-approval-statement-text"
              height="max-h-24"
            />
          </li>
        ))}
        {folded > 0 && (
          <li data-testid="mcp-approval-folded" className="text-ui-muted-foreground">
            {T.sql.foldedReads(folded)}
          </li>
        )}
      </ol>
    </div>
  );
}

/** 원격 호스트에 보낼 명령. 허용하기 전 마지막 자리라 스크립트와 인수를 줄이지 않는다(크기는 Host 가 묶는다 — `pw_link::ssh::command`). */
function SshChange({ change: c, T }: { change: Extract<PlanChange, { kind: "ssh" }>; T: Strings }) {
  const { secretWarning } = useRunStrings().confirm;
  const row = (label: string, body: ReactNode) => (
    <>
      <dt className="text-ui-sm text-ui-muted-foreground">{label}</dt>
      <dd className="min-w-0">{body}</dd>
    </>
  );
  const whole = Number.POSITIVE_INFINITY;
  return (
    <div data-testid="mcp-approval-ssh" className="flex flex-col gap-2">
      {c.secretLooking && (
        <p role="alert" data-testid="mcp-approval-ssh-secret" className="text-ui-warning">
          {secretWarning}
        </p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5">
        {row(T.ssh.host, <AgentLine text={c.host} T={T} testId="mcp-approval-ssh-host" />)}
        {row(
          T.ssh.address,
          <AgentLine text={c.address} max={whole} T={T} testId="mcp-approval-ssh-address" />,
        )}
        {row(T.ssh.timeout, T.ssh.seconds(c.timeoutSecs))}
        {row(
          T.ssh.script,
          <AgentBlock
            text={c.script}
            max={whole}
            T={T}
            testId="mcp-approval-ssh-script"
            height="max-h-56"
          />,
        )}
        {c.args.length > 0 &&
          row(
            T.ssh.args,
            <ol className="flex flex-col gap-1">
              {c.args.map((arg, i) => (
                <li key={i} className="flex items-baseline gap-2">
                  <span className="flex-none font-mono text-ui-sm text-ui-muted-foreground">
                    ${i + 1}
                  </span>
                  <AgentLine text={arg} max={whole} T={T} testId="mcp-approval-ssh-arg" />
                </li>
              ))}
            </ol>,
          )}
        {c.env.length > 0 &&
          row(
            T.ssh.env,
            <AgentBlock text={c.env.join("\n")} max={whole} T={T} testId="mcp-approval-ssh-env" />,
          )}
      </dl>
    </div>
  );
}

function Change({
  change,
  T,
  phrases,
  steps,
  resume,
}: {
  change: PlanChange;
  resume?: ResumeView;
  T: Strings;
  phrases: Record<string, string>;
  /** 흐름의 단계 id 와 이름. */
  steps: ReadonlyMap<string, string>;
}): ReactNode {
  switch (change.kind) {
    case "file":
      return <FileChange change={change} T={T} phrases={phrases} />;
    case "text":
      return (
        <div data-testid="mcp-approval-text" className="flex flex-col gap-1">
          <AgentLine text={change.label} T={T} testId="mcp-approval-text-label" />
          <AgentBlock text={change.text} T={T} testId="mcp-approval-text-body" />
        </div>
      );
    case "sql":
      return <SqlChange change={change} T={T} />;
    case "ssh":
      return <SshChange change={change} T={T} />;
    case "flowInputs":
      return <FlowInputsView values={change.values} />;
    case "flowStep":
      return <FlowStepView change={change} steps={steps} resume={resume} />;
    default: {
      // 새 갈래를 더하는 행이 여기를 채운다 — 빠뜨리면 타입 검사가 실패한다.
      const unknown: never = change;
      return unknown;
    }
  }
}

/**
 * 바뀔 것 목록. 남은 시한 시계(1초마다)와 잠금이 다이얼로그를 다시 그려도 이 목록은 다시 그리지 않는다(M5-14 재리뷰 G3 — 문장이
 * 수천 개면 한 번 그리는 데 수백 ms 다). 계획 · 문자열이 바뀔 때만 그린다.
 */
export const Changes = memo(function Changes({
  changes,
  T,
  phrases,
  resume,
}: {
  /** 이어서 하는 실행의 확인이면. */
  resume?: ResumeView;
  changes: readonly PlanChange[];
  T: Strings;
  phrases: Record<string, string>;
}) {
  const content = useFlowStrings().confirm.content;
  const steps = useMemo(() => stepNames(changes), [changes]);
  // 쿼리 단계의 SQL 은 그 단계와 같은 깊이다.
  const depths: number[] = [];
  let depth = 0;
  for (const c of changes) {
    if (c.kind === "flowStep") depth = c.inside?.length ?? 0;
    depths.push(depth);
  }
  if (changes.length === 0)
    return <p className="text-ui-sm text-ui-muted-foreground">{T.noChanges}</p>;
  return (
    <section className="flex flex-col gap-2">
      {/* 명령은 바뀔 것의 목록이 아니다. */}
      {steps.size > 0 ? (
        <h3 className="text-ui-sm font-semibold">{content}</h3>
      ) : (
        changes.some((c) => c.kind !== "ssh") && (
          <h3 className="text-ui-sm font-semibold">{T.changes(changes.length)}</h3>
        )
      )}
      {changes.map((change, i) => (
        // 변경은 자리가 곧 순서다.
        <div
          key={i}
          className={
            change.kind === "sql" && depths[i]! > 0 ? "border-l-2 border-ui-border pl-3" : undefined
          }
          style={
            change.kind === "sql" && depths[i]! > 1
              ? { marginLeft: (depths[i]! - 1) * 14 }
              : undefined
          }
        >
          <Change {...{ change, T, phrases, steps, resume }} />
        </div>
      ))}
    </section>
  );
});
