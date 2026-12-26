// 연결 편집 다이얼로그(14-m3-plan.md M3-14, 10-ui.md 「다이얼로그 · 팝업 목록」 의 DB 행): 일반 · SSH 터널 · SSL · 옵션 탭.
//
// - 칸은 생성물 schema.json 의 `DbConnectionConfig` 에서 읽는다(form.ts). 상태는 react-hook-form(10-ui.md 「UI 스택」 의 폼 행).
//   드라이버를 바꾸면 그 드라이버의 칸 · 탭만 보인다. 판정은 Host 가 한다 — 저장이 거절하면 그 글을 그대로 보인다(호스트 · 터널
//   목적지의 글자 목록은 `pw_db_driver::tunnel::check_destination` 가 정본, 화면은 따로 검사하지 않는다).
// - **비밀번호 칸**: `type=password`, 자동 완성 끔, 제어하지 않는 칸(ref) — 값은 React 상태 · DOM 속성 · 폼 값에 없고, 저장 때
//   `db.secret.set` 과 [연결 테스트] 요청에만 실린다(알림 · 로그에 싣지 않는다). 다시 열면 값이 아니라 「저장됨」 표시만.
// - `sslmode`: 처음 값은 호스트로 정하고(결정 M3-D10, form.ts `defaultSslMode`) 사람이 고르기 전까지 호스트를 따라 바뀐다. 드라이버가
//   받지 않는 값(`Capabilities.sslModes` — `db.driver.list`)은 흐리게 하고 까닭을 툴팁으로 보인다. `allow` · `prefer` · `require` 를
//   고르면 「서버 인증서를 검증하지 않는다」 를 칸 옆에 적는다.
// - [연결 테스트] 는 저장 전 초안이다(`db.connection.test { draft, secret }`) — 파일을 쓰지 않는다(crates/pw-db/tests/dialog.rs).
//   서버 인증서 검증 실패(`DbError.tlsProblem`)면 까닭 · 할 일과 [SSL 탭 열기] · [검증 없이 암호화(require)로 바꾸기] 를 보인다
//   (tls-problem.tsx, 10-ui.md §2.5 「서버 인증서 검증 실패」 — 폐기된 인증서에는 뒤의 단추가 없다). 뒤의 것은 초안의 `sslmode` 를 `require` 로 바꾸고 다시 테스트한다 — 저장은 사람이 [저장] 으로.
// - `focus: "ssl"`(탐색기의 「연결 편집」 — 인증서 오류에서)로 열면 SSL 탭의 `sslmode` 칸에서 시작한다.
// - 목록의 `stateProblem`(확인 기록 `db.json` 이 깨짐)이 있으면 비밀번호를 묻기 전에 그 문제와 기록 파일 경로를 먼저 보인다
//   (M3-02 재리뷰 N2 — 그동안 `secretRequired` 는 그 탓일 수 있다).
// - 「옵션」 탭: 저장한 연결이면 그 대상의 에이전트용 표지 기억을 보이고 사람이 푼다(remembered-marks.tsx — M5-17b).

import {
  Alert,
  Checkbox,
  Field,
  NativeSelect,
  Radio,
  RadioGroup,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  TextInput,
} from "@develma/ui";
import {
  type DbConnectionEntry,
  type DbConnectionList,
  type DbApprovalRequest,
  type DbDriverEntry,
  type DriverKind,
  type JsonValue,
  RpcCallError,
  type RpcClient,
  type ServerInfo,
  type SslMode,
} from "@pitwall/rpc-client";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type UseFormRegisterReturn, useForm } from "react-hook-form";

import type { NotificationInput } from "../../notifications/notifications";
import { AgentUserFields } from "../../flow/agent-user";
import { DB_TAG_TOKENS } from "../../theme/tokens";
import { Button } from "../../ui/button";
import { Dialog } from "../../ui/dialog";
import { PasswordInput } from "../../ui/inputs";
import { ConnectionMark, TlsMark } from "../safety/connection-mark";
import { DB_ERROR_CODE, DbRefusalMessage, dbRefusal } from "../safety/messages";
import {
  type ConfigKey,
  type ConnectionForm,
  type FieldSpec,
  type TabId,
  configOf,
  defaultPort,
  defaultSslMode,
  fieldApplies,
  fieldsFromSchema,
  formOf,
  idFromName,
  loadUpsertSchema,
  newForm,
  secretTarget,
  tabsFor,
  UNVERIFIED_MODES,
} from "./form";
import { RememberedMarks } from "./remembered-marks";
import { type DbConnectionStrings, useDbConnectionStrings } from "./strings";
import { TlsProblemHelp, tlsFailureOf } from "./tls-problem";

/** 다이얼로그를 열 때 먼저 보일 칸. `ssl` 은 SSL 탭의 `sslmode`. */
export type DialogFocus = "ssl";

const HINT = "text-ui-sm text-ui-muted-foreground";

export interface ConnectionDialogDeps {
  client: RpcClient;
  projectId: string;
  worktree?: string;
  notify(input: NotificationInput): void;
}

/** RPC 오류의 사람 글: invalid params 는 `data`(Host 가 거절한 까닭), DB 오류(3003)는 `data.error.message`. */
export function errorText(e: unknown): string {
  if (e instanceof RpcCallError) {
    const data = e.data as JsonValue | undefined;
    if (typeof data === "string" && data !== "") return data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const inner = data.error;
      if (inner && typeof inner === "object" && !Array.isArray(inner)) {
        if (typeof inner.message === "string") return inner.message;
      }
      if (typeof data.reason === "string" && typeof data.path === "string")
        return `${data.reason} (${data.path})`;
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** 드라이버가 받지 않는 `sslmode` 의 까닭(툴팁). */
export function unsupportedReason(
  T: DbConnectionStrings["ssl"],
  driver: DriverKind,
  driverName: string,
  mode: SslMode,
): string {
  if (driver === "mysql" && mode === "verify-ca") return T.unsupportedMysqlVerifyCa;
  return T.unsupported(driverName, mode);
}

type Loaded = {
  fields: Map<ConfigKey, FieldSpec>;
  /** 등록된 드라이버(읽지 못했으면 `undefined` — 그때는 값을 흐리게 하지 않고 Host 가 판정한다). */
  drivers: DbDriverEntry[] | undefined;
  list: DbConnectionList;
  /** `~/.ssh/config` 의 호스트 — 폼은 이것을 기다리지 않고 먼저 그린다(느린 홈 폴더 · 이상한 `Include` 에 막히지 않게). */
  hosts: HostList;
};

/** 미신뢰 프로젝트는 읽지 않는다. 읽기 실패는 빈 목록이다. */
export type HostList =
  | { kind: "untrusted" }
  | { kind: "loading" }
  | { kind: "ready"; hosts: string[] };

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; loaded: Loaded };

/**
 * 연결 편집 다이얼로그. `connectionId` 가 없으면 「연결 추가」 다. 연결 설정 · 드라이버 · 스키마 · `~/.ssh/config` 호스트(신뢰한
 * 프로젝트만)를 읽은 뒤 편집기를 그린다.
 */
export function ConnectionDialog({
  deps,
  connectionId,
  focusSecret = false,
  focus,
  onClose,
}: {
  deps: ConnectionDialogDeps;
  connectionId?: string;
  /** 열자마자 비밀번호 칸으로 간다(에이전트의 비밀 입력 요청 — 16-m5-plan M5-17 ②). */
  focusSecret?: boolean;
  /** 열자마자 갈 칸(탐색기의 인증서 오류 — tls-problem.tsx). */
  focus?: DialogFocus;
  onClose(): void;
}) {
  const T = useDbConnectionStrings();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  /** 편집기의 단추 줄이 들어갈 자리 — 칸만 스크롤되고 단추는 늘 보인다. */
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const latest = useRef(deps);
  latest.current = deps;

  useEffect(() => {
    let stale = false;
    const { client, projectId, worktree } = latest.current;
    const base = { projectId, worktree: worktree ?? null };
    void (async () => {
      try {
        const [schema, drivers, list] = await Promise.all([
          loadUpsertSchema(),
          client.call("db.driver.list", null).then(
            (r) => r,
            (e: unknown) => {
              console.warn("[db] driver list unavailable", e);
              return undefined;
            },
          ),
          client.call("db.connection.list", base),
        ]);
        if (stale) return;
        setLoad({
          kind: "ready",
          loaded: {
            fields: fieldsFromSchema(schema),
            drivers,
            list,
            hosts: list.trusted ? { kind: "loading" } : { kind: "untrusted" },
          },
        });
        if (!list.trusted) return;
        const hosts = await client.call("db.ssh.hosts", base).then(
          (r) => r.hosts,
          (e: unknown) => {
            console.warn("[db] ssh hosts unavailable", e);
            return [];
          },
        );
        if (!stale)
          setLoad((prev) =>
            prev.kind === "ready"
              ? { ...prev, loaded: { ...prev.loaded, hosts: { kind: "ready", hosts } } }
              : prev,
          );
      } catch (e) {
        if (!stale) setLoad({ kind: "failed", message: errorText(e) });
      }
    })();
    return () => {
      stale = true;
    };
  }, []);

  const entry =
    load.kind === "ready" && connectionId !== undefined
      ? load.loaded.list.connections.find((c) => c.id === connectionId)
      : undefined;
  const title =
    connectionId === undefined ? T.title.new : T.title.edit(entry?.config?.name ?? connectionId);

  let body: ReactNode;
  if (load.kind === "loading") body = <p className={HINT}>{T.loading}</p>;
  else if (load.kind === "failed")
    body = (
      <p role="alert" className="break-all text-ui-danger">
        {T.loadFailed(load.message)}
      </p>
    );
  else if (load.loaded.list.problem !== null)
    body = (
      <p role="alert" className="break-all text-ui-danger">
        {T.configProblem(load.loaded.list.problem)}
      </p>
    );
  else if (connectionId !== undefined && !entry)
    body = (
      <p role="alert" className="text-ui-danger">
        {T.notFound(connectionId)}
      </p>
    );
  else if (entry && !entry.config)
    body = (
      <p role="alert" className="break-all text-ui-danger">
        {T.invalid(entry.state.kind === "invalid" ? entry.state.message : "")}
      </p>
    );
  else
    body = (
      <ConnectionEditor
        deps={deps}
        loaded={load.loaded}
        entry={
          entry as
            | (DbConnectionEntry & { config: NonNullable<DbConnectionEntry["config"]> })
            | undefined
        }
        focusSecret={focusSecret}
        {...(focus !== undefined && { focus })}
        footer={footer}
        onClose={onClose}
      />
    );

  return (
    <Dialog
      size="lg"
      title={title}
      onClose={onClose}
      footer={
        load.kind === "ready" ? (
          <div ref={setFooter} className="flex w-full flex-wrap items-center gap-2" />
        ) : (
          <Button size="md" onClick={onClose}>
            {T.button.cancel}
          </Button>
        )
      }
    >
      <div data-testid="db-connection-dialog">{body}</div>
    </Dialog>
  );
}

type TestResult =
  | { kind: "running" }
  | { kind: "ok"; info: ServerInfo }
  | { kind: "failed"; text: string; error: unknown };

function approvalKind(error: unknown): DbApprovalRequest["kind"] | undefined {
  if (!(error instanceof RpcCallError) || error.code !== DB_ERROR_CODE.APPROVAL_REQUIRED)
    return undefined;
  const data = error.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const request = data.request;
  if (!request || typeof request !== "object" || Array.isArray(request)) return undefined;
  return typeof request.kind === "string" ? (request.kind as DbApprovalRequest["kind"]) : undefined;
}

/** [연결 테스트] 실패의 글. */
export function testErrorText(T: DbConnectionStrings, e: unknown): string {
  if (e instanceof RpcCallError && e.code === DB_ERROR_CODE.SECRET_REQUIRED) return T.test.secret;
  const kind = approvalKind(e);
  if (kind) return T.test.approval(kind);
  return T.test.failed(errorText(e));
}

/** 저장한 비밀번호에 대해 지금 말할 수 있는 것(값은 읽지 않는다 — 목록의 상태로). */
function storedPasswordNote(
  T: DbConnectionStrings["password"],
  entry: DbConnectionEntry | undefined,
): string | undefined {
  if (!entry || entry.config?.password?.kind !== "keychain") return undefined;
  switch (entry.state.kind) {
    case "ready":
      return T.stored;
    case "secretRequired":
      return entry.state.reason === "missing"
        ? T.missing
        : entry.state.reason === "targetChanged"
          ? T.targetChanged
          : T.unavailable;
    case "approvalRequired":
      return T.afterApproval;
    case "untrusted":
    case "invalid":
      return undefined;
  }
}

function ConnectionEditor({
  deps,
  loaded,
  entry,
  focusSecret,
  focus,
  footer,
  onClose,
}: {
  deps: ConnectionDialogDeps;
  loaded: Loaded;
  entry: (DbConnectionEntry & { config: NonNullable<DbConnectionEntry["config"]> }) | undefined;
  focusSecret: boolean;
  focus?: DialogFocus;
  /** 단추 줄을 그릴 자리. */
  footer: HTMLElement | null;
  onClose(): void;
}) {
  const T = useDbConnectionStrings();
  const formId = useId();
  const editing = entry !== undefined;
  const { fields, drivers, list, hosts } = loaded;
  const trusted = list.trusted;
  // 처음 한 번 — 다시 그려도 사람이 고친 값을 덮지 않는다.
  const [initial] = useState(() =>
    entry
      ? formOf(entry)
      : newForm(
          idFromName(
            "",
            list.connections.map((c) => c.id),
          ),
        ),
  );
  const { register, watch, setValue, getValues, handleSubmit, formState, setFocus } =
    useForm<ConnectionForm>({
      defaultValues: initial,
    });
  const [tab, setTab] = useState<TabId>(focus === "ssl" ? "ssl" : "general");
  const [test, setTest] = useState<TestResult>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>();
  const hostNames = hosts.kind === "ready" ? hosts.hosts : [];
  // 목록에 없는 목적지는 직접 입력한 것이다. 목록이 늦게 와도 사람이 고르기 전까지는 목록으로 다시 정한다.
  const directChosen = useRef(false);
  const [direct, setDirect] = useState(() => initial.hostRef !== "");
  const password = useRef<HTMLInputElement>(null);
  // 비밀 입력 요청으로 열렸으면 처음 한 번 비밀번호 칸(「일반」 탭)으로 간다.
  useEffect(() => {
    if (!focusSecret) return;
    setTab("general");
    queueMicrotask(() => password.current?.focus());
  }, [focusSecret]);
  // SSL 탭의 `sslmode` 칸으로 간다 — 탭을 바꾼 뒤 칸이 보이면.
  const [sslFocus, setSslFocus] = useState(focus === "ssl" ? 1 : 0);
  const showSsl = () => {
    setTab("ssl");
    setSslFocus((n) => n + 1);
  };
  useEffect(() => {
    if (sslFocus > 0) setFocus("sslmode");
  }, [sslFocus, setFocus]);
  // 사람이 sslmode 를 골랐는가. 저장한 연결이 sslmode 를 적어 두었으면 고른 것으로 본다.
  // 저장한 값이 저장한 호스트의 기본값이면 다이얼로그가 적은 것으로 본다(새 연결은 기본값을 파일에 적는다) — 그러지 않으면
  // `localhost` 로 만든 연결의 호스트를 원격으로 고쳐도 `disable` 이 남아 비밀번호가 평문 연결의 대상에 묶인다.
  const sslChosen = useRef(
    editing &&
      entry.config.sslmode != null &&
      entry.config.sslmode !== defaultSslMode(entry.config.host ?? ""),
  );
  const idTouched = useRef(editing);

  const driver = watch("driver");
  const host = watch("host");
  const name = watch("name");
  const id = watch("id");
  const sslmode = watch("sslmode");
  const tunnel = watch("tunnel");
  const passwordSource = watch("passwordSource");
  const color = watch("color");
  const production = watch("production");
  const readOnly = watch("readOnly");
  const hostRef = watch("hostRef");
  const location = watch("location");
  useEffect(() => {
    if (!directChosen.current) setDirect(hostRef !== "" && !hostNames.includes(hostRef));
    // 목록이 도착할 때만 다시 정한다 — 칸을 고칠 때마다 바꾸지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosts]);

  // 고르기 전까지 sslmode 는 호스트를 따른다(결정 M3-D10).
  useEffect(() => {
    if (!sslChosen.current) setValue("sslmode", defaultSslMode(host));
  }, [host, setValue]);
  // 새 연결의 id 는 이름을 따른다(사람이 고치기 전까지).
  useEffect(() => {
    if (!idTouched.current)
      setValue(
        "id",
        idFromName(
          name,
          list.connections.map((c) => c.id),
        ),
      );
  }, [name, list, setValue]);

  const info = drivers?.find((d) => d.kind === driver);
  const accepted: readonly SslMode[] | undefined = info?.capabilities.sslModes;
  const driverName = T.field.driverName(driver);
  const sslValues = (fields.get("sslmode")?.values ?? []) as SslMode[];
  const unsupportedChosen =
    driver !== "sqlite" && accepted !== undefined && !accepted.includes(sslmode);
  const tabs = tabsFor(driver);
  const visibleTab = tabs.includes(tab) ? tab : "general";
  const applies = (key: ConfigKey) => fields.has(key) && fieldApplies(driver, key);
  const network = driver !== "sqlite";
  const keychain = network && passwordSource === "keychain";
  const note = storedPasswordNote(T.password, entry);
  // 루프백이 아닌 호스트에 TLS 없이 붙는다. SSL 탭 밖([저장] 옆)에도 보인다 — 호스트는 일반 탭에서 고친다.
  const plaintext = network && sslmode === "disable" && defaultSslMode(host) !== "disable";
  // 루프백이 아닌 호스트에 인증서를 검증하지 않는 값 — `prefer` 는 원격에서 조용히 평문으로 떨어질 수 있다(재리뷰 N2).
  const unverified = network && UNVERIFIED_MODES.has(sslmode) && defaultSslMode(host) !== "disable";
  const summary = unsupportedChosen
    ? "unsupported"
    : plaintext
      ? "plaintext"
      : unverified
        ? "unverified"
        : undefined;
  // 편집 중 sslmode 가 호스트를 따라 바뀌었으면 「이전 → 지금」 을 [저장] 옆에 보인다 — 원격 → 루프백의
  // `verify-full → disable` 도 사람이 알고 저장하게(재리뷰 N1).
  const savedSslMode = editing
    ? (entry.config.sslmode ?? defaultSslMode(entry.config.host ?? ""))
    : undefined;
  const followed =
    network && savedSslMode !== undefined && !sslChosen.current && sslmode !== savedSslMode
      ? { from: savedSslMode, to: sslmode }
      : undefined;
  const keepAutomaticSslMode = () => editing && entry.config.sslmode == null && !sslChosen.current;

  const base = { projectId: deps.projectId, worktree: deps.worktree ?? null };
  const typedPassword = () => (keychain ? password.current?.value || null : null);

  const runTest = async () => {
    const values = getValues();
    const draft = configOf(values, { keepAutomaticSslMode: keepAutomaticSslMode() });
    // 이름이 비어도 테스트는 돈다 — Host 는 빈 이름의 설정을 받지 않는다.
    if (draft.name === "") draft.name = values.id.trim() || "draft";
    setTest({ kind: "running" });
    try {
      const info = await deps.client.call("db.connection.test", {
        ...base,
        connectionId: editing ? entry.id : null,
        draft,
        secret: typedPassword(),
      });
      setTest({ kind: "ok", info });
    } catch (e) {
      setTest({ kind: "failed", text: testErrorText(T, e), error: e });
    }
  };

  const tlsFailure = test?.kind === "failed" ? tlsFailureOf(test.error) : undefined;
  // 초안의 `sslmode` 를 `require` 로 바꾸고 다시 테스트한다. 저장은 하지 않는다 — [저장] 옆의 「검증하지 않음」 경고가 남는다.
  const switchToRequire = () => {
    sslChosen.current = true;
    setValue("sslmode", "require");
    void runTest();
  };

  const save = handleSubmit(async (values) => {
    if (unsupportedChosen) return;
    setSaving(true);
    setSaveError(undefined);
    const connectionId = values.id.trim();
    const config = configOf(values, { keepAutomaticSslMode: keepAutomaticSslMode() });
    let saved: DbConnectionEntry;
    try {
      saved = await deps.client.call("db.connection.upsert", {
        ...base,
        connectionId,
        config,
        location: values.location,
      });
    } catch (e) {
      setSaving(false);
      setSaveError(e);
      return;
    }
    const typed = typedPassword();
    try {
      if (typed && saved.config) {
        await deps.client.call("db.secret.set", {
          ...base,
          connectionId,
          key: "password",
          target: secretTarget(saved.config),
          value: typed,
        });
      }
    } catch (e) {
      setSaving(false);
      setSaveError({ secret: e });
      return;
    }
    if (password.current) password.current.value = "";
    if (
      editing &&
      entry.config.password?.kind === "keychain" &&
      config.password?.kind !== "keychain"
    ) {
      // 키체인을 더 쓰지 않으면 남은 항목을 지운다(신뢰와 상관없이 지울 수 있다).
      await deps.client
        .call("db.secret.clear", { projectId: deps.projectId, connectionId, key: "password" })
        .catch((e: unknown) => console.warn("[db] keychain item not cleared", connectionId, e));
    }
    onClose();
  });

  const required = (field: string) => ({ required: T.field.required(field) });
  // 드라이버에 따라 숨는 칸은 그 드라이버일 때만 채워야 한다.
  const requiredIf = (field: string, when: (all: ConnectionForm) => boolean) => ({
    validate: (v: string, all: ConnectionForm) =>
      !when(all) || v.trim() !== "" || T.field.required(field),
  });
  const error = (key: keyof ConnectionForm) => {
    const message = formState.errors[key]?.message;
    return message
      ? {
          isInvalid: true,
          errorMessage: (
            <span role="alert" data-error={key}>
              {message}
            </span>
          ),
        }
      : {};
  };

  const portSpec = fields.get("port");
  const port = defaultPort(driver);

  return (
    <form
      id={formId}
      data-testid="db-connection-form"
      className="flex flex-col gap-3"
      autoComplete="off"
      onSubmit={(e) => void save(e)}
    >
      {list.stateProblem !== null && (
        <Alert color="danger" role="alert" data-testid="db-conn-state-problem">
          {T.password.stateProblem(list.stateProblem)}
        </Alert>
      )}
      <Tabs selectedKey={visibleTab} onSelectionChange={(key) => setTab(key as TabId)}>
        <TabList aria-label={T.title.new}>
          {tabs.map((t) => (
            <Tab key={t} id={t}>
              {T.tab[t]}
            </Tab>
          ))}
        </TabList>

        {/* 탭은 모두 그려 두고 숨긴다 — 비밀번호 칸(제어하지 않는 칸)의 값이 탭을 바꿔도 남게. */}
        <Panel id="general">
          <div className="grid grid-cols-2 gap-3">
            <Field label={T.field.name} {...error("name")}>
              <TextInput
                size="sm"
                {...register("name", required(T.field.name))}
                data-field="name"
              />
            </Field>
            <Field label={T.field.id} description={T.field.idHint} {...error("id")}>
              <TextInput
                size="sm"
                readonly={editing}
                {...withChange(
                  register("id", required(T.field.id)),
                  () => (idTouched.current = true),
                )}
                data-field="id"
              />
            </Field>
          </div>
          {fields.has("driver") && (
            <Field label={T.field.driver}>
              <NativeSelect size="sm" {...register("driver")} data-field="driver">
                {(fields.get("driver")?.values ?? []).map((d) => (
                  <option
                    key={d}
                    value={d}
                    disabled={drivers !== undefined && !drivers.some((i) => i.kind === d)}
                  >
                    {T.field.driverName(d)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          {(applies("host") || applies("port")) && (
            <div className="grid grid-cols-[1fr_8rem] gap-3">
              {applies("host") && (
                <Field
                  label={T.field.host}
                  description={tunnel ? T.field.hostTunnel : undefined}
                  {...error("host")}
                >
                  <TextInput
                    size="sm"
                    {...register(
                      "host",
                      requiredIf(T.field.host, (all) => all.driver !== "sqlite"),
                    )}
                    data-field="host"
                  />
                </Field>
              )}
              {applies("port") && (
                <Field label={T.field.port}>
                  <TextInput
                    size="sm"
                    inputMode="numeric"
                    placeholder={port === null ? "" : T.field.portDefault(String(port))}
                    {...(portSpec?.minimum !== undefined && { min: portSpec.minimum })}
                    {...(portSpec?.maximum !== undefined && { max: portSpec.maximum })}
                    {...register("port")}
                    data-field="port"
                  />
                </Field>
              )}
            </div>
          )}
          {(applies("database") || applies("user")) && (
            <div className="grid grid-cols-2 gap-3">
              {applies("database") && (
                <Field label={driver === "redis" ? T.field.databaseRedis : T.field.database}>
                  <TextInput size="sm" {...register("database")} data-field="database" />
                </Field>
              )}
              {applies("user") && (
                <Field label={T.field.user}>
                  <TextInput size="sm" {...register("user")} data-field="user" />
                </Field>
              )}
            </div>
          )}
          {applies("path") && (
            <Field label={T.field.path} description={T.field.pathHint} {...error("path")}>
              <TextInput
                size="sm"
                {...register(
                  "path",
                  requiredIf(T.field.path, (all) => all.driver === "sqlite"),
                )}
                data-field="path"
              />
            </Field>
          )}
          {applies("password") && (
            <div className="flex flex-col gap-1" data-testid="db-conn-password-group">
              <div className="grid grid-cols-2 items-end gap-3">
                <Field label={T.password.label}>
                  <NativeSelect
                    size="sm"
                    {...register("passwordSource")}
                    data-field="passwordSource"
                  >
                    <option value="none">{T.password.source.none}</option>
                    <option value="keychain">{T.password.source.keychain}</option>
                    <option value="env">{T.password.source.env}</option>
                  </NativeSelect>
                </Field>
                {/* 칸은 늘 그려 두고(값이 남게) 키체인일 때만 보인다. */}
                <div hidden={!keychain}>
                  <PasswordInput
                    ref={password}
                    size="sm"
                    name="db-connection-password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!trusted}
                    aria-label={T.password.label}
                    data-testid="db-conn-password"
                    className="w-full"
                  />
                </div>
                {network && passwordSource === "env" && (
                  <Field label={T.password.envVariable} {...error("envVariable")}>
                    <TextInput
                      size="sm"
                      spellCheck={false}
                      {...register(
                        "envVariable",
                        requiredIf(
                          T.password.envVariable,
                          (all) => all.driver !== "sqlite" && all.passwordSource === "env",
                        ),
                      )}
                      data-field="envVariable"
                    />
                  </Field>
                )}
              </div>
              {keychain && (
                <p className={HINT} data-testid="db-conn-password-note">
                  {!trusted ? T.password.untrusted : (note ?? T.password.hint)}
                </p>
              )}
              {network && passwordSource === "env" && <p className={HINT}>{T.password.envHint}</p>}
            </div>
          )}
        </Panel>

        <Panel id="ssh">
          <div data-field="tunnel">
            <Checkbox isSelected={tunnel} onChange={(on) => setValue("tunnel", on)}>
              {T.ssh.use}
            </Checkbox>
          </div>
          {tunnel && (
            <>
              <Field label={T.ssh.host}>
                <NativeSelect
                  size="sm"
                  value={direct ? "" : hostRef}
                  disabled={hostNames.length === 0}
                  data-field="hostPick"
                  onChange={(e) => {
                    directChosen.current = true;
                    if (e.target.value === "") setDirect(true);
                    else {
                      setDirect(false);
                      setValue("hostRef", e.target.value, { shouldDirty: true });
                    }
                  }}
                >
                  <option value="">{T.ssh.direct}</option>
                  {hostNames.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field
                description={
                  hosts.kind === "untrusted"
                    ? T.ssh.untrusted
                    : hosts.kind === "loading"
                      ? T.loading
                      : hostNames.length === 0
                        ? T.ssh.noHosts
                        : T.ssh.pick
                }
                {...error("hostRef")}
              >
                <TextInput
                  size="sm"
                  spellCheck={false}
                  aria-label={T.ssh.directPlaceholder}
                  placeholder={T.ssh.directPlaceholder}
                  readonly={!direct && hostNames.length > 0}
                  {...register(
                    "hostRef",
                    requiredIf(T.ssh.host, (all) => all.driver !== "sqlite" && all.tunnel),
                  )}
                  data-field="hostRef"
                />
              </Field>
            </>
          )}
          <p className={HINT}>{T.ssh.hint}</p>
        </Panel>

        <Panel id="ssl">
          <Field label={T.ssl.mode} description={keepAutomaticSslMode() ? T.ssl.auto : undefined}>
            <NativeSelect
              size="sm"
              {...withChange(register("sslmode"), () => (sslChosen.current = true))}
              data-field="sslmode"
            >
              {sslValues.map((mode) => {
                const refused = accepted !== undefined && !accepted.includes(mode);
                return (
                  <option
                    key={mode}
                    value={mode}
                    disabled={refused}
                    data-unsupported={refused ? "true" : undefined}
                    title={refused ? unsupportedReason(T.ssl, driver, driverName, mode) : undefined}
                  >
                    {mode}
                  </option>
                );
              })}
            </NativeSelect>
          </Field>
          {UNVERIFIED_MODES.has(sslmode) && (
            <p
              data-testid="db-conn-ssl-warning"
              data-warning="unverified"
              className="text-db-insecure"
            >
              {T.ssl.unverified}
            </p>
          )}
          {plaintext && (
            <p
              data-testid="db-conn-ssl-warning"
              data-warning="plaintext"
              className="text-db-insecure"
            >
              {T.ssl.plaintext}
            </p>
          )}
          {accepted !== undefined && sslValues.some((m) => !accepted.includes(m)) && (
            <ul data-testid="db-conn-ssl-unsupported-list" className={HINT}>
              {sslValues
                .filter((m) => !accepted.includes(m))
                .map((m) => (
                  <li key={m} data-mode={m}>
                    {m}: {unsupportedReason(T.ssl, driver, driverName, m)}
                  </li>
                ))}
            </ul>
          )}
          {unsupportedChosen && (
            <p role="alert" data-testid="db-conn-ssl-unsupported" className="text-ui-warning">
              {T.ssl.unsupportedChosen} {unsupportedReason(T.ssl, driver, driverName, sslmode)}
            </p>
          )}
          {(["sslrootcert", "sslcert", "sslkey"] as const).map((key) => (
            <Field
              key={key}
              label={T.ssl[key === "sslrootcert" ? "rootcert" : key === "sslcert" ? "cert" : "key"]}
            >
              <TextInput size="sm" spellCheck={false} {...register(key)} data-field={key} />
            </Field>
          ))}
          <p className={HINT}>{T.ssl.pathHint}</p>
        </Panel>

        <Panel id="options">
          <div data-field="readOnly" title={T.options.readOnlyHint}>
            <Checkbox isSelected={readOnly} onChange={(on) => setValue("readOnly", on)}>
              {T.options.readOnly}
            </Checkbox>
          </div>
          <div data-field="production" title={T.options.productionHint}>
            <Checkbox isSelected={production} onChange={(on) => setValue("production", on)}>
              {T.options.production}
            </Checkbox>
          </div>
          <p className={HINT}>{T.options.productionHint}</p>
          {editing && (
            <RememberedMarks deps={deps} connectionId={entry.id} name={entry.config.name} />
          )}
          <AgentUserFields
            calls={deps.client}
            projectId={deps.projectId}
            worktree={deps.worktree}
            connectionId={editing ? entry.id : undefined}
            config={editing ? (entry.config ?? undefined) : undefined}
          />
          <div className="flex items-end gap-2">
            <Field label={T.options.color} className="flex-1">
              <NativeSelect size="sm" {...register("color")} data-field="color">
                <option value="">{T.options.colorNone}</option>
                {DB_TAG_TOKENS.map((tag) => (
                  <option key={tag} value={tag}>
                    {T.options.colorTag(tag)}
                  </option>
                ))}
                {color !== "" && !(DB_TAG_TOKENS as readonly string[]).includes(color) && (
                  <option value={color}>{color}</option>
                )}
              </NativeSelect>
            </Field>
            <ConnectionMark production={production} readOnly={readOnly} color={color || null} />
          </div>
          <Field label={T.options.connectTimeout} description={T.options.connectTimeoutHint}>
            <TextInput
              size="sm"
              inputMode="numeric"
              {...register("connectTimeout")}
              data-field="connectTimeout"
            />
          </Field>
        </Panel>
      </Tabs>

      <div data-testid="db-conn-location" className="border-t border-ui-border pt-3">
        <Field label={T.location.label} description={T.location.localHint}>
          <RadioGroup
            value={location}
            onChange={(value) => setValue("location", value as ConnectionForm["location"])}
          >
            <Radio value="shared">{T.location.shared(id || "<id>")}</Radio>
            <Radio value="local">{T.location.local(id || "<id>")}</Radio>
          </RadioGroup>
        </Field>
      </div>

      {test && (
        <div
          data-testid="db-conn-test-result"
          data-result={test.kind}
          className="flex flex-col gap-1"
        >
          {test.kind === "running" && <p className={HINT}>{T.button.testing}</p>}
          {test.kind === "ok" && (
            <>
              <p>{test.info.version ? T.test.ok(test.info.version) : T.test.okNoVersion}</p>
              <p className={HINT} data-tls={test.info.tls}>
                {T.test.tls(test.info.tls)} <TlsMark tls={test.info.tls} />
              </p>
            </>
          )}
          {test.kind === "failed" &&
            (dbRefusal(test.error) ? (
              <DbRefusalMessage error={test.error} />
            ) : tlsFailure && network ? (
              <TlsProblemHelp
                failure={tlsFailure}
                T={T.tlsProblem}
                onEdit={showSsl}
                {...(sslmode !== "require" &&
                  accepted?.includes("require") !== false && { onUseRequire: switchToRequire })}
              />
            ) : (
              <Alert color="danger" role="alert">
                {test.text}
              </Alert>
            ))}
        </div>
      )}
      {saveError !== undefined && (
        <Alert color="danger" role="alert" data-testid="db-conn-save-error">
          {typeof saveError === "object" && saveError !== null && "secret" in saveError
            ? T.secretFailed(errorText((saveError as { secret: unknown }).secret))
            : T.saveFailed(errorText(saveError))}
        </Alert>
      )}

      {summary && (
        <Alert color="warn" role="alert" data-testid="db-conn-ssl-summary" data-warning={summary}>
          {summary === "unsupported"
            ? `${T.ssl.unsupportedChosen} ${unsupportedReason(T.ssl, driver, driverName, sslmode)}`
            : summary === "plaintext"
              ? T.ssl.plaintext
              : T.ssl.unverified}
        </Alert>
      )}
      {followed && (
        <p
          data-testid="db-conn-ssl-followed"
          data-from={followed.from}
          data-to={followed.to}
          className={HINT}
        >
          {T.ssl.followed(followed.from, followed.to)}
        </p>
      )}
      {footer &&
        createPortal(
          <>
            <Button
              size="md"
              className="mr-auto"
              disabled={!trusted || test?.kind === "running" || unsupportedChosen}
              data-testid="db-conn-test"
              onClick={() => void runTest()}
            >
              {test?.kind === "running" ? T.button.testing : T.button.test}
            </Button>
            <Button size="md" onClick={onClose}>
              {T.button.cancel}
            </Button>
            <Button
              variant="primary"
              size="md"
              type="submit"
              form={formId}
              disabled={saving || unsupportedChosen}
              data-testid="db-conn-save"
            >
              {saving ? T.button.saving : T.button.save}
            </Button>
          </>,
          footer,
        )}
    </form>
  );
}

/** react-hook-form 의 `onChange` 에 한 가지를 더 끼운다. */
function withChange<N extends string>(
  registered: UseFormRegisterReturn<N>,
  extra: () => void,
): UseFormRegisterReturn<N> {
  return {
    ...registered,
    onChange: (event) => {
      extra();
      return registered.onChange(event);
    },
  };
}

/** 탭 하나의 칸들. 고르지 않은 탭도 남겨 두고(값이 사라지지 않게) 보이지만 않게 한다. */
function Panel({ id, children }: { id: TabId; children: ReactNode }) {
  return (
    <TabPanel id={id} shouldForceMount className="mt-3 data-[inert]:hidden">
      <div data-panel={id} className="flex flex-col gap-3">
        {children}
      </div>
    </TabPanel>
  );
}
