// 통합 검색의 「저장한 쿼리」: 고르면 그 SQL 이 든 콘솔을 연다 — 흐름 목록에서 연 것과 같다. 연결하지도 실행하지도 않는다.

import { FileCode2 } from "lucide-react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { useKeymap } from "../keymap/keymap-provider";
import { agentLine } from "../mcp/agent-text";
import {
  MoreItem,
  SearchGroup,
  SearchLine,
  type SearchResultsProps,
  type SearchSource,
} from "../search-everywhere/search-everywhere";
import { searchFilter } from "../ui/search-popup";
import { type FlowHubState, flowHubStore } from "./flow-hub";

const NO_HUB = createStore<Pick<FlowHubState, "list" | "catalog">>(() => ({
  list: undefined,
  catalog: { connections: [], queries: [], configs: [], flows: [], sshConfigs: [] },
}));

/** 이 창이 읽은 흐름과 저장한 쿼리. 신뢰하지 않은 프로젝트의 것은 열지 못하므로 없다. */
export function useFlowFiles() {
  const hub = useStore(flowHubStore, (s) => s.hub);
  const list = useStore(hub?.store ?? NO_HUB, (s) => s.list);
  const connections = useStore(hub?.store ?? NO_HUB, (s) => s.catalog.connections);
  const files = list?.trusted ? list : undefined;
  return { flows: files?.flows ?? [], queries: files?.queries ?? [], connections };
}

function QueryResults({ query, limit, heading, onMore, choose }: SearchResultsProps) {
  const { registry } = useKeymap();
  const { queries, connections } = useFlowFiles();
  const rows = queries
    .flatMap(({ id, query: saved }) =>
      saved ? [{ id, saved, score: searchFilter(saved.name, query.trim(), [id]) }] : [],
    )
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const shown = rows.slice(0, limit ?? rows.length);
  return (
    <SearchGroup
      heading={heading}
      more={onMore && rows.length > shown.length && <MoreItem id="queries" onMore={onMore} />}
    >
      {shown.map(({ id, saved }) => (
        <SearchLine
          key={id}
          value={`query:${id}`}
          icon={FileCode2}
          name={agentLine(saved.name)}
          detail={agentLine(saved.sql.replace(/\s+/g, " ").trim())}
          end={agentLine(
            connections.find((c) => c.id === saved.connection)?.name ?? saved.connection ?? "",
          )}
          onSelect={() =>
            choose(() =>
              registry.run("db.console.openText", {
                connectionId: saved.connection,
                title: saved.name,
                text: saved.sql,
              }),
            )
          }
        />
      ))}
    </SearchGroup>
  );
}

export const querySearchSource: SearchSource = { id: "queries", Results: QueryResults };
