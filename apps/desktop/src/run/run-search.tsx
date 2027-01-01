// 통합 검색의 「실행」: 실행 구성과 흐름. 실행 선택기(run-picker.tsx)가 등록한다.
//
// - 실행 구성을 고르면 ⌃⌥R 에서 고른 것과 같다: 고른 구성이 되고, 같은 길(`launch`)로 띄운다. 첫 실행 · 바뀐 명령 · 위험한 SQL 의 확인은
//   그 길이 묻는다.
// - 흐름은 열기만 한다. 흐름은 입력을 받고 무엇을 할지 보인 뒤에 돌린다.
// - 아무것도 치지 않은 전체 탭에는 이 프로젝트에서 최근에 돌린 구성만 나온다(실행 기록을 끄면 나오지 않는다).

import type { RunConfigEntry } from "@pitwall/rpc-client";
import { Play, Workflow } from "lucide-react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useMachineName } from "../checkout/machine-mark";
import { useFlowFiles } from "../flow/query-search";
import { useAppStrings } from "../i18n/app-strings";
import { useKeymap } from "../keymap/keymap-provider";
import { agentLine } from "../mcp/agent-text";
import {
  MoreItem,
  RUN_VALUE,
  SearchGroup,
  SearchLine,
  type SearchResultsProps,
  type SearchSource,
} from "../search-everywhere/search-everywhere";
import { searchFilter } from "../ui/search-popup";
import type { RunConfigs } from "./run-configs";
import { useRunStrings } from "./strings";

/** 아무것도 치지 않았을 때 보이는 최근 실행의 수. */
const RECENT = 3;
/** 최근 실행을 찾으려고 읽는 기록의 수. 같은 구성을 되풀이해 돌린 것이 많다. */
const RECENT_READ = 50;

export interface RunSearchDeps {
  configs: RunConfigs;
  /** 구성을 읽은(띄울) 머신. */
  machine(): string;
  /** ⌃⌥R 에서 고른 것과 같은 일. */
  run(entry: RunConfigEntry, profile: string | null): void;
}

export function runSearchSource(deps: RunSearchDeps): SearchSource {
  const { configs } = deps;
  /** 최근에 돌린 것부터. 읽지 못하면 비어 있다. */
  const recent = createStore<readonly { id: string; profile: string | null }[]>(() => []);

  function Results({ query, limit, heading, onMore, choose }: SearchResultsProps) {
    const T = useAppStrings().search;
    const R = useRunStrings().picker;
    const { registry } = useKeymap();
    const machineName = useMachineName();
    const { list } = useStore(configs.store);
    const ran = useStore(recent);
    const { flows } = useFlowFiles();
    const text = query.trim();
    const machine = deps.machine();

    const line = (entry: RunConfigEntry, profile: string | null) => {
      const { id, config } = entry;
      const own = config.name || id;
      const name = profile === null ? own : R.withProfile(own, profile);
      return {
        value: `${RUN_VALUE}${JSON.stringify([id, profile])}`,
        name: agentLine(name),
        score: searchFilter(name, text, [id]),
        icon: Play,
        detail:
          machine === LOCAL_MACHINE ? config.type : T.onMachine(config.type, machineName(machine)),
        end: T.runNow,
        onSelect: () => choose(() => deps.run(entry, profile)),
      };
    };
    const usable = list?.configs ?? [];
    const rows =
      limit !== undefined && text === ""
        ? ran
            .flatMap(({ id, profile }) => {
              const entry = usable.find((c) => c.id === id);
              if (!entry) return [];
              const known = profile !== null && profile in (entry.config.profiles ?? {});
              return [line(entry, known ? profile : null)];
            })
            .slice(0, RECENT)
        : [
            ...usable.flatMap((entry) =>
              [null, ...Object.keys(entry.config.profiles ?? {})].map((p) => line(entry, p)),
            ),
            ...flows.map((flow) => {
              const name = flow.name ?? flow.id;
              return {
                value: `flow:${flow.id}`,
                name: agentLine(name),
                score: searchFilter(name, text, [flow.id]),
                icon: Workflow,
                detail: T.flow(flow.steps),
                end: T.open,
                onSelect: () => choose(() => registry.run("flow.open", { flowId: flow.id, name })),
              };
            }),
          ]
            .filter((r) => r.score > 0)
            .sort((a, b) => b.score - a.score);
    const shown = rows.slice(0, limit ?? rows.length);
    return (
      <SearchGroup
        heading={heading}
        more={onMore && rows.length > shown.length && <MoreItem id="runs" onMore={onMore} />}
      >
        {shown.map((row) => (
          <SearchLine
            key={row.value}
            value={row.value}
            icon={row.icon}
            name={row.name}
            detail={row.detail}
            end={row.end}
            onSelect={row.onSelect}
          />
        ))}
      </SearchGroup>
    );
  }

  return {
    id: "runs",
    Results,
    onOpen: () => {
      const place = configs.place();
      if (!place) return;
      place.client
        .call("run.history.list", { projectId: place.projectId, limit: RECENT_READ })
        .then(({ entries }) => {
          const last = new Map<string, string | null>();
          for (const e of entries) if (!last.has(e.config)) last.set(e.config, e.profile);
          recent.setState(
            [...last].map(([id, profile]) => ({ id, profile })),
            true,
          );
        })
        .catch((e: unknown) => {
          console.warn("[search] recent runs not read", e);
          recent.setState([], true);
        });
    },
  };
}
