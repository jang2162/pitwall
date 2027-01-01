// 통합 검색의 「설정」: 고르면 설정 창이 그 설정만 보이며 열린다. 프로젝트 창이 등록한다.

import { Settings } from "lucide-react";
import { useMemo } from "react";

import { useAppStrings } from "../i18n/app-strings";
import { useI18n } from "../i18n/i18n-provider";
import { useKeymap } from "../keymap/keymap-provider";
import { useMcpStrings } from "../mcp/strings";
import { useRpcQuery } from "../rpc/host";
import { useRunStrings } from "../run/strings";
import {
  MoreItem,
  SearchGroup,
  SearchLine,
  type SearchResultsProps,
  type SearchSource,
} from "../search-everywhere/search-everywhere";
import { searchFilter } from "../ui/search-popup";
import { askSettings } from "./ask";
import { settingEntries } from "./entries";
import { useSettingsStrings } from "./strings";

function SettingResults({ query, limit, heading, choose }: SearchResultsProps) {
  const T = useAppStrings().search;
  const S = useSettingsStrings();
  const M = useMcpStrings().settings;
  const R = useRunStrings().settings;
  const ko = (useI18n().locales[0] ?? "en").startsWith("ko");
  const { registry } = useKeymap();
  const keys = useRpcQuery("config.keys", null, { retry: false }).data;
  const entries = useMemo(
    () => (keys ? settingEntries(keys, ko, S, M, R) : []),
    [keys, ko, S, M, R],
  );
  const text = query.trim();
  const rows = entries
    .map((entry) => ({ entry, score: searchFilter(entry.name, text, entry.also.split(" ")) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const shown = rows.slice(0, limit ?? rows.length);
  const open = (ask: Parameters<typeof askSettings>[0]) =>
    choose(() => {
      askSettings(ask);
      registry.run("settings.open");
    });
  return (
    <SearchGroup
      heading={heading}
      more={
        rows.length > shown.length && (
          <MoreItem id="settings" onMore={() => open({ pane: shown[0]!.entry.pane, find: text })} />
        )
      }
    >
      {shown.map(({ entry }) => (
        <SearchLine
          key={entry.id}
          value={`setting:${entry.id}`}
          icon={Settings}
          name={entry.name}
          detail={entry.find === "" ? T.settings : T.settingIn(S.panes[entry.pane])}
          onSelect={() => open({ pane: entry.pane, find: entry.find })}
        />
      ))}
    </SearchGroup>
  );
}

export const settingSearchSource: SearchSource = { id: "settings", Results: SettingResults };
