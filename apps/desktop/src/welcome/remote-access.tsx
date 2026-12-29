// 원격 호스트의 명령 권한(docs/design/24-ssh-commands-plan.md 「서버 목록의 새 칸」): 운영 서버 표시, 에이전트의 명령 허용, 승인 방식. 사람이
// 이 창에서만 바꾼다 — 저장은 `remote.hosts.setAccess`(창의 Host 범위 연결만 받는다).
//
// 화면에 보이는 권한(표지)은 늘 Host 가 답한 목록의 것이다. 저장이 실패하면 창이 이유와 함께 남고 목록을 다시 읽는다 — 고른 값을 저장된 것처럼
// 보이지 않는다.

import { Alert, Field, Radio, RadioGroup, Switch, TextInput } from "@develma/ui";
import type { RemoteAccess, RemoteAgentApproval, RemoteHostInfo } from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { useLinkHost } from "../checkout/checkout-hosts";
import { rpcQueryKey } from "../rpc/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { useWelcomeStrings } from "./strings";

const HINT = "text-ui-sm text-ui-muted-foreground";
const MARK = "flex-none rounded-sm border px-1 text-ui-xs";
const APPROVALS: readonly RemoteAgentApproval[] = ["ask", "saved", "session", "never"];
const CLOSED: RemoteAccess = {
  production: false,
  agent: false,
  agentApproval: "ask",
};

/** `connect_timeout` 으로 쓸 수 있는 글인가(5초 ~ 1시간). Host 도 저장할 때 같은 것을 본다(`pw_link::connect_limit`). */
export function isConnectLimit(text: string): boolean {
  const [, number, unit] = /^(\d+)([smh])$/.exec(text) ?? [];
  if (number === undefined) return false;
  const seconds = Number(number) * { s: 1, m: 60, h: 3600 }[unit as "s" | "m" | "h"];
  return seconds >= 5 && seconds <= 3600;
}

/** 에이전트가 승인 없이 아무 명령이나 보낼 수 있는가. */
export function runsUnasked(access: RemoteAccess | undefined): boolean {
  return !!access && access.agent && !access.production && access.agentApproval === "never";
}

/** 호스트 줄의 표지. 닫혀 있으면 없다. */
export function AccessMark({ access = CLOSED }: { access?: RemoteAccess }) {
  const T = useWelcomeStrings().access;
  if (access.production)
    return (
      <span data-testid="remote-access-mark" className={`${MARK} border-ui-danger text-ui-danger`}>
        {T.markProduction}
      </span>
    );
  if (!access.agent) return null;
  const never = runsUnasked(access);
  return (
    <span
      data-testid="remote-access-mark"
      className={`${MARK} flex items-center gap-1 ${never ? "border-ui-warning text-ui-warning" : "border-ui-border"}`}
    >
      {never && <TriangleAlert size={11} aria-hidden />}
      {T.markAgent(T[access.agentApproval])}
    </span>
  );
}

/** 권한 창. 여는 동안 목록의 권한이 바뀌면(파일을 고침) 그 값에서 다시 시작한다 — 본 적 없는 값을 덮지 않게. */
export function AccessDialog({ host, onClose }: { host: RemoteHostInfo; onClose(): void }) {
  const access = host.access ?? CLOSED;
  return (
    <AccessForm key={JSON.stringify(access)} name={host.name} saved={access} onClose={onClose} />
  );
}

function AccessForm({
  name,
  saved,
  onClose,
}: {
  name: string;
  saved: RemoteAccess;
  onClose(): void;
}) {
  const T = useWelcomeStrings().access;
  // 저장은 창의 Host 범위 연결만 받는다. 프로젝트의 흐름에서도 이 창을 연다.
  const { client, key } = useLinkHost();
  const queries = useQueryClient();
  const [access, setAccess] = useState(saved);
  const [busy, setBusy] = useState(false);
  const limit = access.connectTimeout ?? "";
  const badLimit = limit !== "" && !isConnectLimit(limit);
  const [failure, setFailure] = useState<string>();
  const change = (next: Partial<RemoteAccess>) => setAccess((a) => ({ ...a, ...next }));
  const save = async () => {
    if (!client) return;
    setBusy(true);
    setFailure(undefined);
    const failed = await client.call("remote.hosts.setAccess", { name, access }).then(
      () => undefined,
      (error: unknown) => T.saveFailed(error instanceof Error ? error.message : String(error)),
    );
    // 실패해도 읽는다 — 쓴 뒤에 실패했을 수 있다.
    await queries
      .invalidateQueries({ queryKey: rpcQueryKey(key, "remote.hosts.list") })
      .catch(() => undefined);
    if (failed === undefined) return onClose();
    // 저장하지 못한 값을 켜진(닫힌) 것처럼 남기지 않는다.
    setAccess(saved);
    setFailure(failed);
    setBusy(false);
  };
  const choose = access.agent && !access.production;
  const toggle = (field: "production" | "agent", label: string, hint: string, off = false) => (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{label}</p>
        <p className={HINT}>{hint}</p>
      </div>
      <Switch
        aria-label={label}
        isSelected={access[field] && !off}
        isDisabled={off || busy}
        onChange={(on) => change({ [field]: on })}
      />
    </div>
  );
  return (
    <Dialog
      size="lg"
      testId="remote-access"
      title={T.title(name)}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-col gap-3">
          {/* 굴리는 칸 밖이라 창이 낮아도 저장 버튼 위에 보인다. */}
          {runsUnasked(access) && (
            <Alert color="danger" role="alert" data-testid="remote-access-warning">
              {T.neverWarning}
            </Alert>
          )}
          {failure !== undefined && (
            <Alert color="danger" role="alert" data-testid="remote-access-failure">
              {failure}
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button size="md" onClick={onClose}>
              {T.cancel}
            </Button>
            <Button
              size="md"
              variant="primary"
              disabled={busy || !client || badLimit}
              onClick={() => void save()}
            >
              {T.save}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {toggle("production", T.production, T.productionHint)}
        {toggle("agent", T.agent, T.agentHint, access.production)}
        {choose && (
          <div className="flex flex-col gap-2">
            <p className="font-medium">{T.approval}</p>
            <RadioGroup
              aria-label={T.approval}
              value={access.agentApproval}
              isDisabled={busy}
              onChange={(value) => change({ agentApproval: value as RemoteAgentApproval })}
            >
              {APPROVALS.map((approval) => (
                <Radio key={approval} value={approval}>
                  <span className="flex flex-col pb-1.5">
                    <span>{T[approval]}</span>
                    <span className={HINT}>{T[`${approval}Hint`]}</span>
                  </span>
                </Radio>
              ))}
            </RadioGroup>
          </div>
        )}
        <Field
          label={T.connect}
          description={T.connectHint}
          isInvalid={badLimit}
          errorMessage={badLimit ? T.connectInvalid : undefined}
        >
          <TextInput
            size="sm"
            className="w-32"
            placeholder="60s"
            spellCheck={false}
            disabled={busy}
            value={limit}
            onChange={(e) => change({ connectTimeout: e.target.value.trim() || null })}
          />
        </Field>
      </div>
    </Dialog>
  );
}
