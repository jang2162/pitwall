// 에이전트용 DB 사용자(docs/design/25-flow-plan.md 「에이전트용 읽기 전용 사용자」). 연결 창의 「옵션」 아래에 둔다. 처음에는 꺼져 있다.
//
// - 연결과 따로 저장한다(`.pitwall/db-agent/<연결>.toml`). 비밀번호는 키체인에만 넣고 파일 · 알림 · 로그에 싣지 않는다.
// - 끄면 에이전트와 흐름의 읽기가 권한이 더 넓을 수 있는 원래 사용자로 돌아간다. 그렇다고 말하고 확인받는다.

import { Alert, Field, Switch, TextInput } from "@develma/ui";
import type {
  DbAgentUserState,
  DbAgentUserTest,
  DbConnectionConfig,
  RpcClient,
} from "@pitwall/rpc-client";
import { useCallback, useEffect, useState } from "react";

import { secretTarget } from "../db/connection/form";
import { writeClipboardText } from "../db/grid/clipboard";
import { agentLine } from "../mcp/agent-text";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { MONO_TEXT, PasswordInput } from "../ui/inputs";
import { errorText } from "./flow-draft";
import { useFlowStrings } from "./strings";

/** 사용자라는 것이 있는 DB. */
export const hasUsers = (driver: string): boolean => driver !== "sqlite" && driver !== "redis";

const quoted = (name: string, mark: string) => mark + name.replaceAll(mark, mark + mark) + mark;

/** 읽기만 되는 사용자를 만드는 예. 비밀번호는 적지 않는다. */
export function exampleSql(driver: string, user: string, database: string): string {
  if (driver === "postgres") {
    const role = quoted(user, '"');
    return [
      `create role ${role} login;`,
      `\\password ${role}`,
      `grant connect on database ${quoted(database, '"')} to ${role};`,
      `grant usage on schema public to ${role};`,
      `grant select on all tables in schema public to ${role};`,
    ].join("\n");
  }
  const account = `'${user.replaceAll("'", "''")}'@'%'`;
  return [
    `create user ${account} identified by '…';`,
    `grant select on ${quoted(database, "`")}.* to ${account};`,
  ].join("\n");
}

const userOf = (state: DbAgentUserState | undefined): string =>
  state === undefined || state.kind === "invalid"
    ? ""
    : state.kind === "gone"
      ? state.user
      : state.config.user;

export function AgentUserFields({
  calls,
  projectId,
  worktree,
  connectionId,
  config,
}: {
  calls: Pick<RpcClient, "call">;
  projectId: string;
  worktree?: string | null;
  /** 저장된 연결. 새 연결이면 없다. */
  connectionId: string | undefined;
  config: DbConnectionConfig | undefined;
}) {
  const F = useFlowStrings();
  const A = F.agentUser;
  const [state, setState] = useState<DbAgentUserState>();
  const [on, setOn] = useState(false);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [tested, setTested] = useState<DbAgentUserTest>();
  const [busy, setBusy] = useState<"save" | "test">();
  const [leaving, setLeaving] = useState(false);
  const stored = state !== undefined && state.kind !== "gone";

  const read = useCallback(async () => {
    if (connectionId === undefined) return;
    const { agentUsers = [] } = await calls.call("db.connection.list", {
      projectId,
      worktree: worktree ?? null,
    });
    const next = agentUsers.find((u) => u.connectionId === connectionId)?.state;
    setState(next);
    setOn(next !== undefined && next.kind !== "gone");
    setUser(userOf(next));
  }, [calls, projectId, worktree, connectionId]);
  useEffect(() => {
    read().catch((e: unknown) => setError(errorText(e)));
  }, [read]);

  if (!config || connectionId === undefined)
    return <p className="text-ui-sm text-ui-muted-foreground">{A.afterSave}</p>;
  if (!hasUsers(config.driver)) return null;
  const target = { projectId, worktree: worktree ?? null, connectionId };

  const save = async () => {
    setBusy("save");
    setError(undefined);
    setTested(undefined);
    try {
      const named = { user: user.trim(), password: { kind: "keychain" as const } };
      await calls.call("db.agentUser.save", { ...target, config: named });
      if (password !== "")
        await calls.call("db.secret.set", {
          ...target,
          key: "agentPassword",
          target: secretTarget({ ...config, user: named.user }),
          value: password,
        });
      setPassword("");
      await read();
    } catch (e) {
      // 저장하지 못했으면 켜진 것처럼 두지 않는다. 다시 읽어 저장된 그대로 보인다.
      setError(`${A.saveFailed}: ${errorText(e)}`);
      await read().catch(() => undefined);
    } finally {
      setBusy(undefined);
    }
  };
  const test = async () => {
    setBusy("test");
    setError(undefined);
    setTested(undefined);
    try {
      setTested(await calls.call("db.agentUser.test", target));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const leave = async () => {
    setLeaving(false);
    try {
      await calls.call("db.agentUser.delete", target);
      setPassword("");
      setTested(undefined);
      setError(undefined);
    } catch (e) {
      setError(`${A.saveFailed}: ${errorText(e)}`);
    }
    await read().catch(() => undefined);
  };
  const changed = user.trim() !== userOf(state) || password !== "" || !stored;
  const example = exampleSql(
    config.driver,
    user.trim() || "app_readonly",
    config.database || "app",
  );
  return (
    <section
      data-testid="db-agent-user"
      aria-label={A.title}
      className="flex flex-col gap-2 border-t border-ui-border pt-3"
    >
      <h3 className="font-semibold">{A.title}</h3>
      {state?.kind === "gone" && <Alert color="warn">{A.gone}</Alert>}
      {state?.kind === "invalid" && (
        <p role="alert" className="break-words text-ui-danger">
          {agentLine(state.message, 500)}
        </p>
      )}
      <Switch
        isSelected={on}
        onChange={(next: boolean) => (next || !stored ? setOn(next) : setLeaving(true))}
      >
        {A.on}
      </Switch>
      <p className="text-ui-sm break-keep text-ui-muted-foreground">{A.hint}</p>
      {on && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label={A.user}>
              <TextInput
                size="sm"
                value={user}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setUser(e.target.value)}
              />
            </Field>
            <Field
              label={A.password}
              description={!stored ? undefined : state.kind === "ready" ? A.kept : A.noPassword}
            >
              <PasswordInput
                size="sm"
                value={password}
                autoComplete="new-password"
                onChange={(e: { target: { value: string } }) => setPassword(e.target.value)}
              />
            </Field>
          </div>
          <details>
            <summary className="text-ui-sm">{A.example}</summary>
            <pre
              style={MONO_TEXT}
              className="mt-1 overflow-auto rounded-sm border border-ui-border bg-ui-background p-2 text-ui-sm select-text"
            >
              {example}
            </pre>
            <Button className="mt-1" onClick={() => void writeClipboardText(example)}>
              {A.copy}
            </Button>
          </details>
          <div className="flex items-center gap-2">
            <Button
              data-testid="db-agent-save"
              disabled={busy !== undefined || user.trim() === "" || !changed}
              onClick={() => void save()}
            >
              {A.save}
            </Button>
            <Button
              data-testid="db-agent-test"
              disabled={busy !== undefined || !stored || changed}
              onClick={() => void test()}
            >
              {busy === "test" ? A.testing : A.test}
            </Button>
          </div>
          {tested && (
            <div role="status">
              {tested.writes === null ? (
                <Alert color="warn">{A.unknown}</Alert>
              ) : tested.writes.length > 0 ? (
                <Alert color="warn">
                  {A.canWrite(tested.writes.map((w) => agentLine(w)).join(", "))}
                </Alert>
              ) : (
                <p>{A.ok}</p>
              )}
            </div>
          )}
        </>
      )}
      {error !== undefined && (
        <p role="alert" data-testid="db-agent-error" className="break-words text-ui-danger">
          {error}
        </p>
      )}
      {leaving && (
        <ConfirmDialog
          danger
          testId="db-agent-off"
          title={A.offTitle}
          description={A.offBody(config.user ?? "")}
          confirmLabel={A.off}
          cancelLabel={F.cancel}
          onAnswer={(ok) => (ok ? void leave() : setLeaving(false))}
        />
      )}
    </section>
  );
}
