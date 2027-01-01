// 설정 창 「MCP」(10-ui.md S7 · 05-mcp.md 「툴 노출 설정」 의 UI 행 · F10-6, 16-m5-plan M5-15): 프리셋, 등급별 자동 승인, 감사 보관 일수,
// 툴 그룹 토글, 툴 목록(이름 · 설명 · 등급 · 그룹 · 최근 호출 수 · 켜진 까닭)과 검색 · 툴 하나 토글 · 입력 스키마 미리보기, 에이전트
// 등록 문구.
//
// - **편집은 전역 `[mcp]` 만**(결정 M5-D36): 쓰기는 모두 `mcp.settings.set` 이고 Host 가 값을 판정한다 — 화면은 막지 않고 거절의
//   까닭(`McpSettingRefused`)을 번역해 보인다. 프로젝트 설정은 여기서 쓰지 않는다.
// - **판정을 화면에서 다시 하지 않는다**(메인 판정 2026-11-17): 툴의 켜짐과 까닭은 `mcp.tools.list` 의 `enabled` · `rule` · `key`
//   그대로, 프리셋 · 자동 승인 · 그룹 · 보관 일수는 `mcp.settings.get` 이 Host 가 쓰는 값으로 준다.
// - **프로젝트 덮어쓰기 보기**(읽기만): 고른 프로젝트에서의 실제 판정(`mcp.tools.list { projectId }` 의 `enabled` · `rule` · `key`)을
//   툴 줄마다 「이 프로젝트에서: 켜짐/꺼짐 — 까닭」 으로 전역 판정 옆에 나란히 보이고, 두 판정이 다르면 「전역과 다름」 표지를 단다.
//   **전역 토글은 잠그지 않는다**(메인 판정 2026-11-17 — M5-15 리뷰): 전역의 정확한 툴 키는 프로젝트가 그룹 · 프리셋 · glob 으로
//   바꾼 판정에도 닿고(정확한 키가 앞선다), 프로젝트 파일의 정확한 키 · 공유 설정의 좁히기에는 닿지 않는다 — 어느 쪽인지는
//   화면이 추론하지 않고, 고친 뒤 Host 가 다시 낸 「이 프로젝트에서」 줄이 보인다. 그 프로젝트 파일이 `[mcp]` 아래에 적은 값과
//   파일은 `mcp.settings.get { projectId }` 가 준다. 「파일로 열기」 는 Host 가 준 경로만 연다(화면이 조립하지 않는다).
// - 툴 설명은 영어 그대로다(에이전트가 읽는 글 — 결정 M5-D39).
// - **Streamable HTTP**(18-m7-plan M7-25 — 계획 2 의 12번 시나리오): 켜기 · 포트는 `mcp.settings.set`(`httpEnabled` · `httpPort`)이고
//   Host 가 곧바로 맞춰 듣는지 · 포트가 쓰이는 중인지를 돌려준다. 주소는 `http://127.0.0.1:<port>/mcp`(Host 가 준 글). 토큰은 가려
//   두고 [보기] · [복사] 를 누를 때만 `mcp.http.token` 으로 읽는다(화면 상태에 오래 두지 않는다 — 가리면 버린다). 「토큰 새로
//   만들기」 는 한 번 더 묻고 `mcp.http.regenerateToken`. 클라이언트 설정 예는 토큰 자리를 `<token>` 으로 둔다.
// - 에이전트 등록: 「자동 등록」(19-v1-plan V1-23 — `./mcp-clients.tsx`)이 감지한 클라이언트의 설정을 승인을 받아 고치고, 그 아래에
//   직접 할 사람을 위한 등록 문구의 복사가 남는다(결정 M5-D33 의 복사 — 문구의 출처는 아래 `REGISTRATIONS`).

import {
  ERROR_CODE,
  type McpHttpStatus,
  type McpSettingKey,
  type McpSettingRefused,
  type McpSettingsView,
  type McpToolInfo,
  type Project,
  RpcCallError,
  type Tier,
} from "@pitwall/rpc-client";
import {
  Badge,
  Cell,
  Checkbox,
  CheckboxGroup,
  Column,
  NativeSelect,
  Row,
  SettingsRow,
  Switch,
  Table,
  TableBody,
  TableHeader,
  TextInput,
} from "@develma/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";

import { type McpStrings, useMcpStrings } from "../mcp/strings";
import { useHost, useRpcQuery } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";
import { Button } from "../ui/button";
import { SearchInput } from "../ui/inputs";
import { ClientRegistration } from "./mcp-clients";
import type { SettingsNative } from "./native";
import {
  ALERT,
  ApplyButton,
  Block,
  NOTE,
  rowError,
  Section,
  useRowFocus,
  WARNING,
  DIVIDED,
} from "./parts";

type T = McpStrings["settings"];

const PRESETS = ["read-only", "standard", "full"] as const;
/** 자동 승인 칸. `dangerous` 는 없다 — 늘 묻는다(05 「권한 모델」). */
const AUTO_TIERS: readonly Tier[] = ["read", "write", "exec"];

/**
 * 에이전트 클라이언트별 등록 문구(결정 M5-D33 — 직접 할 사람을 위한 복사. 자동 등록은 `./mcp-clients.tsx`). 각 클라이언트의 공식 문서에서 확인한 꼴이다(2026-11-17):
 * - Claude Code: https://code.claude.com/docs/en/mcp — `claude mcp add [options] <name> -- <command> [args...]`, 그 페이지의 stdio
 *   예는 `--transport stdio` 를 적는다(https://code.claude.com/docs/en/mcp-quickstart 는 생략해도 stdio 가 기본이라 적는다 —
 *   명시해 둔다). `--scope user` 는 모든 프로젝트.
 * - Codex: https://developers.openai.com/codex/mcp — `codex mcp add <name> -- <command>`(설정은 `~/.codex/config.toml`).
 * - Cursor: https://cursor.com/docs/mcp — 명령이 없고 `~/.cursor/mcp.json`(전역) · `.cursor/mcp.json`(프로젝트)의 `mcpServers`.
 */
export const REGISTRATIONS = [
  {
    id: "claudeCode",
    text: "claude mcp add --transport stdio --scope user pitwall -- pitwall mcp",
  },
  { id: "codex", text: "codex mcp add pitwall -- pitwall mcp" },
  {
    id: "cursor",
    text: JSON.stringify(
      { mcpServers: { pitwall: { type: "stdio", command: "pitwall", args: ["mcp"] } } },
      null,
      2,
    ),
  },
] as const;

/** 툴을 켜거나 끈 규칙의 글 — `mcp.tools.list` 의 판정 그대로(`rule` · `key`). */
export function ruleText(tool: Pick<McpToolInfo, "rule" | "key">, S: T): string {
  const key = tool.key ?? "";
  switch (tool.rule) {
    case "preset":
      return S.rule.preset(key);
    case "tool":
      return S.rule.tool;
    case "glob":
      return S.rule.glob(key);
    case "group":
      return S.rule.group(key);
    case "shared":
      return S.rule.shared;
  }
}

/** 프로젝트의 판정이 전역 판정과 다른가 — 켜짐 · 규칙 · 키 가운데 하나라도. 표지만 단다(토글은 잠그지 않는다). */
export function differs(global: McpToolInfo, project: McpToolInfo | undefined): boolean {
  return (
    project !== undefined &&
    (project.enabled !== global.enabled ||
      project.rule !== global.rule ||
      project.key !== global.key)
  );
}

/** 검색: 이름 · 그룹 · 설명에 든 글(대소문자 무시). */
export function matches(tool: McpToolInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [tool.name, tool.group, tool.description].some((s) => s.toLowerCase().includes(q));
}

/** `mcp.settings.set` 의 오류 글: 거절의 까닭이면 번역하고, 아니면 Host 의 글. */
export function setErrorText(error: unknown, S: T): string {
  if (error instanceof RpcCallError && error.code === ERROR_CODE.INVALID_PARAMS) {
    const reason = (error.data as Partial<McpSettingRefused> | null | undefined)?.reason;
    if (reason && reason in S.refused) return S.refused[reason];
  }
  return S.failed(error instanceof Error ? error.message : String(error));
}

/** 쓰기 하나: 부르고, 바뀐 것을 다시 읽게 하고, 실패면 글. */
function useSetting() {
  const { client, key } = useHost();
  const queryClient = useQueryClient();
  const S = useMcpStrings().settings;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const save = async (setting: McpSettingKey, name: string | null, value: unknown) => {
    if (!client) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call("mcp.settings.set", {
        key: setting,
        name,
        value: value as never,
      });
      // `config.changed` 도 다시 읽게 하지만(rpc/host.tsx) 그 이벤트를 기다리지 않는다.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "mcp.settings.get") }),
        queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "mcp.tools.list") }),
      ]);
    } catch (e) {
      setError(setErrorText(e, S));
    } finally {
      setBusy(false);
    }
  };
  return { save, error, busy };
}

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span role="alert" className={ALERT}>
      {error}
    </span>
  ) : null;
}

function OpenFile({ path, native }: { path: string; native: SettingsNative }) {
  const S = useMcpStrings().settings;
  const [failed, setFailed] = useState(false);
  if (!native.openFile) return null;
  const open = native.openFile;
  return (
    <>
      <Button
        title={path}
        onClick={() => {
          setFailed(false);
          open(path).catch(() => setFailed(true));
        }}
      >
        {S.openFile}
      </Button>
      {failed && (
        <span role="alert" className={ALERT}>
          {S.openFailed(path)}
        </span>
      )}
    </>
  );
}

interface McpPartProps {
  native: SettingsNative;
  title: string;
  /** 고른 프로젝트(빈 글이면 안 골랐다). 두 절이 함께 본다 — 창이 쥔다. */
  projectId: string;
  onProject(id: string): void;
}

function useMcpView(projectId: string) {
  // 전역 값과 고른 프로젝트의 값을 따로 읽는다 — 프로젝트를 바꾸는 사이에도 전역 칸은 그대로 남는다(다시 그려지지 않는다).
  // 프로젝트가 없으면 두 쿼리는 같은 키라 한 번만 부른다.
  const settings = useRpcQuery("mcp.settings.get", { projectId: null }, { retry: false });
  const ofProject = useRpcQuery(
    "mcp.settings.get",
    { projectId: projectId || null },
    { retry: false },
  );
  const view = settings.data && {
    ...settings.data,
    project:
      projectId && ofProject.data?.project?.projectId === projectId ? ofProject.data.project : null,
  };
  return { view, failure: settings.error ?? ofProject.error };
}

/** 읽는 중 · 읽지 못한 까닭 · 파일의 경고. 보일 것이 없으면 그리지 않는다. */
function McpState({
  view,
  failure,
  warnings = [],
}: {
  view: McpSettingsView | undefined;
  failure: unknown;
  warnings?: McpSettingsView["warnings"];
}) {
  const S = useMcpStrings().settings;
  if (view && !failure && warnings.length === 0) return null;
  return (
    <Block>
      {!view && !failure && <span className={NOTE}>{S.loading}</span>}
      {failure ? (
        <span role="alert" className={ALERT}>
          {S.failed(failure instanceof Error ? failure.message : String(failure))}
        </span>
      ) : null}
      {warnings.map((w) => (
        <span key={w} data-warning="" className={WARNING}>
          {S.warning(w)}
        </span>
      ))}
    </Block>
  );
}

/** 「권한과 툴」: 무엇을 열어 두고 무엇을 묻지 않는가. `children` 은 툴 목록 앞에 잇는 설정 키의 줄이다. */
export function McpToolsSection({
  native,
  title,
  projectId,
  onProject,
  children,
}: McpPartProps & { children?: ReactNode }) {
  const { view, failure } = useMcpView(projectId);
  const tools = useRpcQuery("mcp.tools.list", {}, { retry: false });
  return (
    <Section id="settings-mcp" title={title}>
      <McpState view={view} failure={failure ?? tools.error} warnings={view?.warnings} />
      {view && (
        <>
          <PresetRow view={view} />
          <AutoApproveRow view={view} />
          <RetentionRow view={view} />
          {children}
          <ProjectPicker projectId={projectId} onChange={onProject}>
            <ProjectOverrides projectId={projectId} view={view} native={native} />
          </ProjectPicker>
          <GroupsRow view={view} />
        </>
      )}
      {tools.data &&
        (projectId ? (
          <ProjectTools projectId={projectId} global={tools.data} />
        ) : (
          <ToolList global={tools.data} project={undefined} />
        ))}
    </Section>
  );
}

/** 「에이전트 연결」: 에이전트에 Pitwall 을 등록하는 길과, 주소로 붙는 에이전트가 쓰는 HTTP. */
export function McpConnectSection({ native, title, projectId, onProject }: McpPartProps) {
  const { view, failure } = useMcpView(projectId);
  return (
    <Section id="settings-mcp-connect" title={title}>
      <McpState view={view} failure={failure} />
      <ProjectPicker connect projectId={projectId} onChange={onProject} />
      <ClientRegistration projectId={projectId} />
      {view?.http && <HttpRow http={view.http} native={native} />}
      <Registration native={native} />
    </Section>
  );
}

/**
 * 그 프로젝트가 `[mcp]` 아래에 적은 키의 값과 파일(`groups.db` 처럼 점으로 이은 키). 같은 키를 여러 파일이 적었으면 병합에서
 * 이기는 마지막 것(Host 가 공유 → 개인 차례로 준다)을 보인다.
 */
function overrideOf(view: McpSettingsView, key: string) {
  return view.project?.overrides.filter((o) => o.key === key).at(-1);
}

function OverrideNote({ view, settingKey }: { view: McpSettingsView; settingKey: string }) {
  const S = useMcpStrings().settings;
  const o = overrideOf(view, settingKey);
  if (!o) return null;
  return (
    <span data-override={settingKey} className={NOTE}>
      {S.projectSets}: {JSON.stringify(o.value)} {S.overrideFrom(S.file[o.file])}
    </span>
  );
}

function PresetRow({ view }: { view: McpSettingsView }) {
  const S = useMcpStrings().settings;
  const { save, error, busy } = useSetting();
  return (
    <div data-setting="preset" data-find="mcp.preset">
      <SettingsRow
        label={S.preset}
        description={<OverrideNote view={view} settingKey="preset" />}
        error={rowError(error)}
      >
        <NativeSelect
          size="sm"
          value={view.preset}
          disabled={busy}
          onChange={(e) => void save("preset", null, e.target.value)}
        >
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {S.presets[p]}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>
    </div>
  );
}

function AutoApproveRow({ view }: { view: McpSettingsView }) {
  const S = useMcpStrings().settings;
  const tier = useMcpStrings().approval.tier;
  const { save, error, busy } = useSetting();
  return (
    <div data-setting="autoApprove">
      <SettingsRow
        label={S.autoApprove}
        description={
          <>
            {S.autoApproveNote}
            <OverrideNote view={view} settingKey="auto_approve" />
            {view.project && (
              <div data-project-auto-approve="">
                {S.projectAutoApprove}:{" "}
                {view.project.autoApprove.length > 0
                  ? view.project.autoApprove.map((t) => tier[t]).join(", ")
                  : S.projectAutoApproveNone}
              </div>
            )}
          </>
        }
        error={rowError(error)}
      >
        <CheckboxGroup
          orientation="horizontal"
          isDisabled={busy}
          // 이 화면이 모르는 등급이 파일에 있어도 지우지 않는다.
          value={view.autoApprove}
          onChange={(next) => void save("autoApprove", null, next)}
        >
          {AUTO_TIERS.map((t) => (
            <Checkbox key={t} value={t}>
              {tier[t]}
            </Checkbox>
          ))}
        </CheckboxGroup>
      </SettingsRow>
    </div>
  );
}

function RetentionRow({ view }: { view: McpSettingsView }) {
  const S = useMcpStrings().settings;
  const { save, error, busy } = useSetting();
  const { rowRef, keepFocus } = useRowFocus();
  const [text, setText] = useState(String(view.retentionDays));
  const [seen, setSeen] = useState(view.retentionDays);
  // Host 가 돌려준 값이 바뀌면(저장 · 기본값으로 · 파일을 손으로 고침) 칸을 그 값으로 둔다.
  if (seen !== view.retentionDays) {
    setSeen(view.retentionDays);
    setText(String(view.retentionDays));
  }
  return (
    <div ref={rowRef} data-setting="retentionDays" data-find="mcp.audit.retention_days">
      <SettingsRow
        label={S.retention}
        description={S.retentionHint(view.maxRetentionDays, view.defaultRetentionDays)}
        error={rowError(error)}
      >
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = text.trim();
            const n = Number(trimmed);
            void keepFocus(
              save("retentionDays", null, trimmed !== "" && Number.isFinite(n) ? n : trimmed),
            );
          }}
        >
          <TextInput
            size="sm"
            value={text}
            inputMode="numeric"
            onChange={(e) => setText(e.target.value)}
            suffix={S.retentionUnit}
            className="w-24"
          />
          <ApplyButton changed={text !== String(view.retentionDays)} busy={busy}>
            {S.apply}
          </ApplyButton>
          <Button disabled={busy} onClick={() => void save("retentionDays", null, null)}>
            {S.reset}
          </Button>
        </form>
      </SettingsRow>
    </div>
  );
}

/** HTTP 클라이언트 설정 예(토큰 자리는 `<token>`). Claude Code: https://code.claude.com/docs/en/mcp 의 `--transport http` ·
 * `--header`. Cursor: https://cursor.com/docs/mcp 의 `url` · `headers`. */
export function httpClients(url: string) {
  return [
    {
      id: "claudeCode",
      text: `claude mcp add --transport http --scope user pitwall ${url} --header "Authorization: Bearer <token>"`,
    },
    {
      id: "cursor",
      text: JSON.stringify(
        { mcpServers: { pitwall: { url, headers: { Authorization: "Bearer <token>" } } } },
        null,
        2,
      ),
    },
  ] as const;
}

const MASK = "••••••••••••••••";

function HttpRow({ http, native }: { http: McpHttpStatus; native: SettingsNative }) {
  const S = useMcpStrings().settings;
  const H = S.http;
  const { client } = useHost();
  const { save, error, busy } = useSetting();
  const { rowRef, keepFocus } = useRowFocus();
  const [port, setPort] = useState(http.port === null ? "" : String(http.port));
  const [seenPort, setSeenPort] = useState(http.port);
  if (seenPort !== http.port) {
    setSeenPort(http.port);
    setPort(http.port === null ? "" : String(http.port));
  }
  const [shown, setShown] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<
    { kind: "copied" | "regenerated" } | { kind: "failed"; error: string }
  >();
  const fail = (e: unknown) =>
    setNote({ kind: "failed", error: e instanceof Error ? e.message : String(e) });
  const readToken = async (): Promise<string | null> => {
    if (!client) return null;
    const view = await client.call("mcp.http.token", null);
    return view.token;
  };
  return (
    <div data-setting="http" data-find-rows="" className={DIVIDED}>
      <div data-http-enabled="">
        <SettingsRow label={H.title} description={H.intro}>
          <Switch
            isDisabled={busy}
            disabledMode="aria"
            isSelected={http.enabled}
            onChange={(on) => void save("httpEnabled", null, on)}
          >
            {H.enabled}
          </Switch>
        </SettingsRow>
      </div>
      <div ref={rowRef}>
        <SettingsRow
          label={H.port}
          description={
            <span data-http-state="" className={http.problem ? ALERT : undefined}>
              {!http.enabled ? H.off : http.problem ? H.problem[http.problem] : H.listening}
            </span>
          }
          error={rowError(error)}
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = port.trim();
              const n = Number(trimmed);
              void keepFocus(
                save("httpPort", null, trimmed !== "" && Number.isFinite(n) ? n : trimmed),
              );
            }}
          >
            <TextInput
              size="sm"
              value={port}
              inputMode="numeric"
              onChange={(e) => setPort(e.target.value)}
              className="w-24"
            />
            <ApplyButton
              changed={port !== (http.port === null ? "" : String(http.port))}
              busy={busy}
            >
              {S.apply}
            </ApplyButton>
            <Button disabled={busy} onClick={() => void save("httpPort", null, null)}>
              {S.reset}
            </Button>
          </form>
        </SettingsRow>
      </div>
      <Block>
        {http.url && <CopyRow id="httpAddress" label={H.address} text={http.url} native={native} />}
        <div data-http-token="" className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-56 shrink-0">{H.token}</span>
            <code
              data-token-value=""
              className="flex-1 rounded-sm border border-ui-border px-1.5 py-0.5 font-mono text-ui-sm break-all"
            >
              {shown ?? MASK}
            </code>
            <Button
              onClick={() => {
                if (shown !== null) {
                  setShown(null);
                  return;
                }
                setNote(undefined);
                readToken().then((t) => setShown(t ?? H.tokenNone), fail);
              }}
            >
              {shown !== null ? H.hide : H.show}
            </Button>
            <Button
              onClick={() => {
                setNote(undefined);
                readToken()
                  .then(async (t) => {
                    if (t === null) {
                      setShown(H.tokenNone);
                      return;
                    }
                    await native.copyText(t);
                    setNote({ kind: "copied" });
                  })
                  .catch(fail);
              }}
            >
              {S.copy}
            </Button>
            {!confirming && <Button onClick={() => setConfirming(true)}>{H.regenerate}</Button>}
          </div>
          <span className={NOTE}>{H.tokenNote(http.tokenFile)}</span>
          {confirming && (
            <div data-http-regenerate="" className="flex flex-wrap items-center gap-2">
              <span role="alert" className={WARNING}>
                {H.regenerateConfirm}
              </span>
              <Button
                data-confirm=""
                onClick={() => {
                  setConfirming(false);
                  setNote(undefined);
                  if (!client) return;
                  client.call("mcp.http.regenerateToken", null).then(() => {
                    // 보이던 옛 토큰은 버린다 — 새 토큰은 [보기] 로 다시 읽는다.
                    setShown(null);
                    setNote({ kind: "regenerated" });
                  }, fail);
                }}
              >
                {H.regenerateYes}
              </Button>
              <Button onClick={() => setConfirming(false)}>{H.cancel}</Button>
            </div>
          )}
          {note?.kind === "copied" && (
            <span role="status" className={NOTE}>
              {S.copied}
            </span>
          )}
          {note?.kind === "regenerated" && (
            <span role="status" className={NOTE}>
              {H.regenerated}
            </span>
          )}
          {note?.kind === "failed" && (
            <span role="alert" className={ALERT}>
              {H.tokenFailed(note.error)}
            </span>
          )}
        </div>
        {http.url && (
          <div data-http-clients="" className="flex flex-col gap-1">
            <span>{H.clients}</span>
            <span className={NOTE}>{H.clientsNote}</span>
            {httpClients(http.url).map((c) => (
              <CopyRow
                key={c.id}
                id={`http-${c.id}`}
                label={S.registerClient[c.id]}
                text={c.text}
                native={native}
              />
            ))}
          </div>
        )}
      </Block>
    </div>
  );
}

/** `connect` 면 에이전트를 등록할 프로젝트, 아니면 설정을 견줄 프로젝트를 고른다. */
function ProjectPicker({
  connect = false,
  projectId,
  onChange,
  children,
}: {
  connect?: boolean;
  projectId: string;
  onChange(id: string): void;
  /** 고른 프로젝트에 대해 그 줄에 이어 보일 것. */
  children?: ReactNode;
}) {
  const S = useMcpStrings().settings;
  const projects = useRpcQuery("project.list", null);
  return (
    <div data-setting={connect ? "connectProject" : "project"}>
      <SettingsRow label={connect ? S.connectProject : S.project}>
        <NativeSelect
          size="sm"
          value={projectId}
          onChange={(e) => onChange(e.target.value)}
          className="w-64"
        >
          <option value="">{S.projectNone}</option>
          {(projects.data ?? []).map((p: Project) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>
      {children}
    </div>
  );
}

/** 고른 프로젝트의 설정 파일과 그 파일이 덮은 값(읽기만). */
function ProjectOverrides({
  projectId,
  view,
  native,
}: {
  projectId: string;
  view: McpSettingsView;
  native: SettingsNative;
}) {
  const S = useMcpStrings().settings;
  const project = view.project;
  if (!project || project.projectId !== projectId) return null;
  return (
    <div data-project-overrides="" className="flex flex-col gap-1 px-3 pb-2">
      <span data-project-note="" className={NOTE}>
        {S.projectNote}
      </span>
      <span className={NOTE}>{S.projectFiles}</span>
      {project.files.map((f) => (
        <div key={f.path} data-file={f.kind} className="flex items-center gap-2">
          <span>{S.file[f.kind]}</span>
          {f.exists ? (
            <OpenFile path={f.path} native={native} />
          ) : (
            <span className={NOTE}>{S.fileMissing}</span>
          )}
        </div>
      ))}
      <span className={NOTE}>{S.projectOverrides}</span>
      {project.overrides.length === 0 ? (
        <span className={NOTE}>{S.projectNoOverrides}</span>
      ) : (
        <ul className="font-mono text-ui-sm">
          {project.overrides.map((o) => (
            <li key={`${o.file}:${o.key}`} data-override-key={o.key}>
              {o.key} = {JSON.stringify(o.value)}{" "}
              <span className={NOTE}>{S.overrideFrom(S.file[o.file])}</span>
            </li>
          ))}
        </ul>
      )}
      {project.warnings.map((w) => (
        <span key={w} data-warning="" className={WARNING}>
          {S.warning(w)}
        </span>
      ))}
    </div>
  );
}

function GroupsRow({ view }: { view: McpSettingsView }) {
  const S = useMcpStrings().settings;
  const { save, error, busy } = useSetting();
  return (
    <Block data-setting="groups">
      <span>{S.groups}</span>
      <div className="grid grid-cols-[max-content_max-content_1fr] items-center gap-x-3 gap-y-1">
        {view.groups.map((g) => (
          <div key={g.group} data-group={g.group} className="contents">
            <label htmlFor={`mcp-group-${g.group}`} className="font-mono">
              {g.group}
            </label>
            <NativeSelect
              size="sm"
              id={`mcp-group-${g.group}`}
              value={g.enabled === null ? "default" : g.enabled ? "on" : "off"}
              disabled={busy}
              onChange={(e) =>
                void save(
                  "group",
                  g.group,
                  e.target.value === "default" ? null : e.target.value === "on",
                )
              }
            >
              <option value="default">{S.group.default}</option>
              <option value="on">{S.group.on}</option>
              <option value="off">{S.group.off}</option>
            </NativeSelect>
            <div>
              <OverrideNote view={view} settingKey={`groups.${g.group}`} />
            </div>
          </div>
        ))}
      </div>
      <ErrorLine error={error} />
    </Block>
  );
}

function ProjectTools({ projectId, global }: { projectId: string; global: McpToolInfo[] }) {
  const project = useRpcQuery("mcp.tools.list", { projectId }, { retry: false });
  return <ToolList global={global} project={project.data} />;
}

function ToolList({
  global,
  project,
}: {
  global: McpToolInfo[];
  /** 고른 프로젝트의 판정(이름 → 판정). 없으면 프로젝트를 고르지 않았거나 아직 읽는 중이다. */
  project: McpToolInfo[] | undefined;
}) {
  const S = useMcpStrings().settings;
  const tier = useMcpStrings().approval.tier;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string>();
  const { save, error, busy } = useSetting();
  const byName = useMemo(() => new Map(project?.map((t) => [t.name, t])), [project]);
  const shown = useMemo(
    () =>
      global
        .filter((t) => matches(t, query))
        .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name)),
    [global, query],
  );
  return (
    <Block data-setting="tools">
      <div className="flex items-center gap-3">
        <span>{S.tools}</span>
        <SearchInput
          size="sm"
          aria-label={S.search}
          placeholder={S.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-56"
        />
        <span className={NOTE}>{S.toolsCount(shown.length)}</span>
      </div>
      <ErrorLine error={error} />
      {shown.length === 0 ? (
        <span className={NOTE}>{S.noTools}</span>
      ) : (
        <Table aria-label={S.tools} verticalAlign="top" narrow="stack">
          <TableHeader>
            <Column>{S.column.on}</Column>
            <Column isRowHeader>{S.column.name}</Column>
            <Column>{S.column.tier}</Column>
            <Column>{S.column.group}</Column>
            <Column align="end">{S.column.calls}</Column>
            <Column>{S.column.why}</Column>
          </TableHeader>
          <TableBody>
            {shown.map((tool) => (
              <ToolRow
                key={tool.name}
                tool={tool}
                theirs={byName.get(tool.name)}
                tierText={tier[tool.tier]}
                busy={busy}
                open={open === tool.name}
                onOpen={() => setOpen(open === tool.name ? undefined : tool.name)}
                onToggle={(on) => void save("tool", tool.name, on)}
                onReset={() => void save("tool", tool.name, null)}
              />
            ))}
          </TableBody>
        </Table>
      )}
    </Block>
  );
}

function ToolRow({
  tool,
  theirs,
  tierText,
  busy,
  open,
  onOpen,
  onToggle,
  onReset,
}: {
  tool: McpToolInfo;
  /** 고른 프로젝트에서의 판정(프로젝트를 고르지 않았거나 아직 읽는 중이면 없다). 토글은 잠그지 않는다. */
  theirs: McpToolInfo | undefined;
  tierText: string;
  busy: boolean;
  open: boolean;
  onOpen(): void;
  onToggle(on: boolean): void;
  onReset(): void;
}) {
  const S = useMcpStrings().settings;
  const different = differs(tool, theirs);
  return (
    <Row id={tool.name}>
      <Cell>
        <Checkbox
          aria-label={tool.name}
          isSelected={tool.enabled}
          isDisabled={busy}
          onChange={onToggle}
        />
      </Cell>
      <Cell wide>
        <div data-tool={tool.name} data-differs={different ? "" : undefined} className="font-mono">
          {tool.name}
        </div>
        <div className={NOTE}>{tool.description}</div>
        <Button variant="ghost" aria-expanded={open} className="-ml-2" onClick={onOpen}>
          {open ? S.schemaHide : S.schemaShow}
        </Button>
        {open && (
          <pre
            data-schema={tool.name}
            className="max-h-64 overflow-auto rounded-sm border border-ui-border p-2 font-mono text-ui-sm"
          >
            {JSON.stringify(tool.inputSchema, null, 2)}
          </pre>
        )}
      </Cell>
      <Cell nowrap>{tierText}</Cell>
      <Cell>
        <span className="font-mono">{tool.group}</span>
      </Cell>
      <Cell align="end">{tool.recentCalls}</Cell>
      <Cell>
        <div data-why="">{ruleText(tool, S)}</div>
        {tool.rule === "tool" && (
          <Button disabled={busy} onClick={onReset}>
            {S.reset}
          </Button>
        )}
        {theirs && (
          <div data-project-verdict="" className={different ? WARNING : NOTE}>
            {different && <Badge className="mr-1.5">{S.differsBadge}</Badge>}
            {S.inProject(theirs.enabled ? S.stateOn : S.stateOff, ruleText(theirs, S))}
          </div>
        )}
      </Cell>
    </Row>
  );
}

function Registration({ native }: { native: SettingsNative }) {
  const S = useMcpStrings().settings;
  return (
    <Block data-setting="register">
      <span>{S.register}</span>
      <span className={NOTE}>{S.registerIntro}</span>
      {REGISTRATIONS.map((r) => (
        <CopyRow
          key={r.id}
          id={r.id}
          label={S.registerClient[r.id]}
          text={r.text}
          native={native}
        />
      ))}
    </Block>
  );
}

function CopyRow({
  id,
  label,
  text,
  native,
}: {
  id: string;
  label: string;
  text: string;
  native: SettingsNative;
}) {
  const S = useMcpStrings().settings;
  const [state, setState] = useState<
    { kind: "idle" | "copied" } | { kind: "failed"; error: string }
  >({ kind: "idle" });
  return (
    <div data-register={id} className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <span className="w-56 shrink-0">{label}</span>
        <code className="flex-1 rounded-sm border border-ui-border px-1.5 py-0.5 font-mono text-ui-sm whitespace-pre-wrap">
          {text}
        </code>
        <Button
          onClick={() =>
            native.copyText(text).then(
              () => setState({ kind: "copied" }),
              (e: unknown) =>
                setState({ kind: "failed", error: e instanceof Error ? e.message : String(e) }),
            )
          }
        >
          {S.copy}
        </Button>
      </div>
      {state.kind === "copied" && (
        <span role="status" className={NOTE}>
          {S.copied}
        </span>
      )}
      {state.kind === "failed" && (
        <span role="alert" className={ALERT}>
          {S.copyFailed(state.error)}
        </span>
      )}
    </div>
  );
}
