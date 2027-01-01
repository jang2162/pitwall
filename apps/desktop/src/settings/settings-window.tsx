// 설정 창(19-v1-plan V1-21 — F11-6, 10-ui 「S7. 설정」): 왼쪽에 검색과 메뉴(panes.ts), 오른쪽에 고른 묶음.
//
// - **묶음은 모두 그려 두고 고른 것만 보인다.** 메뉴를 오가도 저장하지 않은 입력과 펼친 것이 남는다. 「프로젝트별 설정」 만 볼 때
//   그린다 — 프로젝트를 고르기 전에는 보일 것이 없고, 고른 프로젝트 · 레이어는 창이 쥔다.
// - **검색**은 모든 묶음에서 맞는 줄만 남긴다(find.ts). 프로젝트를 골라 두었으면 그 프로젝트의 설정도 이름을 달고 함께 나온다 — 같은 키가
//   전역과 프로젝트에 둘 다 있다.
// - 묶음은 기능별 절(git · run · db · tools · mcp · sync · orca)과, 그 절들이 맡지 않는 키(`config.keys` 의 전역 · 둘 다 범위 —
//   `SECTION_KEYS` 를 뺀 것)의 일반 편집기(key-table.tsx)로 이룬다. 어느 키가 어느 묶음인지는 `paneOfKey` 가 정한다.
// - **프로젝트별 설정**: 프로젝트를 고르고 쓸 레이어 — 공유(`.pitwall/project.toml`, 커밋된다) · 개인(`project.local.toml`, 개인 전용
//   프로젝트면 `$CONFIG/projects/<slug>/project.toml`) — 를 고른다. 키는 표의 프로젝트 · 둘 다 범위 전부. 값 · 레이어는
//   `config.values { projectId }`, 쓰기는 `config.set { scope: 고른 레이어, projectId }`.
// - 「파일 열기」 는 경로가 아니라 자리(범위 · 프로젝트)를 `open_settings_file` 에 보낸다 — 열 파일은 Host 가 `config.set` 과 같은
//   자리 판정(저장소 안 링크는 거절)으로 정한다. 보이는 경로는 `config.values` 의 `targets`. 전역 파일의 것은 메뉴 아래의 「설정 파일 열기」 하나다.
// - 판정(누가 · 어느 키를 · 어느 자리에)은 Host 의 `config.set` · `config.values` 가 한다(03 「설정 키 표」 · 05 「전송 방식」). 화면은
//   거절의 까닭을 보일 뿐 막지 않는다.

import type { ConfigScope, ConfigValues, Project, SettingKeyInfo } from "@pitwall/rpc-client";
import {
  NativeSelect,
  Radio,
  RadioGroup,
  SettingsRow,
  Sidebar,
  SidebarItem,
  SidebarNav,
} from "@develma/ui";
import {
  CircleArrowUp,
  Database,
  FolderCog,
  GitBranch,
  type LucideIcon,
  Palette,
  Play,
  Plug,
  RefreshCw,
  ShieldCheck,
  SquareTerminal,
  Terminal,
  Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { DENSITY_KEY, densityOf } from "../density/density";
import { useI18n } from "../i18n/i18n-provider";
import { selectedLanguage } from "../i18n/localization";
import { useRpcQuery } from "../rpc/host";
import { RunSettingsSection } from "../run/run-settings-section";
import { ThemeSwitcher } from "../theme/theme-switcher";
import { ToolsSection } from "../tools/tools-section";
import { Button } from "../ui/button";
import { SearchInput } from "../ui/inputs";
import { onSettingsAsk, type SettingsAsk, takeSettingsAsk } from "./ask";
import type { SettingsNative } from "./native";
import { DbSection } from "./db-section";
import { useFindSettings } from "./find";
import { GitSection } from "./git-section";
import { KeyTable, useWrite } from "./key-table";
import { McpConnectSection, McpToolsSection } from "./mcp-section";
import { OrcaSection } from "./orca-section";
import { PANE_GROUPS, type PaneId, paneOfKey } from "./panes";
import { useSettingsStrings } from "./strings";
import { ALERT, Block, NOTE, rowError, Section, WARNING } from "./parts";
import { SyncSection } from "./sync-section";

/**
 * 기능별 절이 맡는 키 — 일반 편집기에 다시 그리지 않는다(`*` 는 한 마디). 언어(LanguageSelect), DB(db-section — `[db]`
 * 여섯), 실행(run-settings-section — 기록 저장 둘), MCP(mcp-section — 전역 `[mcp]` 의 프리셋 · 자동 승인 · 그룹 · 툴 · 감사 보관 · HTTP).
 */
export const SECTION_KEYS: readonly string[] = [
  "ui.language",
  DENSITY_KEY,
  "db.grid_max_rows",
  "db.grid_max_bytes",
  "db.cell_max_bytes",
  "db.redis_response_timeout",
  "db.redis_key_separator",
  "db.connect_timeout",
  "run.history.enabled",
  "run.history.logs",
  "mcp.preset",
  "mcp.auto_approve",
  "mcp.groups.*",
  "mcp.tools.*",
  "mcp.audit.retention_days",
  "mcp.http.enabled",
  "mcp.http.port",
];

type Scope = "global" | "project";

/** 「프로젝트별 설정」 에서 고른 프로젝트(빈 글이면 안 골랐다)와 쓸 레이어. */
interface ProjectPick {
  projectId: string;
  layer: "shared" | "personal";
}

const ICONS: Readonly<Record<PaneId, LucideIcon>> = {
  look: Palette,
  editor: SquareTerminal,
  update: CircleArrowUp,
  git: GitBranch,
  run: Play,
  db: Database,
  tools: Wrench,
  agentTools: ShieldCheck,
  agentConnect: Plug,
  sync: RefreshCw,
  cli: Terminal,
  project: FolderCog,
};

export function SettingsWindow({ native }: { native: SettingsNative }) {
  const S = useSettingsStrings();
  const [pane, setPane] = useState<PaneId>("look");
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState<ProjectPick>({ projectId: "", layer: "shared" });
  // 에이전트의 두 묶음이 함께 보는 프로젝트. 한쪽에서 고르면 다른 쪽도 그 프로젝트다.
  const [agentProject, setAgentProject] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== "";
  const found = useFindSettings(body, query);
  // 다른 창의 통합 검색에서 고른 설정.
  useEffect(() => {
    const show = ({ pane, find }: SettingsAsk) => {
      setPane(pane);
      setQuery(find);
    };
    const waiting = takeSettingsAsk();
    if (waiting) show(waiting);
    return onSettingsAsk(show);
  }, []);
  // 앞 묶음에서 굴린 자리에서 시작하지 않는다.
  useLayoutEffect(() => {
    body.current?.scrollTo?.({ top: 0 });
  }, [pane, searching]);

  const contents: Readonly<Record<PaneId, ReactNode>> = {
    look: (
      <>
        <Section id="settings-appearance" title={S.panes.look}>
          <SettingsRow label={S.appearance.theme}>
            <ThemeSwitcher />
          </SettingsRow>
          <DensitySelect />
          <LanguageSelect />
        </Section>
        <GlobalKeys of={undefined} id="settings-other" title={S.keys.other} />
      </>
    ),
    editor: <GlobalKeys of="editor" id="settings-editor" title={S.panes.editor} />,
    update: (
      <>
        <Section id="settings-update" title={S.panes.update}>
          <VersionRow native={native} />
          <GlobalKeyRows of="update" under="update" />
        </Section>
        <GlobalKeys
          of="update"
          under="diagnostics"
          id="settings-diagnostics"
          title={S.diagnosticsTitle}
        />
      </>
    ),
    git: (
      <GitSection>
        <GlobalKeyRows of="git" />
      </GitSection>
    ),
    run: <RunSettingsSection />,
    db: (
      <DbSection>
        <GlobalKeyRows of="db" />
      </DbSection>
    ),
    tools: (
      <>
        <ToolsSection />
        <GlobalKeys of="tools" id="settings-servers" title={S.serversTitle} />
      </>
    ),
    agentTools: (
      <McpToolsSection
        native={native}
        title={S.panes.agentTools}
        projectId={agentProject}
        onProject={setAgentProject}
      >
        <GlobalKeyRows of="agentTools" />
      </McpToolsSection>
    ),
    agentConnect: (
      <McpConnectSection
        native={native}
        title={S.agentConnectTitle}
        projectId={agentProject}
        onProject={setAgentProject}
      />
    ),
    sync: <SyncSection />,
    cli: <OrcaSection native={native} />,
    project:
      pane === "project" || (searching && pick.projectId !== "") ? (
        <ProjectKeys native={native} named={searching} pick={pick} onPick={setPick} />
      ) : null,
  };

  return (
    <main className="flex min-h-0 flex-1">
      <Sidebar className="w-[208px] flex-none">
        <div className="p-2">
          <SearchInput
            size="sm"
            aria-label={S.keys.search}
            placeholder={S.keys.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full"
          />
        </div>
        <SidebarNav aria-label={S.nav}>
          {PANE_GROUPS.map((group) => (
            <li key={group.id} className="pb-2">
              <div
                id={`settings-group-${group.id}`}
                className="px-2 pt-1 pb-0.5 text-ui-sm text-ui-muted-foreground"
              >
                {S.groups[group.id]}
              </div>
              <ul aria-labelledby={`settings-group-${group.id}`}>
                {group.panes.map((id) => {
                  const Icon = ICONS[id];
                  return (
                    <SidebarItem
                      key={id}
                      data-settings-nav={id}
                      isActive={!searching && pane === id}
                      icon={<Icon size={14} />}
                      onPress={() => {
                        setQuery("");
                        setPane(id);
                      }}
                    >
                      {S.panes[id]}
                    </SidebarItem>
                  );
                })}
              </ul>
            </li>
          ))}
        </SidebarNav>
        <GlobalFile native={native} />
      </Sidebar>
      {/* `relative` 를 떼지 않는다 — ui 의 체크 · 스위치가 숨겨 둔 입력이 창 기준으로 놓여 문서가 늘어나고, 그 입력에 포커스가 갈 때
          제목 줄까지 창 전체가 밀린다. */}
      <div ref={body} className="relative min-w-0 flex-1 overflow-y-auto px-6 py-4">
        {!found && (
          <p role="status" className={NOTE}>
            {S.keys.none}
          </p>
        )}
        <div className="flex flex-col gap-6">
          {PANE_GROUPS.flatMap((g) => g.panes).map((id) => (
            <div
              key={id}
              data-settings-pane={id}
              data-find={`${S.panes[id]} ${S.find[id]}`}
              hidden={!searching && pane !== id}
              // 도구 표는 일곱 칸이라 더 넓다. 760px 에서는 영어의 단추가 잘린다.
              className={`mx-auto w-full ${id === "tools" ? "max-w-[920px]" : "max-w-[760px]"}`}
            >
              <div className="flex flex-col gap-6">{contents[id]}</div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

/** 앱의 버전(창의 Host 는 그 앱이다)과 「업데이트 확인」. */
function VersionRow({ native }: { native: SettingsNative }) {
  const S = useSettingsStrings();
  const info = useRpcQuery("host.info", null);
  const [asked, setAsked] = useState(false);
  // 메뉴로 시작한 확인도 여기서 안다.
  const [checking, setChecking] = useState(false);
  useEffect(() => native.onUpdateChecking?.(setChecking), [native]);
  const [error, setError] = useState<string>();
  const check = native.checkForUpdates;
  return (
    <SettingsRow
      label={S.version}
      description={<span data-app-version="">{info.data?.version}</span>}
      error={rowError(error)}
    >
      {check && (
        <Button
          data-check-updates=""
          disabled={asked || checking}
          onClick={() => {
            setAsked(true);
            setError(undefined);
            check()
              .catch((e: unknown) =>
                setError(S.checkFailed(e instanceof Error ? e.message : String(e))),
              )
              .finally(() => setAsked(false));
          }}
        >
          {asked || checking ? S.checking : S.checkUpdates}
        </Button>
      )}
    </SettingsRow>
  );
}

/** `pattern`(점 마디, `*` 는 한 마디)이 표의 키 `key` 와 같은 줄을 가리키는가. */
function sameRow(pattern: string, key: string): boolean {
  const a = pattern.split(".");
  const b = key.split(".");
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

function inScope(def: SettingKeyInfo, scope: Scope): boolean {
  return def.scope === "both" || def.scope === scope;
}

function Failure({ error }: { error: unknown }) {
  const S = useSettingsStrings().keys;
  return (
    <span role="alert" className={ALERT}>
      {S.failed(error instanceof Error ? error.message : String(error))}
    </span>
  );
}

/** 그 묶음(`undefined` 면 어느 묶음에도 없는 것)의 전역 키. `under` 면 첫 마디가 그것인 것만. */
function useGlobalKeys(of: PaneId | undefined, under?: string) {
  const keys = useRpcQuery("config.keys", null, { retry: false });
  const values = useRpcQuery("config.values", { projectId: null }, { retry: false });
  return {
    rows: (keys.data ?? []).filter(
      (def) =>
        inScope(def, "global") &&
        paneOfKey(def.key) === of &&
        (under === undefined || def.key.startsWith(`${under}.`)) &&
        !SECTION_KEYS.some((k) => sameRow(k, def.key)),
    ),
    values: values.data,
    failure: keys.error ?? values.error,
    loading: !keys.data || !values.data,
  };
}

/** 다른 절의 끝에 잇는 키 줄. 없으면 아무것도 그리지 않는다. 읽지 못한 까닭은 한 번만(`GlobalFile`) 보인다. */
function GlobalKeyRows({ of, under }: { of: PaneId; under?: string }) {
  const { rows, values } = useGlobalKeys(of, under);
  if (!values || rows.length === 0) return null;
  return <KeyTable keys={rows} values={values} target="global" projectId={null} />;
}

/** 키 줄만 있는 절. */
function GlobalKeys({
  of,
  under,
  id,
  title,
}: {
  of: PaneId | undefined;
  under?: string;
  id: string;
  title: string;
}) {
  const S = useSettingsStrings().keys;
  const { rows, values, failure, loading } = useGlobalKeys(of, under);
  if (of === undefined || under !== undefined) {
    if (!values || rows.length === 0) return null;
  }
  return (
    <Section id={id} title={title}>
      {failure ? (
        <Block>
          <Failure error={failure} />
        </Block>
      ) : loading || !values ? (
        <Block>
          <span className={NOTE}>{S.loading}</span>
        </Block>
      ) : (
        <KeyTable keys={rows} values={values} target="global" projectId={null} />
      )}
    </Section>
  );
}

/** 메뉴 아래의 「설정 파일 열기」. 전역 `settings.toml` 이다. */
function GlobalFile({ native }: { native: SettingsNative }) {
  const S = useSettingsStrings();
  const values = useRpcQuery("config.values", { projectId: null }, { retry: false });
  const [failed, setFailed] = useState(false);
  const target = values.data?.targets.find((t) => t.scope === "global");
  const { path } = target ?? {};
  if (!target?.exists || target.link || path == null || !native.openSettingsFile) return null;
  return (
    <div data-settings-file="" className="mt-auto flex flex-col items-start gap-1 p-2">
      <Button
        variant="ghost"
        title={path}
        onClick={() => {
          setFailed(false);
          // 경로가 아니라 자리를 보낸다 — 열 파일은 Host 가 정한다(V1-21 리뷰).
          native.openSettingsFile!({ scope: "global", projectId: null }).catch(() =>
            setFailed(true),
          );
        }}
      >
        {S.openSettingsFile}
      </Button>
      {failed && (
        <span role="alert" className={ALERT}>
          {S.keys.openFailed(path)}
        </span>
      )}
    </div>
  );
}

function ProjectKeys({
  native,
  named,
  pick,
  onPick,
}: {
  native: SettingsNative;
  /** 제목에 프로젝트의 이름을 단다(검색 결과 — 전역의 같은 키와 가른다). */
  named: boolean;
  pick: ProjectPick;
  onPick: (pick: ProjectPick) => void;
}) {
  const { keys: S, panes, projectOf } = useSettingsStrings();
  const projects = useRpcQuery("project.list", null);
  const { projectId, layer } = pick;
  const setProjectId = (id: string) => onPick({ ...pick, projectId: id });
  const setLayer = (l: ProjectPick["layer"]) => onPick({ ...pick, layer: l });
  const keys = useRpcQuery("config.keys", null, { retry: false });
  const values = useRpcQuery("config.values", { projectId: projectId || null }, { retry: false });
  const project = (projects.data ?? []).find((p: Project) => p.id === projectId);
  // 개인 전용 프로젝트에는 공유 자리가 없다 — 개인으로 쓴다(Host 의 `targets` 에도 공유가 없다).
  const personalOnly = project?.configMode === "personal";
  const target: ConfigScope = personalOnly ? "personal" : layer;
  const view = projectId && values.data?.projectId === projectId ? values.data : undefined;
  const failure = keys.error ?? (projectId ? values.error : null);
  return (
    <div data-settings-keys="project">
      <Section
        id="settings-project"
        title={named && project ? projectOf(project.name) : panes.project}
      >
        <SettingsRow
          label={S.project}
          description={projectId ? undefined : S.pickProject}
          error={failure ? <Failure error={failure} /> : undefined}
        >
          <NativeSelect
            size="sm"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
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
        {projectId && (
          <SettingsRow
            label={S.layerPick}
            description={personalOnly ? S.personalOnlyProject : undefined}
          >
            <RadioGroup
              orientation="horizontal"
              value={target}
              onChange={(value) => setLayer(value as ProjectPick["layer"])}
            >
              <Radio value="shared" isDisabled={personalOnly}>
                {S.layerShared}
              </Radio>
              <Radio value="personal">
                {personalOnly ? S.layerPersonalFolder : S.layerPersonal}
              </Radio>
            </RadioGroup>
          </SettingsRow>
        )}
        {projectId && !failure && (!keys.data || !view) && (
          <Block>
            <span className={NOTE}>{S.loading}</span>
          </Block>
        )}
        {projectId && keys.data && view && (
          <>
            <OpenTarget values={view} scope={target} projectId={projectId} native={native} />
            <KeyTable
              keys={keys.data.filter((def) => inScope(def, "project"))}
              values={view}
              target={target}
              projectId={projectId}
            />
          </>
        )}
      </Section>
    </div>
  );
}

/** 이 탭이 쓰는 자리의 파일과 「파일로 열기」(Host 가 준 경로만 — 있을 때만). */
function OpenTarget({
  values,
  scope,
  projectId,
  native,
}: {
  values: ConfigValues;
  scope: ConfigScope;
  projectId: string | null;
  native: SettingsNative;
}) {
  const S = useSettingsStrings().keys;
  const [failed, setFailed] = useState(false);
  const target = values.targets.find((t) => t.scope === scope);
  if (!target) return null;
  // 저장소 안 자리의 파일(또는 `.pitwall` 폴더)이 링크면 Host 는 경로를 주지 않는다 — 쓰지도 열지도 않는다(V1-21 리뷰 F1).
  if (target.link || target.path === null)
    return (
      <Block data-target={scope} data-link="">
        <span role="alert" className={WARNING}>
          {S.link}
        </span>
      </Block>
    );
  const path = target.path;
  return (
    <Block data-target={scope}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`${NOTE} break-all`}>{S.writesTo(path)}</span>
        {target.exists && native.openSettingsFile ? (
          <Button
            title={path}
            onClick={() => {
              setFailed(false);
              // 경로가 아니라 자리를 보낸다 — 열 파일은 Host 가 정한다(V1-21 리뷰).
              native.openSettingsFile!({ scope, projectId }).catch(() => setFailed(true));
            }}
          >
            {S.openFile}
          </Button>
        ) : (
          !target.exists && <span className={NOTE}>{S.fileMissing}</span>
        )}
        {failed && (
          <span role="alert" className={ALERT}>
            {S.openFailed(path)}
          </span>
        )}
      </div>
    </Block>
  );
}

/** UI 언어(settings.toml 의 `ui.language`). 고르면 `i18n.setLanguage` 가 그 키만 고쳐 쓰고, 바뀐 언어는 `config.changed` 로 온다. */
function DensitySelect() {
  const T = useSettingsStrings().appearance;
  const write = useWrite("global", null);
  const density = densityOf(useRpcQuery("config.get", {}).data);
  const [error, setError] = useState<string>();
  return (
    <SettingsRow label={T.size} description={T.sizeNote} error={rowError(error)}>
      <NativeSelect
        size="sm"
        value={density ?? "default"}
        disabled={density === undefined}
        onChange={(e) => void write(DENSITY_KEY, e.target.value).then(setError)}
      >
        <option value="default">{T.sizes.default}</option>
        <option value="compact">{T.sizes.compact}</option>
      </NativeSelect>
    </SettingsRow>
  );
}

function LanguageSelect() {
  const T = useSettingsStrings().appearance;
  const { setting, locales, languages, setLanguage } = useI18n();
  const [error, setError] = useState<string>();
  return (
    <SettingsRow label={T.language} error={rowError(error)}>
      <NativeSelect
        size="sm"
        value={selectedLanguage(setting ?? "system", locales)}
        disabled={setting === undefined}
        onChange={(e) => {
          setError(undefined);
          setLanguage(e.target.value).catch((err: unknown) =>
            setError(T.languageFailed(err instanceof Error ? err.message : String(err))),
          );
        }}
      >
        <option value="system">{T.languageSystem}</option>
        {languages.map((l) => (
          <option key={l.locale} value={l.locale}>
            {l.name}
          </option>
        ))}
      </NativeSelect>
    </SettingsRow>
  );
}
