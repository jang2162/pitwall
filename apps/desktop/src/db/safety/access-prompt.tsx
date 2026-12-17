// DB 접근 묻기(14-m3-plan.md M3-13 — 메인 판정으로 이 행이 주인, §2 「공유 부품의 주인」): 연결을 여는 RPC(탐색기의 `db.schema.*`,
// 콘솔의 `db.session.open`, Redis 의 `db.kv.*`)가 `3101`(비밀 필요) · `3102`(확인 필요)로 답하면 사람에게 묻고 Host 에 넣은 뒤
// 부른 쪽이 다시 부르게 한다(결정 M3-D12 · M3-02 행).
//
// - `3101`: 까닭(없음 · 대상 바뀜 · 키체인 못 씀)과 Host 가 준 대상(이전 → 지금)을 보이고 비밀번호를 받아 `db.secret.set` 에
//   넣는다 — 대상은 Host 가 준 `target` 그대로 돌려준다(그사이 설정이 바뀌었으면 Host 가 conflict). 비밀번호 칸은 `type=password` ·
//   자동 완성 끔이고, 값은 그 RPC 에만 간다 — 로그 · 알림 · 화면 어디에도 남기지 않고 다이얼로그가 닫히면 사라진다.
// - `3102`: Host 가 준 요청(`DbApprovalRequest` — 환경 변수 이름 · 루트 밖 파일의 실제 경로 · SSH 목적지 · 인증서 파일과 대상, 전에
//   확인한 것)을 그대로 보이고, [확인] 이면 그 요청을 그대로(`previous` 만 빼고) `db.connection.approve` 에 돌려준다. 화면이 대상을
//   고쳐 쓰지 않는다.
// - 처음 포커스는 [취소] 다(M2-20 · M3-19 의 확인과 같다 — Enter 한 번으로 비밀이 나가거나 확인되지 않게). 바깥 · Esc 는 취소, 한글
//   조합 중의 Esc 는 조합만 취소한다. 떠 있는 동안 창의 키맵은 쉰다.
// - 그 밖의 오류는 묻지 않는다(`resolve` 가 거짓). 미신뢰 프로젝트는 Host 가 3101 · 3102 전에 신뢰 거절(`untrusted`)을 주므로 이
//   다이얼로그가 뜨지 않는다.
// - 한 번에 하나만 묻는다 — 떠 있는 동안 온 다른 요청은 묻지 않고 거짓이다.
// - 답은 그 질문에만 닿는다(질문마다 번호): 제출하는 동안에도 [취소] · Esc 는 듣고(걸린 Host 호출에서 빠져나오게) 그 질문은
//   거짓으로 끝난다 — 늦게 끝난 제출은 아무것도 닫지 않는다(뒤의 질문은 그대로 떠 있다). 이미 보낸 값은 Host 가 받으면 저장되므로
//   제출 중에는 그 뜻(취소는 기다림만 멈춘다)을 다이얼로그에 적는다. 훅의 주인이 언마운트되면 떠 있는 질문은
//   거짓으로 끝난다(M3-19 `useRiskConfirm` 과 같다).
// - 오류의 `data.connectionId` 가 부른 쪽의 연결과 다르면 묻지 않는다 — 다른 연결에 비밀번호 · 확인이 가지 않게.

import * as Dialog from "@radix-ui/react-dialog";
import {
  type DbApproval,
  type DbApprovalRequest,
  type DbSecretKey,
  type DbSecretTarget,
  RpcCallError,
  type RpcClient,
  type SecretMissing,
} from "@pitwall/rpc-client";
import { KeyRound, ShieldQuestion } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { SHEET } from "../../git/dialogs/git-dialogs";
import { useKeymapPopup } from "../../keymap/keymap-provider";
import { Button } from "../../ui/button";
import { keepOpenWhileComposing } from "../../ui/ime";
import { type DbAccessStrings, useDbAccessStrings } from "./access-strings";
import { DB_ERROR_CODE } from "./messages";

/** `3101` 의 `data`(crates/pw-db/src/trust.rs `code::SECRET_REQUIRED`). */
export interface DbSecretRequired {
  connectionId: string | null;
  key: DbSecretKey;
  reason: SecretMissing;
  target: DbSecretTarget;
  previous: DbSecretTarget | null;
}

export type DbAccessNeed =
  | { kind: "secret"; data: DbSecretRequired }
  | { kind: "approval"; request: DbApprovalRequest };

/**
 * 오류가 `3101` · `3102` 면 물을 것. 아니면 `undefined`. `connectionId` 를 주면 오류의 `data.connectionId` 가 그것과 같을 때만
 * 묻는다(Host 는 늘 싣는다 — 없거나 다르면 묻지 않는다).
 */
export function dbAccessOf(error: unknown, connectionId?: string): DbAccessNeed | undefined {
  if (!(error instanceof RpcCallError)) return undefined;
  const data = error.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const d = data as Record<string, unknown>;
  if (connectionId !== undefined && d.connectionId !== connectionId) return undefined;
  if (error.code === DB_ERROR_CODE.SECRET_REQUIRED && d.target && typeof d.reason === "string")
    return { kind: "secret", data: d as unknown as DbSecretRequired };
  if (
    error.code === DB_ERROR_CODE.APPROVAL_REQUIRED &&
    d.request &&
    typeof (d.request as { kind?: unknown }).kind === "string"
  )
    return { kind: "approval", request: d.request as DbApprovalRequest };
  return undefined;
}

/** 요청을 확인으로(`previous` 만 뺀다 — 나머지는 Host 가 준 그대로). */
export function approvalOf(request: DbApprovalRequest): DbApproval {
  switch (request.kind) {
    case "env":
      return { kind: "env", variable: request.variable, target: request.target };
    case "file":
      return { kind: "file", realPath: request.realPath };
    case "tunnel":
      return { kind: "tunnel", hostRef: request.hostRef, target: request.target };
    case "certFiles":
      return { kind: "certFiles", files: request.files, target: request.target };
  }
}

/** 물을 연결. */
export interface DbAccessTarget {
  /** Host 호출(`RpcClient`). */
  calls: Pick<RpcClient, "call">;
  projectId: string;
  worktree?: string | null;
  connectionId: string;
  /** 다이얼로그 제목의 연결 이름. */
  connectionName: string;
}

interface Asked {
  /** 질문 번호 — 답이 이 질문에만 닿게 하고, 다이얼로그를 질문마다 새로 그린다. */
  id: number;
  need: DbAccessNeed;
  target: DbAccessTarget;
  answer(done: boolean): void;
}

export interface DbAccessPrompt {
  /**
   * `error` 가 `3101` · `3102` 면 사람에게 묻고 Host 에 넣는다. 넣었으면 참 — 부른 쪽이 그 RPC 를 다시 부른다. 취소 · 다른 오류 ·
   * 이미 떠 있으면 거짓(묻지 않는다).
   */
  resolve(error: unknown, target: DbAccessTarget): Promise<boolean>;
  /** 다이얼로그. 부른 컴포넌트가 그린다. */
  element: ReactNode;
}

export function useDbAccessPrompt(): DbAccessPrompt {
  const [asked, setAsked] = useState<Asked>();
  /** 떠 있는 질문(번호와 끝내기). 없으면 새로 물을 수 있다. */
  const pending = useRef<{ id: number; settle(value: boolean): void }>(undefined);
  const nextId = useRef(0);
  const resolve = useCallback((error: unknown, target: DbAccessTarget) => {
    const need = dbAccessOf(error, target.connectionId);
    if (!need || pending.current) return Promise.resolve(false);
    const id = ++nextId.current;
    return new Promise<boolean>((done) => {
      let settled = false;
      const settle = (value: boolean) => {
        if (settled) return;
        settled = true;
        done(value);
      };
      pending.current = { id, settle };
      setAsked({
        id,
        need,
        target,
        answer: (value) => {
          // 이미 끝난 질문(취소 뒤 늦게 끝난 제출 등)의 답은 지금 떠 있는 질문을 건드리지 않는다.
          if (pending.current?.id !== id) return settle(value);
          pending.current = undefined;
          setAsked(undefined);
          settle(value);
        },
      });
    });
  }, []);
  useEffect(
    () => () => {
      const p = pending.current;
      pending.current = undefined;
      p?.settle(false);
    },
    [],
  );
  const element = asked ? <AccessDialog key={asked.id} asked={asked} /> : undefined;
  return { resolve, element };
}

function targetRows(target: DbSecretTarget, T: DbAccessStrings): [string, string][] {
  const v = (x: string | number | null) => (x === null ? T.none : String(x));
  const rows: [string, string][] = [
    [T.field.driver, target.driver],
    [T.field.host, v(target.host)],
    [T.field.port, v(target.port)],
    [T.field.user, v(target.user)],
    [T.field.tunnel, v(target.tunnel)],
    [T.field.sslmode, target.sslmode],
  ];
  if (target.sslrootcert) rows.push([T.field.sslrootcert, target.sslrootcert]);
  if (target.sslcert) rows.push([T.field.sslcert, target.sslcert]);
  if (target.sslkey) rows.push([T.field.sslkey, target.sslkey]);
  return rows;
}

function Rows({ rows, testId }: { rows: [string, string][]; testId: string }) {
  return (
    <dl data-testid={testId} className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-ui-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ui-muted-foreground">{label}</dt>
          <dd className="font-mono break-all select-text">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 요청이 보이는 것(확인할 값과 대상). */
function requestRows(request: DbApprovalRequest, T: DbAccessStrings): [string, string][] {
  switch (request.kind) {
    case "env":
      return [[T.field.variable, request.variable], ...targetRows(request.target, T)];
    case "file":
      return [[T.field.path, request.realPath]];
    case "tunnel":
      return [[T.field.destination, request.hostRef], ...targetRows(request.target, T)];
    case "certFiles": {
      const files: [string, string][] = [];
      if (request.files.sslrootcert) files.push([T.field.sslrootcert, request.files.sslrootcert]);
      if (request.files.sslcert) files.push([T.field.sslcert, request.files.sslcert]);
      if (request.files.sslkey) files.push([T.field.sslkey, request.files.sslkey]);
      return [...files, ...targetRows(request.target, T)];
    }
  }
}

function previousRows(
  request: DbApprovalRequest,
  T: DbAccessStrings,
): [string, string][] | undefined {
  switch (request.kind) {
    case "env":
      return request.previous
        ? [[T.field.variable, request.previous.variable], ...targetRows(request.previous.target, T)]
        : undefined;
    case "tunnel":
      return request.previous
        ? [
            [T.field.destination, request.previous.hostRef],
            ...targetRows(request.previous.target, T),
          ]
        : undefined;
    case "certFiles":
      return request.previous ? targetRows(request.previous.target, T) : undefined;
    case "file":
      return undefined;
  }
}

function AccessDialog({ asked }: { asked: Asked }) {
  const T = useDbAccessStrings();
  useKeymapPopup(true);
  const { need, target } = asked;
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();

  const submit = async () => {
    setBusy(true);
    setFailed(undefined);
    try {
      const base = {
        projectId: target.projectId,
        worktree: target.worktree ?? null,
        connectionId: target.connectionId,
      };
      if (need.kind === "secret")
        await target.calls.call("db.secret.set", {
          ...base,
          key: need.data.key,
          target: need.data.target,
          value: secret,
        });
      else
        await target.calls.call("db.connection.approve", {
          ...base,
          approval: approvalOf(need.request),
        });
      asked.answer(true);
    } catch (e) {
      // 오류 글에 비밀번호가 들어가지 않는다(Host 는 값을 돌려주지 않는다).
      setFailed(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const title =
    need.kind === "secret"
      ? T.secret.title(target.connectionName)
      : T.approve.title[need.request.kind];
  const Icon = need.kind === "secret" ? KeyRound : ShieldQuestion;
  const previous =
    need.kind === "secret"
      ? need.data.previous && targetRows(need.data.previous, T)
      : previousRows(need.request, T);
  const now =
    need.kind === "secret" ? targetRows(need.data.target, T) : requestRows(need.request, T);

  return (
    <Dialog.Root open onOpenChange={(o) => !o && asked.answer(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/20" />
        <Dialog.Content
          data-testid="db-access-prompt"
          data-kind={need.kind === "secret" ? "secret" : need.request.kind}
          className={SHEET}
          onEscapeKeyDown={keepOpenWhileComposing}
          onOpenAutoFocus={(e) => {
            // 처음 포커스는 [취소] — Radix 가 첫 포커스 가능한 것(비밀번호 칸)을 고르지 않게 직접 둔다.
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)
              ?.querySelector<HTMLButtonElement>("[data-action=cancel]")
              ?.focus();
          }}
        >
          <Dialog.Title className="flex items-center gap-2 text-ui-lg font-semibold">
            <Icon size={16} aria-hidden className="flex-none text-ui-accent-text" />
            {title}
          </Dialog.Title>
          <Dialog.Description asChild>
            <p className="text-ui-sm text-ui-muted-foreground">
              {need.kind === "secret" ? T.secret.reason[need.data.reason] : T.approve.hint}
            </p>
          </Dialog.Description>
          {previous && (
            <div className="flex flex-col gap-1">
              <span className="text-ui-sm font-semibold">{T.previous}</span>
              <Rows rows={previous} testId="db-access-previous" />
              <span className="text-ui-sm font-semibold">{T.now}</span>
            </div>
          )}
          <Rows rows={now} testId="db-access-now" />
          {need.kind === "secret" && (
            <label className="flex flex-col gap-1 text-ui-sm">
              {T.secret.label}
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                data-testid="db-access-secret"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && !busy) void submit();
                }}
                className="rounded-sm border border-ui-border bg-transparent px-2 py-1 outline-none focus:border-ui-accent"
              />
            </label>
          )}
          {busy && (
            <p data-testid="db-access-sending" className="text-ui-sm text-ui-muted-foreground">
              {T.sending}
            </p>
          )}
          {failed !== undefined && (
            <p
              role="alert"
              data-testid="db-access-failed"
              className="text-ui-sm text-ui-accent-text"
            >
              {T.failed(failed)}
            </p>
          )}
          {/* 처음 포커스(Enter)는 [취소] — primary 로 오른쪽 끝(ui/button.tsx). 칸 안의 Enter 는 그대로 [실행] · [저장] 이다. */}
          <div className="flex justify-end gap-2">
            <Button size="md" data-action="run" disabled={busy} onClick={() => void submit()}>
              {need.kind === "secret" ? T.secret.save : T.approve.run}
            </Button>
            <Button
              variant="primary"
              size="md"
              data-action="cancel"
              onClick={() => asked.answer(false)}
            >
              {T.cancel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
