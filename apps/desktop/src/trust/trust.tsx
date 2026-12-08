// 프로젝트 신뢰(M1-05, F1-7 최소판): 처음 여는 프로젝트의 확인 다이얼로그(10-ui 「다이얼로그 · 팝업 목록」 「기타」 행), 상태바
// 「런타임 환경 미적용(신뢰 필요)」, 신뢰 · 해제 액션. 신뢰는 Host 의 레지스트리에 있다(crates/pw-core/src/registry/trust.rs) —
// 워크트리 프로젝트는 메인 저장소 프로젝트의 신뢰를 따르고, 미신뢰면 런타임 제공자(mise 등)를 돌리지 않는다.
//
// 다이얼로그는 한 번만 뜬다: 창은 띄우기 전에 `project.claimTrustPrompt` 를 부르고, Host 가 「묻지 않음」 을 「미신뢰」 로 바꾼
// 호출에만 `true` 를 준다 — 같은 프로젝트의 다른 창이 먼저 물었거나 이 창이 다시 불러도(재연결) 두 번 뜨지 않는다. 답하지
// 않고 닫으면 미신뢰로 남고 상태바 항목에서 다시 연다. 레지스트리에 쓸 수 없으면(`project.storage` 가 readOnly · memory)
// 묻지 않고, 상태바 항목은 누를 수 없는 「신뢰를 저장할 수 없음」 이 되며 두 액션은 꺼진다.

import type { Action } from "@pitwall/keymap";
import { ERROR_CODE, type Project, RpcCallError, type StorageStatus } from "@pitwall/rpc-client";
import * as Dialog from "@radix-ui/react-dialog";
import { ShieldAlert } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createStore, useStore } from "zustand";

import { useKeymap, useKeymapPopup, useRegisterActions } from "../keymap/keymap-provider";
import { type ProjectStrings, useProjectStrings } from "../layout/strings";
import { type NotificationInput, useNotify } from "../notifications/notifications";
import { LOCAL_MACHINE, MachineMark, TargetMachineLine } from "../checkout/machine-mark";
import { useHost, useRpcQuery } from "../rpc/host";
import { useActiveMachine } from "../open-with/active-worktree";
import { STATUS_SLOTS, useStatusBarItem } from "../status-bar/status-bar";

const BUTTON =
  "rounded-sm border border-ui-border bg-ui-panel px-2 py-0.5 hover:bg-ui-hover disabled:opacity-50";

/** 액션 id. 상태바 항목은 신뢰 액션을 부른다(status-bar.tsx 머리 주석). */
export const TRUST_ACTION = "project.trust";
export const UNTRUST_ACTION = "project.untrust";

/**
 * 신뢰 저장(`project.setTrust` 와 그 뒤 다시 읽기)을 기다리는 상한. 넘으면 기다리기를 멈추고 다이얼로그 · 액션을 풀며 까닭을 알린다 —
 * 답하지 않는 연결(다른 머신의 체크아웃 연결이 서지 않은 채 남은 때)에 두 버튼이 영영 잠기지 않게(V1 실기 2회차 F-1).
 */
export const TRUST_SAVE_WAIT_MS = 15_000;

/** 신뢰 저장이 상한 안에 답을 받지 못했다. 저장됐을 수도 있다 — 기다리기를 멈춘 뒤 신뢰를 다시 읽는다. */
class TrustNoAnswer extends Error {
  constructor() {
    super("the host did not answer the trust save in time");
  }
}

/** 오류 알림의 본문. 저장소 오류(`STORAGE_UNAVAILABLE`)는 `data` 에 이유가 있다. */
function errorBody(e: unknown, strings: ProjectStrings["trust"]): string {
  if (e instanceof TrustNoAnswer) return strings.noAnswer(TRUST_SAVE_WAIT_MS / 1000);
  if (e instanceof RpcCallError && typeof e.data === "string") return e.data;
  return e instanceof Error ? e.message : String(e);
}

export function trustActions(deps: {
  strings: ProjectStrings["trust"];
  /** 지금 신뢰하는가. 모르면(읽기 전 · 실패) `undefined` — 두 액션 다 꺼진다. */
  trusted(): boolean | undefined;
  /** 레지스트리에 쓸 수 있는가. 거짓이면 두 액션 다 꺼진다. */
  writable(): boolean;
  /** 확인 다이얼로그를 연다. 신뢰는 다이얼로그의 버튼으로만 한다. */
  openDialog(): void;
  setTrust(trusted: boolean): Promise<void>;
  notify(input: NotificationInput): void;
}): Action[] {
  const T = deps.strings;
  return [
    {
      id: TRUST_ACTION,
      label: T.trustAction,
      keywords: ["Trust Project", "Workspace Trust", "신뢰"],
      enabled: () => deps.writable() && deps.trusted() === false,
      run: () => deps.openDialog(),
    },
    {
      id: UNTRUST_ACTION,
      label: T.untrustAction,
      keywords: ["Untrust Project", "Restricted Mode", "신뢰"],
      enabled: () => deps.writable() && deps.trusted() === true,
      run: () =>
        deps
          .setTrust(false)
          .catch((e: unknown) =>
            deps.notify({ level: "error", title: T.saveFailed, body: errorBody(e, T) }),
          ),
    },
  ];
}

/** 상태바 항목이 그리는 신뢰(그 머신 프로젝트의 것). */
interface TrustView {
  trusted: boolean | undefined;
  /** 레지스트리에 쓸 수 있는가(모르면 참 — 상태를 읽기 전에 항목을 바꿔 그리지 않게). */
  writable: boolean;
  /** 그 프로젝트의 머신. 다른 머신이면 항목에 그 머신 이름을 글로 단다(색만으로 가르지 않는다). */
  machine: string;
}

/** `project.storage` 의 상태로 쓸 수 있는가. 모르면 참. */
export function storageWritable(kind: StorageStatus["kind"] | undefined): boolean {
  return kind !== "readOnly" && kind !== "memory";
}

/**
 * 상태바 항목: 신뢰하지 않은 프로젝트에서만 「런타임 환경 미적용(신뢰 필요)」. 누르면 신뢰 액션(다이얼로그). 레지스트리에 쓸 수
 * 없으면 누를 수 없는 「신뢰를 저장할 수 없음」. 다른 머신 체크아웃의 것이면 그 머신 표지가 붙는다.
 */
function TrustStatusView({ value }: { value: TrustView }) {
  const T = useProjectStrings().trust;
  const { registry } = useKeymap();
  if (value.trusted !== false) return null;
  const machine = value.machine === LOCAL_MACHINE ? undefined : value.machine;
  if (!value.writable)
    return (
      <span
        data-testid="status-trust"
        data-trust-machine={value.machine}
        title={T.unsavableHint}
        className="flex items-center gap-1 px-1"
      >
        <ShieldAlert size={11} aria-hidden />
        {T.unsavable}
        <MachineMark machine={machine} />
      </span>
    );
  return (
    <button
      type="button"
      data-testid="status-trust"
      data-trust-machine={value.machine}
      title={T.statusHint}
      onClick={() => registry.run(TRUST_ACTION)}
      className="flex items-center gap-1 rounded-sm px-1 hover:bg-ui-hover"
    >
      <ShieldAlert size={11} aria-hidden />
      {T.status}
      <MachineMark machine={machine} />
    </button>
  );
}

/**
 * 신뢰 상태바 항목과 두 액션을 이 컴포넌트가 마운트된 동안 둔다. 창에 하나만 마운트한다 — 활성 체크아웃 머신의 것(이 머신이면
 * `TrustProvider`, 다른 머신이면 `CheckoutTrust`). 항목은 상태바(이 컴포넌트 바깥)에서 그려지므로 값을 store 로 넘긴다.
 */
function TrustRegistration({ view, actions }: { view: TrustView; actions: Action[] }) {
  const [store] = useState(() => createStore<TrustView>()(() => view));
  useEffect(() => store.setState(view, true), [store, view]);
  const [component] = useState(
    () =>
      function TrustStatusItem() {
        return <TrustStatusView value={useStore(store)} />;
      },
  );
  useRegisterActions(actions);
  useStatusBarItem({ id: "trust", ...STATUS_SLOTS.trust, component });
  return null;
}

/** 프로젝트 하나(그 머신 연결 — `useHost`)의 신뢰: 읽기 · 묻기 차례 · 저장 · 다이얼로그 · 액션. */
function useProjectTrust(projectId: string) {
  const { client } = useHost();
  const strings = useProjectStrings().trust;
  const notify = useNotify();
  const trust = useRpcQuery("project.trust", { id: projectId });
  const project = useRpcQuery("project.get", { id: projectId });
  const storage = useRpcQuery("project.storage", null);
  const writable = storageWritable(storage.data?.kind);
  const trusted = trust.data ? trust.data.state === "trusted" : undefined;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 연결마다 부른다. 결과는 effect 가 정리된 뒤에도 받는다 — 버리면 그 호출이 받은 단 한 번의 `true` 를 잃는다.
  useEffect(() => {
    if (!client) return;
    client.call("project.claimTrustPrompt", { id: projectId }).then(
      (first) => first && setOpen(true),
      // 저장할 수 없는 레지스트리면 묻지 않는다. 상태바 항목은 그대로 남는다.
      (e: unknown) => console.warn("[trust] cannot claim the trust prompt", e),
    );
  }, [client, projectId]);

  // 액션은 메모해 두고 지금 값은 ref 로 읽는다 — 신뢰 · 연결이 바뀔 때마다 다시 등록하지 않게.
  const latest = useRef<{
    trusted: boolean | undefined;
    writable: boolean;
    save(value: boolean): Promise<void>;
  }>(undefined as never);
  latest.current = {
    trusted,
    writable,
    save: async (value: boolean) => {
      if (!client) throw new Error("not connected to the host");
      // 저장 · 다시 읽기를 합쳐 상한(`TRUST_SAVE_WAIT_MS`)까지만 기다린다. 넘으면 요청을 거두고(`request.cancel`) 신뢰를 다시 읽는다 —
      // Host 가 이미 저장했으면 상태바가 그 값을 보인다.
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(new TrustNoAnswer());
        }, TRUST_SAVE_WAIT_MS);
      });
      const saving = (async () => {
        await client
          .call("project.setTrust", { id: projectId, trusted: value }, { signal: abort.signal })
          .catch((e: unknown) => {
            // 저장소 상태가 바뀌었다(M0-12 와 같이 `project.storage` 를 다시 읽는다) — 항목 · 액션이 따라 바뀐다.
            if (e instanceof RpcCallError && e.code === ERROR_CODE.STORAGE_UNAVAILABLE)
              void storage.refetch();
            throw e;
          });
        // 다른 창은 `project.changed`(kind: trust)로 다시 읽는다. 이 창은 기다리지 않고 바로 읽는다.
        await trust.refetch();
      })();
      // 상한에 져서 버려진 쪽의 늦은 거절이 처리되지 않은 거절로 남지 않게 한다.
      saving.catch(() => {});
      try {
        await Promise.race([saving, deadline]);
      } catch (e) {
        if (e instanceof TrustNoAnswer) void trust.refetch();
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
  };
  const actions = useMemo(
    () =>
      trustActions({
        strings,
        notify,
        trusted: () => latest.current.trusted,
        writable: () => latest.current.writable,
        openDialog: () => setOpen(true),
        setTrust: (value) => latest.current.save(value),
      }),
    [strings, notify],
  );

  const answer = (value: boolean) => {
    setBusy(true);
    latest.current
      .save(value)
      .catch((e: unknown) =>
        notify({ level: "error", title: strings.saveFailed, body: errorBody(e, strings) }),
      )
      .finally(() => {
        setBusy(false);
        setOpen(false);
      });
  };
  // 프로젝트를 읽은 뒤(한 번 실패했어도 — 다시 읽기를 기다리지 않는다) 묻는다. 읽기 전에 띄우면 예전처럼 id 가 보였다(실기 V1
  // 1회차 O-1). 그 뒤에 읽히면 제목이 이름으로 바뀐다. 한 번 정해지면 그 프로젝트 동안 그대로 둔다 — 다시 읽기(무효화 · 재연결)를
  // 시작하면 TanStack Query 가 실패 수를 0 으로 되돌려, 읽지 못한 프로젝트의 질문이 다시 읽는 동안 사라진다(V1 e2e1-b 리뷰).
  const [settledFor, setSettledFor] = useState<string>();
  if (settledFor !== projectId && (project.data !== undefined || project.failureCount > 0))
    setSettledFor(projectId);
  const settled = settledFor === projectId;
  const dialog =
    open && settled ? (
      <TrustDialog name={trustName(project.data)} busy={busy} onAnswer={answer} />
    ) : null;
  return { trusted, writable, actions, dialog };
}

/**
 * 신뢰 질문에 보일 프로젝트 이름: 레지스트리의 이름, 비었으면 메인 루트의 폴더 이름. 프로젝트를 읽지 못했으면 `undefined` — 제목에서
 * 이름을 뺀다. id 는 보이지 않는다(사람이 모르는 16진수다 — 실기 V1 1회차 O-1).
 */
export function trustName(
  project: Pick<Project, "name" | "roots"> | undefined,
): string | undefined {
  const name = project?.name.trim();
  if (name) return name;
  const root = project?.roots[0]?.replace(/[\\/]+$/, "");
  const folder = root?.split(/[\\/]/).at(-1);
  return folder || undefined;
}

function TrustDialog({
  name,
  busy,
  onAnswer,
}: {
  name: string | undefined;
  busy: boolean;
  onAnswer(trusted: boolean): void;
}) {
  const T = useProjectStrings().trust;
  useKeymapPopup(true);
  return (
    // 바깥을 누르거나 Esc 로 닫으면 「신뢰하지 않음」 이다 — 이미 미신뢰로 기록돼 있다.
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onAnswer(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/20" />
        <Dialog.Content
          data-testid="trust-dialog"
          className="sheet-top fixed left-1/2 flex w-[520px] max-w-[94vw] -translate-x-1/2 flex-col gap-3 rounded-b-md border border-t-0 border-ui-border bg-ui-panel px-4 py-3 text-ui-foreground shadow-lg"
        >
          <Dialog.Title className="text-sm font-semibold">
            {name === undefined ? T.titleUnnamed : T.title(name)}
          </Dialog.Title>
          {/* 다른 머신의 체크아웃이면 그 머신 이름(18-m7-plan M7-12 ① · M7-11b). 이 머신이면 그리지 않는다. */}
          <TargetMachineLine />
          <Dialog.Description className="whitespace-pre-line text-ui-muted-foreground">
            {T.body}
          </Dialog.Description>
          <div className="flex justify-end gap-2">
            {/* 처음 포커스는 「신뢰하지 않음」 이다 — 신뢰는 훅 · mise · git 설정을 켜는 보안 결정이라, 다이얼로그가 뜬 순간 사람이 치던
                Enter · Space 한 번으로 신뢰가 되면 안 된다(위험 작업 확인이 취소에 처음 포커스를 두는 것과 같다). */}
            <button
              type="button"
              autoFocus
              className={BUTTON}
              disabled={busy}
              onClick={() => onAnswer(false)}
            >
              {T.distrust}
            </button>
            <button
              type="button"
              className={`${BUTTON} border-ui-accent`}
              disabled={busy}
              onClick={() => onAnswer(true)}
            >
              {T.trust}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * 프로젝트 창의 이 머신 프로젝트 신뢰: 다이얼로그 · 상태바 항목 · 액션. `StatusBarProvider` · `NotificationProvider` 안에 둔다. 활성
 * 체크아웃이 다른 머신이면 상태바 항목 · 액션은 그 머신의 것(`CheckoutTrust`)이 갖는다 — 이 머신의 묻기 다이얼로그는 그대로다.
 */
export function TrustProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const { trusted, writable, actions, dialog } = useProjectTrust(projectId);
  const active = useActiveMachine() === LOCAL_MACHINE;
  const view = useMemo(() => ({ trusted, writable, machine: LOCAL_MACHINE }), [trusted, writable]);
  return (
    <>
      {active && <TrustRegistration view={view} actions={actions} />}
      {children}
      {dialog}
    </>
  );
}

/**
 * 활성 체크아웃이 다른 머신일 때 그 머신 프로젝트의 신뢰(18-m7-plan M7-12 ① · M7-11b, 19-v1-plan V1-06). 신뢰는 그 머신의 레지스트리에
 * 있다 — 그 머신 연결(활성 체크아웃 연결 — `useHost`)로 읽고, 묻기 차례를 잡고(한 번만 뜬다 — 위 머리 주석), 바꾼다. 다이얼로그 문장에
 * 그 머신 이름을 넣는다(`TargetMachineLine` — 활성 체크아웃 아래에 둔다). 상태바 항목 · 신뢰 액션도 그 머신 기준이다 — 이 머신
 * 프로젝트의 것(`TrustProvider`)은 그동안 물러난다.
 */
export function CheckoutTrust({ projectId, machine }: { projectId: string; machine: string }) {
  const { trusted, writable, actions, dialog } = useProjectTrust(projectId);
  const view = useMemo(() => ({ trusted, writable, machine }), [trusted, writable, machine]);
  return (
    <>
      <TrustRegistration view={view} actions={actions} />
      {dialog}
    </>
  );
}
