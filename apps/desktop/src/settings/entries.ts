// 설정 창 밖에서 찾을 수 있는 설정의 목록(통합 검색의 「설정」). 설정 창의 검색은 그린 글을 보지만(find.ts) 다른 창에는 그린 것이 없어, 같은
// 이름을 여기서 모은다. 키는 Host 가 준 표(`config.keys`)에서 오므로 그 Host 에 없는 설정은 나오지 않는다.
//
// 고르면 설정 창의 검색 칸에 그 이름을 넣는다. 그래서 여기의 이름은 화면의 이름과 같아야 한다 — 시험(settings-keys.test.tsx)이 하나씩
// 넣어 보고 맞는 줄이 나오는지 본다.

import type { SettingKeyInfo } from "@pitwall/rpc-client";

import type { McpStrings } from "../mcp/strings";
import type { RunStrings } from "../run/strings";
import { PANE_GROUPS, type PaneId, paneOfKey } from "./panes";
import type { SettingsStrings } from "./strings";

export interface SettingEntry {
  id: string;
  name: string;
  pane: PaneId;
  /** 화면에는 없지만 찾는 말(키 · 다른 이름). */
  also: string;
  /** 설정 창의 검색 칸에 넣을 말. 빈 글이면 그 묶음을 연다. */
  find: string;
}

export function settingEntries(
  keys: readonly SettingKeyInfo[],
  ko: boolean,
  S: SettingsStrings,
  M: McpStrings["settings"],
  R: RunStrings["settings"],
): SettingEntry[] {
  const db = S.db.labels;
  /** 절이 제 이름을 붙인 키. 나머지는 표의 설명이 화면의 이름이다. 없애면(`null`) 다른 줄이 맡는다. */
  const own: Readonly<Record<string, { name: string; pane?: PaneId; also?: string } | null>> = {
    "ui.language": { name: S.appearance.language },
    "ui.density": { name: S.appearance.size },
    "db.grid_max_rows": { name: db.gridMaxRows },
    "db.grid_max_bytes": { name: db.gridMaxBytes },
    "db.cell_max_bytes": { name: db.cellMaxBytes },
    "db.redis_response_timeout": { name: db.redisResponseTimeout },
    "db.redis_key_separator": { name: db.redisKeySeparator },
    "db.connect_timeout": { name: db.connectTimeout },
    "run.history.enabled": { name: R.history },
    "run.history.logs": { name: R.logs },
    "mcp.preset": { name: M.preset },
    "mcp.auto_approve": { name: M.autoApprove },
    "mcp.groups.*": { name: M.groups },
    "mcp.tools.*": { name: M.tools },
    "mcp.audit.retention_days": { name: M.retention },
    "mcp.http.enabled": {
      name: M.http.title,
      pane: "agentConnect",
      also: `mcp.http.port ${M.http.port}`,
    },
    "mcp.http.port": null,
  };
  const row = (id: string, name: string, pane: PaneId, also = ""): SettingEntry => ({
    id,
    name,
    pane,
    also,
    find: name,
  });
  return [
    ...PANE_GROUPS.flatMap((g) => g.panes).map((pane) => ({
      id: `pane:${pane}`,
      name: S.panes[pane],
      pane,
      also: S.find[pane],
      find: "",
    })),
    row("theme", S.appearance.theme, "look", S.find.look),
    row("check-updates", S.checkUpdates, "update"),
    ...keys.flatMap((def) => {
      if (def.scope === "project") return [];
      const named = own[def.key];
      if (named === null) return [];
      const name = named?.name ?? (ko ? def.description.ko : def.description.en);
      // 어느 묶음에도 없는 키(더 새 Host 의 것)는 첫 묶음의 「기타 설정」 에 있다.
      const pane = named?.pane ?? paneOfKey(def.key) ?? "look";
      return [row(def.key, name, pane, `${def.key} ${named?.also ?? ""}`)];
    }),
  ];
}
