// 설정 창 「실행」 페이지(17-m6-plan M6-07 ③ — 10-ui.md 「S7. 설정」 의 왼쪽 트리 「실행」). 실행 구성은 프로젝트의 파일이라 설정 창(프로젝트
// 없음)에서는 편집하지 않는다 — 구성 편집기로 가는 길만 적는다. 실행 기록의 저장(`run.history.*` — 22-run-history-plan)은 전역 설정이라
// 여기서 켜고 끈다.

import { SettingsRow, Switch } from "@develma/ui";
import { useState } from "react";

import { useRpcQuery } from "../rpc/host";
import { useWrite } from "../settings/key-table";
import { Block, NOTE, rowError, Section } from "../settings/parts";
import { useRunStrings } from "./strings";

const HISTORY = "run.history.enabled";
const LOGS = "run.history.logs";

export function RunSettingsSection() {
  const T = useRunStrings().settings;
  const values = useRpcQuery("config.values", { projectId: null }, { retry: false });
  // 파일에 없으면 켜짐이다(`pw_run::runs::history::HistorySettings`).
  const on = (key: string) => values.data?.entries.find((e) => e.key === key)?.value !== false;
  const enabled = on(HISTORY);
  return (
    <div data-testid="settings-run">
      <Section id="settings-run" title={T.title}>
        <Block>
          <p className={NOTE}>{T.body}</p>
        </Block>
        <Toggle
          name={HISTORY}
          label={T.history}
          hint={T.historyHint}
          on={enabled}
          disabled={!values.data}
        />
        <Toggle
          name={LOGS}
          label={T.logs}
          hint={T.logsHint}
          on={enabled && on(LOGS)}
          disabled={!values.data || !enabled}
        />
      </Section>
    </div>
  );
}

function Toggle({
  name,
  label,
  hint,
  on,
  disabled,
}: {
  name: string;
  label: string;
  hint: string;
  on: boolean;
  disabled: boolean;
}) {
  const write = useWrite("global", null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div data-setting-key={name} data-find={name}>
      <SettingsRow label={label} description={hint} error={rowError(error)}>
        <Switch
          aria-label={label}
          isSelected={on}
          isDisabled={disabled || busy}
          disabledMode="aria"
          onChange={(next) => {
            setBusy(true);
            setError(undefined);
            void write(name, next)
              .then(setError)
              .finally(() => setBusy(false));
          }}
        />
      </SettingsRow>
    </div>
  );
}
