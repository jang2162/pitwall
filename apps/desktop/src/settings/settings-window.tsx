// 설정 창(19-v1-plan V1-21 — F11-6, 10-ui 「S7. 설정」). 표 기반이다: 위에 「전역」 · 「프로젝트」 탭과 검색.
//
// - **전역 탭**: 기능별 절(외관 > 테마 · 언어, Git, DB, 실행, MCP, 도구, 외부 도구 > Orca)을 표 위 자리에 그대로 두고, 그 절들이
//   맡지 않는 나머지 키(`config.keys` 의 전역 · 둘 다 범위 — `SECTION_KEYS` 를 뺀 것)를 일반 편집기(key-table.tsx)로 그린다.
//   검색은 그 표만 거르므로, 검색 중에는 그 표를 절들 위로 올린다(맨 아래라 맞는 줄이 안 보였다 — V1 실기 2회차 O-9).
// - **프로젝트 탭**: 프로젝트를 고르고 쓸 레이어 — 공유(`.pitwall/project.toml`, 커밋된다) · 개인(`project.local.toml`, 개인 전용
//   프로젝트면 `$CONFIG/projects/<slug>/project.toml`) — 를 고른다. 키는 표의 프로젝트 · 둘 다 범위 전부. 값 · 레이어는
//   `config.values { projectId }`, 쓰기는 `config.set { scope: 고른 레이어, projectId }`.
//   고른 프로젝트 · 레이어는 창이 쥐어 전역 탭에 다녀와도 남는다(O-9).
// - 「파일로 열기」 는 경로가 아니라 자리(범위 · 프로젝트)를 `open_settings_file` 에 보낸다 — 열 파일은 Host 가 `config.set` 과 같은
//   자리 판정(저장소 안 링크는 거절)으로 정한다. 보이는 경로는 `config.values` 의 `targets`.
// - 판정(누가 · 어느 키를 · 어느 자리에)은 Host 의 `config.set` · `config.values` 가 한다(03 「설정 키 표」 · 05 「전송 방식」). 화면은
//   거절의 까닭을 보일 뿐 막지 않는다.
// - V1-23 · V1-30 은 아래 `GlobalSections` 에 절 자리 한 줄씩 더한다.

import type { ConfigScope, ConfigValues, Project, SettingKeyInfo } from "@pitwall/rpc-client";
import { NativeSelect, Radio, RadioGroup, SettingsRow, Tab, TabList, Tabs } from "@develma/ui";
import { useState } from "react";

import { DENSITY_KEY, densityOf } from "../density/density";
import { useI18n } from "../i18n/i18n-provider";
import { selectedLanguage } from "../i18n/localization";
import { useRpcQuery } from "../rpc/host";
import { RunSettingsSection } from "../run/run-settings-section";
import { ThemeSwitcher } from "../theme/theme-switcher";
import { ToolsSection } from "../tools/tools-section";
import { Button } from "../ui/button";
import { SearchInput } from "../ui/inputs";
import type { SettingsNative } from "./native";
import { DbSection } from "./db-section";
import { GitSection } from "./git-section";
import { KeyTable, useWrite } from "./key-table";
import { McpSection } from "./mcp-section";
import { OrcaSection } from "./orca-section";
import { useSettingsStrings } from "./strings";
import { ALERT, Block, NOTE, rowError, Section, WARNING } from "./parts";
import { SyncSection } from "./sync-section";

/**
 * 전역 탭에서 기능별 절이 맡는 키 — 일반 편집기에 다시 그리지 않는다(`*` 는 한 마디). 언어(LanguageSelect), DB(db-section — `[db]`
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

type TabName = "global" | "project";

/** 프로젝트 탭에서 고른 프로젝트(빈 글이면 안 골랐다)와 쓸 레이어. */
interface ProjectPick {
  projectId: string;
  layer: "shared" | "personal";
}

export function SettingsWindow({ native }: { native: SettingsNative }) {
  const S = useSettingsStrings();
  const [tab, setTab] = useState<TabName>("global");
  const [query, setQuery] = useState("");
  // 프로젝트 탭에서 고른 것(프로젝트 · 레이어)은 창이 쥔다 — 전역 탭에 다녀와도 남는다(V1 실기 2회차 O-9).
  const [pick, setPick] = useState<ProjectPick>({ projectId: "", layer: "shared" });
  // 검색 중이면 검색이 거르는 표(그 밖의 설정)를 기능별 절 위로 올린다 — 맨 아래라 맞는 줄이 안 보였다(O-9).
  const searching = query.trim() !== "";
  const sections = (
    <div key="sections" data-settings-part="sections" className="flex flex-col gap-6">
      <GlobalSections native={native} />
    </div>
  );
  const others = (
    <div key="others" data-settings-part="others">
      <GlobalKeys native={native} query={query} />
    </div>
  );
  return (
    // `relative` 를 떼지 않는다 — ui 의 체크 · 스위치가 숨겨 둔 입력이 창 기준으로 놓여 문서가 늘어나고, 그 입력에 포커스가 갈 때
    // 제목 줄까지 창 전체가 밀린다.
    <main className="relative flex-1 overflow-y-auto px-6 py-4">
      <div className="mx-auto max-w-[920px]">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Tabs selectedKey={tab} onSelectionChange={(key) => setTab(key as TabName)}>
            <TabList aria-label={S.keys.tabs} size="sm">
              <Tab id="global">{S.keys.tab.global}</Tab>
              <Tab id="project">{S.keys.tab.project}</Tab>
            </TabList>
          </Tabs>
          <SearchInput
            size="sm"
            aria-label={S.keys.search}
            placeholder={S.keys.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-64"
          />
        </div>
        {tab === "global" ? (
          <div className="flex flex-col gap-6">
            {/* 키 붙은 형제로 순서만 바꾼다 — 검색을 시작 · 끝낼 때 절이 다시 마운트되어 저장 안 한 입력 · 펼침이 사라지지 않게(리뷰 R-7). */}
            {searching ? [others, sections] : [sections, others]}
          </div>
        ) : (
          <ProjectKeys native={native} query={query} pick={pick} onPick={setPick} />
        )}
      </div>
    </main>
  );
}

/** 기능별 절(전역 탭의 표 위 자리). 새 절은 여기 한 줄. */
function GlobalSections({ native }: { native: SettingsNative }) {
  const S = useSettingsStrings();
  const T = S.appearance;
  return (
    <>
      <Section id="settings-appearance" title={T.title}>
        <SettingsRow label={T.theme}>
          <ThemeSwitcher />
        </SettingsRow>
        <DensitySelect />
        <LanguageSelect />
      </Section>
      <GitSection />
      <DbSection />
      <RunSettingsSection />
      <McpSection native={native} />
      <ToolsSection />
      <SyncSection />
      <OrcaSection native={native} />
    </>
  );
}

/** `pattern`(점 마디, `*` 는 한 마디)이 표의 키 `key` 와 같은 줄을 가리키는가. */
function sameRow(pattern: string, key: string): boolean {
  const a = pattern.split(".");
  const b = key.split(".");
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

function inScope(def: SettingKeyInfo, tab: TabName): boolean {
  return def.scope === "both" || def.scope === tab;
}

function Failure({ error }: { error: unknown }) {
  const S = useSettingsStrings().keys;
  return (
    <span role="alert" className={ALERT}>
      {S.failed(error instanceof Error ? error.message : String(error))}
    </span>
  );
}

function GlobalKeys({ native, query }: { native: SettingsNative; query: string }) {
  const S = useSettingsStrings().keys;
  const keys = useRpcQuery("config.keys", null, { retry: false });
  const values = useRpcQuery("config.values", { projectId: null }, { retry: false });
  const failure = keys.error ?? values.error;
  if (failure) return <Failure error={failure} />;
  if (!keys.data || !values.data) return <span className={NOTE}>{S.loading}</span>;
  const rows = keys.data.filter(
    (def) => inScope(def, "global") && !SECTION_KEYS.some((k) => sameRow(k, def.key)),
  );
  return (
    <div data-settings-keys="global">
      <Section id="settings-other" title={S.other}>
        <OpenTarget values={values.data} scope="global" projectId={null} native={native} />
        <KeyTable keys={rows} values={values.data} target="global" projectId={null} query={query} />
      </Section>
    </div>
  );
}

function ProjectKeys({
  native,
  query,
  pick,
  onPick,
}: {
  native: SettingsNative;
  query: string;
  pick: ProjectPick;
  onPick: (pick: ProjectPick) => void;
}) {
  const S = useSettingsStrings().keys;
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
      <Section id="settings-project" title={S.tab.project}>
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
              query={query}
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
