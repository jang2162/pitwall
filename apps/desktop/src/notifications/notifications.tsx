// 알림(docs/design/10-ui.md §2.8 「빈 상태 · 오류 상태」, F11-5): 토스트로 잠깐 띄우고 알림 툴 윈도우에 기록으로 남긴다.
// 오류는 알림 툴 윈도우를 볼 때까지 상태바의 알림 아이콘을 강조한다. 기록은 창 하나의 메모리에만 있다 — 창을 닫으면 사라진다.
//
// 알림을 내는 법: 창 안의 컴포넌트에서 `const notify = useNotify();` 를 받아 `notify({ level: "error", title, body })`.
// 단추(`action`)가 더는 뜻이 없어질 수 있으면(되돌릴 상태가 그사이 바뀜) `useRetirableNotify()` 로 내고, 돌려받은 손잡이의
// `retire()` 로 끈다.
// 문장은 그 기능의 문자열(Fluent)로 만들어 넘긴다. `body` 에는 오류 원문(RPC 오류 메시지 등)을 그대로 둔다.
//
// Host 가 내는 알림(감시 한도 초과 등)은 버스 토픽 `notification.show`(crates/pw-core/src/notification.rs)로 온다. 창은
// `HostNotifications` 가 Host 범위와 자기 프로젝트 범위를 구독해 같은 `notify` 로 띄운다. 제목은 Host 가 보낸 Fluent 메시지 id 를
// 이 창의 언어로 만든다.
//
// 토스트는 폭주해도 쌓이지 않는다(`ToastGate`): 같은 등급 · 같은 제목은 떠 있는 토스트 하나를 덮어쓰며 횟수를 붙이고, 동시에
// 떠 있는 토스트는 `TOAST_LIMIT` 개까지다 — 넘는 알림은 기록에만 남는다. sonner 는 보이는 수(`visibleToasts`)만 줄일 뿐
// 받은 토스트를 모두 DOM 과 타이머로 들고 있기 때문이다.
//
// 진행 중인 일(fetch 등)은 `useProgressNotify` 로 낸다: 토스트와 기록에 같은 [취소] 가 달리고, 일이 끝나면 기록의 그 행과 토스트를
// 걷는다 — 끝난 일이 「…하는 중」 으로 남지 않는다(실기 V1 1회차 O-5). [취소] 로 끝난 일은 그 행이 「…를 취소했다」 로 남는다
// (`cancelled` — 토스트 없이 기록에만, V1 e2e1-b 리뷰). 진행 토스트는 합치지 않고 저마다 id 를 갖는다. 같은 제목의
// 토스트를 같은 id 로 다시 띄우면, 앞 토스트를 단추로 닫은 직후 sonner 가 늦게 보내는 닫기(`requestAnimationFrame`)가 새 토스트를
// 지운다(F-5 — 두 번째 fetch 의 [취소] 가 사라졌다).

import { useLocalization } from "@fluent/react";
import type { EventMessage, RpcClient } from "@pitwall/rpc-client";
import type { IDockviewPanelProps } from "dockview-react";
import { Bell, CircleAlert, Info, TriangleAlert } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { createStore, type StoreApi, useStore } from "zustand";

import { useKeymap } from "../keymap/keymap-provider";
import { useProjectStrings } from "../layout/strings";
import { useHost } from "../rpc/host";

export type NotificationLevel = "info" | "warning" | "error";

/**
 * 알림에 다는 단추 하나(작업 결과의 [되돌리기] 등). 토스트와 알림 툴 윈도우의 그 행에 함께 보이고, 어느 쪽에서든 한 번 누르면
 * 둘 다 꺼진다. 함수라 창의 메모리에만 있다 — 저장 · 직렬화하지 않으므로 창을 다시 열면 단추가 없다.
 */
export interface NotificationAction {
  label: string;
  run(): void;
}

export interface NotificationInput {
  level: NotificationLevel;
  title: string;
  body?: string;
  action?: NotificationAction;
  /**
   * 단추가 여럿이면 여기에(커밋 보내기의 [거기서 실행] · [거기서 터미널] · [되돌리기] — 18-m7-plan M7-17). `action` 이 있으면 그것이
   * 맨 앞이다. 단추는 저마다 한 번 누를 수 있고, 하나를 눌러도 다른 단추는 남는다. `retire` 는 모두 끈다.
   */
  actions?: readonly NotificationAction[];
}

/** 알림의 단추들(`action` 이 맨 앞). */
export function buttonsOf(input: NotificationInput): readonly NotificationAction[] {
  return [...(input.action ? [input.action] : []), ...(input.actions ?? [])];
}

export interface AppNotification extends NotificationInput {
  id: number;
  /** 낸 시각(epoch ms). */
  at: number;
  /** 단추를 모두 눌렀거나 껐다. */
  acted?: boolean;
  /** 누른 단추의 자리(`buttonsOf` 순서). */
  pressed?: readonly number[];
  /** 진행 중인 일의 행(`useProgressNotify`). 일이 끝나면 기록에서 빠진다. */
  progress?: boolean;
}

/** 기록에 남기는 최대 개수. 넘으면 오래된 것부터 버린다. */
export const NOTIFICATION_LIMIT = 200;

interface NotificationState {
  /** 새것이 앞이다. */
  items: readonly AppNotification[];
  /** 알림 툴 윈도우를 마지막으로 본 뒤에 온 오류 수. 상태바 강조가 이것을 본다. */
  unseenErrors: number;
  push(input: NotificationInput, at?: number, progress?: boolean): AppNotification;
  /** `id` 의 행을 기록에서 뺀다(끝난 진행). */
  remove(id: number): void;
  /** `id` 의 진행 행을 끝난 행으로 바꿔 남긴다 — 제목을 `title` 로(취소한 진행). */
  settle(id: number, title: string): void;
  /** 알림 툴 윈도우가 보이는 동안 부른다. */
  markSeen(): void;
  /** `id` 의 단추를 누른다 — 처음 한 번만 `run` 을 부르고 참을 돌려준다. */
  /** `index` 는 `buttonsOf` 의 자리(없으면 맨 앞). */
  act(id: number, index?: number): boolean;
  /** `id` 의 단추를 누르지 않고 끈다(`run` 을 부르지 않는다). 끌 단추가 있었으면 참. */
  retire(id: number): boolean;
  clear(): void;
}

export type NotificationStore = StoreApi<NotificationState>;

export function createNotificationStore(): NotificationStore {
  let nextId = 1;
  return createStore<NotificationState>()((set, get) => ({
    items: [],
    unseenErrors: 0,
    push(input, at = Date.now(), progress = false) {
      const item: AppNotification = { ...input, id: nextId++, at, ...(progress && { progress }) };
      set((s) => ({
        items: [item, ...s.items].slice(0, NOTIFICATION_LIMIT),
        unseenErrors: s.unseenErrors + (input.level === "error" ? 1 : 0),
      }));
      return item;
    },
    markSeen: () => set((s) => (s.unseenErrors === 0 ? s : { unseenErrors: 0 })),
    act(id, index = 0) {
      const item = get().items.find((n) => n.id === id);
      const buttons = item ? buttonsOf(item) : [];
      const button = buttons[index];
      if (!item || !button || item.acted || item.pressed?.includes(index)) return false;
      const pressed = [...(item.pressed ?? []), index];
      const acted = pressed.length >= buttons.length;
      set((s) => ({
        items: s.items.map((n) => (n.id === id ? { ...n, pressed, acted } : n)),
      }));
      button.run();
      return true;
    },
    retire(id) {
      const item = get().items.find((n) => n.id === id);
      if (!item || buttonsOf(item).length === 0 || item.acted) return false;
      set((s) => ({ items: s.items.map((n) => (n.id === id ? { ...n, acted: true } : n)) }));
      return true;
    },
    remove: (id) =>
      set((s) =>
        s.items.some((n) => n.id === id) ? { items: s.items.filter((n) => n.id !== id) } : s,
      ),
    settle: (id, title) =>
      set((s) => ({
        items: s.items.map((n) =>
          n.id === id ? { ...n, title, action: undefined, progress: undefined } : n,
        ),
      })),
    clear: () => set({ items: [], unseenErrors: 0 }),
  }));
}

/** 동시에 떠 있는 토스트의 최대 수. sonner 의 기본 보이는 수(3)와 같다. */
export const TOAST_LIMIT = 3;

/** 떠 있는 토스트(키 → 합친 횟수). 토스트가 닫히면(자동 · 손) 빠진다. 창 하나에 하나다. */
export class ToastGate {
  private readonly open = new Map<string, number>();

  /** 띄울 수 있으면 이 키로 합친 횟수(처음이면 1), 상한에 걸려 띄우지 않으면 `undefined`. */
  admit(key: string): number | undefined {
    const count = this.open.get(key);
    if (count === undefined && this.open.size >= TOAST_LIMIT) return undefined;
    const next = (count ?? 0) + 1;
    this.open.set(key, next);
    return next;
  }

  release(key: string): void {
    this.open.delete(key);
  }

  /** 그 키의 토스트가 떠 있는가. */
  isOpen(key: string): boolean {
    return this.open.has(key);
  }
}

interface NotificationContextValue {
  store: NotificationStore;
  gate: ToastGate;
}

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined);

/** 창 하나의 알림 기록. `store` 는 시험이 넘긴다 — 없으면 새로 만든다. */
export function NotificationProvider({
  store: given,
  children,
}: {
  store?: NotificationStore;
  children: ReactNode;
}) {
  const [value] = useState(() => ({
    store: given ?? createNotificationStore(),
    gate: new ToastGate(),
  }));
  return <NotificationContext value={value}>{children}</NotificationContext>;
}

function useNotificationContext(): NotificationContextValue {
  const value = useContext(NotificationContext);
  if (!value) throw new Error("NotificationProvider 밖에서 알림을 썼다");
  return value;
}

function useNotificationStore(): NotificationStore {
  return useNotificationContext().store;
}

export function useNotifications<T>(selector: (state: NotificationState) => T): T {
  return useStore(useNotificationStore(), selector);
}

/**
 * 토스트는 단추 하나(sonner 의 `action`)만 그린다 — `actions` 가 있으면 본문 아래에 단추 줄을 그린다(첫 단추는 `action`). 누르면
 * 기록의 그 단추와 함께 꺼진다(`act`). 단추가 `actions` 에 없으면 `undefined` — 본문 글 그대로다.
 */
function extraButtons(
  input: NotificationInput,
  id: number,
  withAction: boolean,
  store: NotificationStore,
): ReactNode | undefined {
  if (!withAction || !input.actions?.length) return undefined;
  const offset = input.action ? 1 : 0;
  return (
    <span className="flex flex-col gap-1">
      {input.body && <span className="whitespace-pre-line">{input.body}</span>}
      <span className="flex flex-wrap gap-1" data-notification-buttons="">
        {input.actions.map((b, i) => (
          <button
            key={i}
            type="button"
            onClick={() => store.getState().act(id, offset + i)}
            className="rounded-sm border border-ui-border px-2 hover:bg-ui-hover"
          >
            {b.label}
          </button>
        ))}
      </span>
    </span>
  );
}

const TOASTS = { info: toast.info, warning: toast.warning, error: toast.error } as const;

/** `notify` 가 돌려주는 손잡이. */
export interface NotificationHandle {
  /** 단추를 끈다: 기록의 단추를 누를 수 없게 하고, 토스트가 떠 있으면 단추 없이 다시 그린다. 이미 눌렀거나 꺼졌으면 아무것도 안 한다. */
  retire(): void;
}

/** 알림을 기록하고 토스트로 띄우는 함수. 함수는 창이 사는 동안 같다. 토스트를 합치고 막는 규칙은 머리 주석. */
export function useNotify(): (input: NotificationInput) => void {
  const notify = useRetirableNotify();
  return useCallback((input: NotificationInput) => void notify(input), [notify]);
}

/** `useNotify` 와 같고, 낸 알림의 단추를 나중에 끌 손잡이를 돌려준다. */
export function useRetirableNotify(): (input: NotificationInput) => NotificationHandle {
  const { store, gate } = useNotificationContext();
  const repeated = useProjectStrings().notifications.repeated;
  const repeatedRef = useRef(repeated);
  repeatedRef.current = repeated;
  return useCallback(
    (input: NotificationInput): NotificationHandle => {
      const item = store.getState().push(input);
      const key = `${input.level}:${input.title}`;
      const count = gate.admit(key);
      const release = () => gate.release(key);
      const show = (withAction: boolean) =>
        TOASTS[input.level](
          count !== undefined && count > 1 ? repeatedRef.current(input.title, count) : input.title,
          {
            id: key,
            description: extraButtons(input, item.id, withAction, store) ?? input.body,
            // 같은 id 로 다시 그리면 sonner 는 옛 옵션에 덮어쓴다 — 단추를 없앨 때는 `undefined` 를 적어 넘긴다.
            // 단추를 누르면 sonner 가 토스트를 닫지만 `onDismiss` 는 부르지 않는다 — 여기서 놓는다(놓지 않으면 그 제목이 떠 있는
            // 것으로 남아 다음 알림에 횟수가 붙고, 그런 제목이 쌓이면 상한에 걸려 토스트가 뜨지 않는다).
            action:
              withAction && input.action
                ? {
                    label: input.action.label,
                    onClick: () => {
                      release();
                      store.getState().act(item.id);
                    },
                  }
                : undefined,
            onDismiss: release,
            onAutoClose: release,
          },
        );
      if (count !== undefined) show(true);
      return {
        retire: () => {
          // 같은 키의 토스트가 떠 있으면(이 알림 · 뒤에 합쳐진 같은 제목) 단추 없이 다시 그린다.
          if (store.getState().retire(item.id) && count !== undefined && gate.isOpen(key))
            show(false);
        },
      };
    },
    [store, gate],
  );
}

/** 진행 알림의 입력. */
export interface ProgressInput {
  title: string;
  /** [취소]. 토스트와 알림 툴 윈도우의 행에 같은 단추로 달린다 — 어느 쪽을 눌러도 이 `run` 이 한 번 돈다. */
  cancel?: NotificationAction;
  /**
   * [취소] 로 끝난 진행의 기록 제목(「가져오기를 취소했다」). 있으면 `end` 가 그 행을 지우지 않고 이 제목으로 바꿔 남긴다 — 토스트는
   * 띄우지 않는다(취소는 실패가 아니다, 10-ui.md §2.8). 없으면 다른 끝과 같이 지운다.
   */
  cancelled?: string;
}

/** `useProgressNotify` 가 돌려주는 손잡이. */
export interface ProgressHandle {
  /**
   * 일이 끝났다(성공 · 실패 · 취소): 기록의 행과 토스트를 걷는다 — [취소] 로 끝났고 `cancelled` 가 있으면 행은 그 제목으로 남는다. 두 번
   * 불러도 같다.
   */
  end(): void;
}

/**
 * 진행 중인 일을 알린다(머리 주석): 기록에 「진행」 행을 넣고 그 일이 끝날 때까지 떠 있는 토스트를 띄운다. [취소] 는 토스트와 기록이
 * 같은 단추(`act`)다 — 누르면 토스트를 닫고 `cancel.run` 을 부른다.
 */
export function useProgressNotify(): (input: ProgressInput) => ProgressHandle {
  const { store, gate } = useNotificationContext();
  return useCallback(
    (input: ProgressInput): ProgressHandle => {
      // 단추는 토스트 id 를 알아야 한다 — id 는 기록 행의 id 로 짓는다.
      let toastId = "";
      // 닫은 토스트의 `onDismiss` 는 sonner 가 다음 프레임에 부른다 — 창이 가려져 프레임이 멈추면 오지 않으므로 닫을 때 직접 놓는다.
      const close = () => {
        if (!gate.isOpen(toastId)) return;
        gate.release(toastId);
        toast.dismiss(toastId);
      };
      const cancel = input.cancel && {
        label: input.cancel.label,
        run: () => {
          close();
          input.cancel!.run();
        },
      };
      const item = store
        .getState()
        .push(
          { level: "info", title: input.title, ...(cancel && { action: cancel }) },
          undefined,
          true,
        );
      toastId = `progress:${item.id}`;
      const release = () => gate.release(toastId);
      if (gate.admit(toastId) !== undefined)
        toast.info(input.title, {
          id: toastId,
          // 끝날 때까지 둔다 — 진행 중인 일의 [취소] 가 몇 초 뒤 사라지지 않게. 끝나면 `end` 가 걷는다.
          duration: Infinity,
          action: cancel && {
            label: cancel.label,
            onClick: (event) => {
              // 닫기는 단추(`cancel.run`)가 한다.
              event.preventDefault();
              store.getState().act(item.id);
            },
          },
          onDismiss: release,
          onAutoClose: release,
        });
      let ended = false;
      return {
        end: () => {
          if (ended) return;
          ended = true;
          const state = store.getState();
          const pressed = state.items.find((n) => n.id === item.id)?.acted === true;
          if (pressed && input.cancelled !== undefined) state.settle(item.id, input.cancelled);
          else state.remove(item.id);
          close();
        },
      };
    },
    [store, gate],
  );
}

/** Host 알림의 토픽(crates/pw-core/src/notification.rs 의 `TOPIC_SHOW`). */
export const HOST_NOTIFICATION_TOPIC = "notification.show";

/** Host 알림의 내용(crates/pw-core/src/notification.rs 의 `Notification`). */
export interface HostNotification {
  level: NotificationLevel;
  /** 제목의 Fluent 메시지 id. */
  message: string;
  args?: Record<string, string>;
  /** 원문 그대로 보이는 본문. */
  body?: string;
}

const LEVELS: readonly string[] = ["info", "warning", "error"] satisfies NotificationLevel[];

/**
 * Host 범위와, `projectId` 가 있으면 그 프로젝트 범위의 Host 알림을 구독해 `show` 로 넘긴다. 구독이 실패하면 경고만 남긴다 — 그
 * 창에 Host 알림이 오지 않을 뿐이다. 돌려준 함수가 구독을 걷는다.
 */
/** 받지 못한 Host 알림 대신 띄우는 문장의 Fluent id(app.ftl). */
export const EVENT_DROPPED_MESSAGE = "notification-dropped-too-large";

export function connectHostNotifications(
  client: RpcClient,
  projectId: string | null,
  show: (notification: HostNotification) => void,
): () => void {
  let disposed = false;
  const onEvent = (event: EventMessage) => {
    if (disposed || event.topic !== HOST_NOTIFICATION_TOPIC) return;
    const payload = event.payload as unknown as HostNotification;
    if (typeof payload?.message !== "string") return;
    show({ ...payload, level: LEVELS.includes(payload.level) ? payload.level : "info" });
  };
  // 알림 하나를 받지 못했다(`events.dropped` — 19-v1-plan V1-17). 다시 읽을 목록이 없어 그 사실만 알린다.
  const onDropped = () => {
    if (!disposed) show({ level: "warning", message: EVENT_DROPPED_MESSAGE });
  };
  const topics = [HOST_NOTIFICATION_TOPIC];
  const subscriptions = [
    client.subscribe({ topics }, onEvent, onDropped),
    ...(projectId === null ? [] : [client.subscribe({ projectId, topics }, onEvent, onDropped)]),
  ];
  for (const opened of subscriptions) {
    opened.catch((error: unknown) =>
      console.warn("[notifications] could not follow host notifications", error),
    );
  }
  return () => {
    disposed = true;
    for (const opened of subscriptions) {
      opened.then((s) => s.unsubscribe()).catch(() => {});
    }
  };
}

/** `client` 의 Host 알림을 이 창의 알림으로 띄운다. `NotificationProvider` 안에서 부른다. */
export function useHostNotifications(client: RpcClient | undefined, projectId?: string): void {
  const notify = useNotify();
  const { l10n } = useLocalization();
  const l10nRef = useRef(l10n);
  l10nRef.current = l10n;
  useEffect(() => {
    if (!client) return;
    return connectHostNotifications(client, projectId ?? null, ({ level, message, args, body }) =>
      notify({
        level,
        title: l10nRef.current.getString(message, args ?? null),
        ...(body !== undefined && { body }),
      }),
    );
  }, [client, projectId, notify]);
}

/** 이 창에 Host 알림을 띄운다. `NotificationProvider` 안에 둔다. 그리는 것은 없다. */
export function HostNotifications({ projectId }: { projectId?: string }) {
  useHostNotifications(useHost().client, projectId);
  return null;
}

const ICONS = { info: Info, warning: TriangleAlert, error: CircleAlert } as const;

function firstLocale(bundles: Iterable<{ locales: string[] }>): string | undefined {
  for (const b of bundles) return b.locales[0];
  return undefined;
}

/** 시각은 고른 UI 언어로(07-extensibility.md §4.1 — 시스템 로캘이 아니다). */
function time(at: number, locale: string | undefined) {
  return new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

/** 패널이 화면에 보이는가. 탭이 뒤에 있거나 dock 이 접혀 있으면 아니다. 패널이 다른 그룹으로 옮겨지면 그 그룹을 본다. */
/** 툴 윈도우 패널이 지금 보이는가(그 그룹이 활성 탭으로 보이고 dock 이 펼쳐짐). */
export function usePanelVisible(api: IDockviewPanelProps["api"]): boolean {
  const read = useCallback(() => api.isVisible && !api.group.api.isCollapsed(), [api]);
  const [visible, setVisible] = useState(read);
  useEffect(() => {
    const update = () => setVisible(read());
    let collapsed = api.group.api.onDidCollapsedChange(update);
    const group = api.onDidGroupChange(() => {
      collapsed.dispose();
      collapsed = api.group.api.onDidCollapsedChange(update);
      update();
    });
    const visibility = api.onDidVisibilityChange(update);
    update();
    return () => {
      collapsed.dispose();
      group.dispose();
      visibility.dispose();
    };
  }, [api, read]);
  return visible;
}

/**
 * 알림 툴 윈도우. 보이는 동안 온 오류는 본 것으로 친다. dockview 는 뒤에 있는 패널의 컴포넌트도 마운트해 두므로 마운트가
 * 아니라 보임으로 판단한다.
 */
export function NotificationsToolWindow({ api }: IDockviewPanelProps) {
  const T = useProjectStrings().notifications;
  // 고른 UI 언어 — Fluent 번들은 `useI18n().locales` 순서로 만든다(i18n-provider.tsx). 이 창은 도킹 영역만 그리는 시험에서
  // `I18nProvider` 없이도 그려지므로 `useI18n` 대신 번들에서 읽는다.
  const locale = firstLocale(useLocalization().l10n.bundles);
  const items = useNotifications((s) => s.items);
  const markSeen = useNotifications((s) => s.markSeen);
  const clear = useNotifications((s) => s.clear);
  const act = useNotifications((s) => s.act);
  const visible = usePanelVisible(api);
  useEffect(() => {
    if (visible) markSeen();
  }, [visible, items, markSeen]);
  return (
    <div
      data-tool-window={api.id}
      tabIndex={-1}
      className="flex h-full flex-col bg-ui-panel text-[12px]"
    >
      <div className="flex flex-none justify-end border-b border-ui-border px-2 py-0.5">
        <button
          type="button"
          disabled={items.length === 0}
          onClick={clear}
          className="rounded-sm px-1 text-ui-muted-foreground hover:bg-ui-hover hover:text-ui-foreground disabled:opacity-50"
        >
          {T.clear}
        </button>
      </div>
      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-ui-muted-foreground">
          {T.empty}
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto">
          {items.map((n) => {
            const Icon = ICONS[n.level];
            return (
              <li
                key={n.id}
                data-level={n.level}
                data-progress={n.progress ? "" : undefined}
                className="flex gap-2 border-b border-ui-border px-2 py-1"
              >
                <Icon
                  size={14}
                  aria-label={T.level(n.level)}
                  className={`mt-0.5 flex-none ${n.level === "error" ? "text-ui-accent" : "text-ui-muted-foreground"}`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex gap-2">
                    <span className="min-w-0 flex-1 font-medium">{n.title}</span>
                    <time className="flex-none text-ui-muted-foreground">{time(n.at, locale)}</time>
                  </div>
                  {n.body && <div className="break-words text-ui-muted-foreground">{n.body}</div>}
                  {buttonsOf(n).length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {buttonsOf(n).map((b, index) => (
                        <button
                          key={index}
                          type="button"
                          disabled={n.acted || n.pressed?.includes(index)}
                          onClick={() => act(n.id, index)}
                          className="mt-0.5 rounded-sm border border-ui-border px-2 hover:bg-ui-hover disabled:opacity-50"
                        >
                          {b.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 상태바의 알림 아이콘. 보지 않은 오류가 있으면 강조하고 수를 보인다. 누르면 알림 툴 윈도우를 연다(닫는다). */
export function NotificationsStatusItem() {
  const T = useProjectStrings().status;
  const unseen = useNotifications((s) => s.unseenErrors);
  const { registry } = useKeymap();
  const label = T.notifications(unseen);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-unseen-errors={unseen}
      onClick={() => registry.run("toolWindow.notifications")}
      className={`flex items-center gap-0.5 rounded-sm px-1 hover:bg-ui-hover ${unseen > 0 ? "bg-ui-accent text-ui-accent-foreground" : ""}`}
    >
      <Bell size={11} aria-hidden />
      {unseen > 0 && <span>{unseen}</span>}
    </button>
  );
}
