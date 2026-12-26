// 머신별 값 비교(docs/design/24-ssh-commands-plan.md 「곳마다 다른 값」): 실행 구성과 DB 연결에서 머신마다 개인 파일이 덮은 값을 한 표에 둔다.
//
// - 이 창의 묶음에 든 머신만, 그 가운데 지금 붙어 있는 것만 읽는다(`config.places` — 그 머신의 프로젝트 연결). 새로 붙지 않는다.
// - 비밀 값은 Host 가 싣지 않는다. 있다는 것만 보인다.
// - 등록되지 않은 호스트는 이 컴퓨터의 칸에서만 가린다 — 다른 머신의 서버 목록은 읽을 수 없다.

import type { ConfigPlaces, JsonValue } from "@pitwall/rpc-client";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "zustand";

import { LOCAL_MACHINE } from "../checkout/checkout";
import {
  type CheckoutConnection,
  useCheckoutHost,
  useLinkedCheckoutHost,
  useRemoteMembers,
} from "../checkout/checkout-hosts";
import { useMachineName } from "../checkout/machine-mark";
import { agentLine } from "../mcp/agent-text";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { errorText, type RunConfigs } from "./run-configs";
import { UnknownHost, useSavedHosts } from "./ssh-fields";
import { useRunStrings } from "./strings";

const CELL = "border-b border-ui-border py-1.5 pr-3 text-left align-top";

/** 칸 하나에 보이는 글자의 상한. */
const VALUE_CHARS = 500;

/** 원격 호스트의 이름이 적히는 칸. */
const HOST_KEYS: readonly (readonly [folder: string, key: string])[] = [
  ["run/", "host"],
  ["db/", "ssh_tunnel.host_ref"],
];

/** 머신 하나를 읽은 것. */
export type PlaceRead =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "read"; places: ConfigPlaces };

export interface PlaceCell {
  value: JsonValue;
  redacted: boolean;
}

export interface PlaceLine {
  /** `run/<id>` · `db/<id>`. */
  file: string;
  key: string;
  /** 공유 파일에 없으면 없다. */
  shared: PlaceCell | undefined;
  /** 머신 → 그 머신이 덮은 값. 덮지 않았으면 없다. */
  here: ReadonlyMap<string, PlaceCell>;
}

/** 머신마다의 답 → 표의 줄(파일 · 칸 차례). */
export function placeLines(reads: Readonly<Record<string, PlaceRead>>): PlaceLine[] {
  const lines = new Map<string, PlaceLine & { here: Map<string, PlaceCell> }>();
  for (const [machine, read] of Object.entries(reads)) {
    if (read.state !== "read") continue;
    for (const file of read.places.files)
      for (const v of file.values) {
        const id = `${file.id}\n${v.key}`;
        const line = lines.get(id) ?? {
          file: file.id,
          key: v.key,
          shared: v.inShared ? { value: v.shared, redacted: v.redacted } : undefined,
          here: new Map(),
        };
        line.here.set(machine, { value: v.here, redacted: v.redacted });
        lines.set(id, line);
      }
  }
  const order = (l: PlaceLine) => `${l.file.startsWith("run/") ? 0 : 1}${l.file}\n${l.key}`;
  return [...lines.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1));
}

/** 값의 보이는 글. 글은 그대로, 나머지는 JSON 이다. */
function shown(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

type Report = (machine: string, read: PlaceRead | undefined) => void;

export function PlacesDialog({ configs, onClose }: { configs: RunConfigs; onClose(): void }) {
  const T = useRunStrings().places;
  const others = useRemoteMembers();
  const [reads, setReads] = useState<Readonly<Record<string, PlaceRead>>>({});
  const report = useCallback<Report>(
    (machine, read) =>
      setReads((all) => {
        const { [machine]: before, ...rest } = all;
        if (before === read) return all;
        return read ? { ...rest, [machine]: read } : rest;
      }),
    [],
  );
  return (
    <Dialog
      size="xl"
      testId="run-places"
      title={T.title}
      onClose={onClose}
      footer={
        <Button size="md" autoFocus onClick={onClose}>
          {T.close}
        </Button>
      }
    >
      <LocalPlaces report={report} />
      {others.map((machine) => (
        <MachinePlaces key={machine} machine={machine} report={report} />
      ))}
      <PlacesTable reads={reads} configs={configs} />
    </Dialog>
  );
}

function LocalPlaces({ report }: { report: Report }) {
  return <ReadPlaces connection={useCheckoutHost(LOCAL_MACHINE)} report={report} />;
}

/** 다른 머신은 지켜보기만 한다 — 붙어 있지 않으면 표에 없다. */
function MachinePlaces({ machine, report }: { machine: string; report: Report }) {
  return <ReadPlaces connection={useLinkedCheckoutHost(machine)} report={report} />;
}

function ReadPlaces({
  connection,
  report,
}: {
  connection: CheckoutConnection;
  report: Report;
}): null {
  const { client, machine, projectId } = connection;
  useEffect(() => {
    if (!client || projectId === undefined) return;
    let live = true;
    report(machine, { state: "loading" });
    client.call("config.places", { projectId }).then(
      (places) => live && report(machine, { state: "read", places }),
      (error: unknown) => live && report(machine, { state: "failed", message: errorText(error) }),
    );
    return () => {
      live = false;
      report(machine, undefined);
    };
  }, [client, machine, projectId, report]);
  return null;
}

function PlacesTable({
  reads,
  configs,
}: {
  reads: Readonly<Record<string, PlaceRead>>;
  configs: RunConfigs;
}) {
  const T = useRunStrings().places;
  const nameOf = useMachineName();
  useStore(configs.store);
  const saved = useSavedHosts();
  // 이 컴퓨터가 먼저다.
  const machines = Object.keys(reads).sort(
    (a, b) => Number(b === LOCAL_MACHINE) - Number(a === LOCAL_MACHINE) || (a < b ? -1 : 1),
  );
  const lines = placeLines(reads);
  const { configs: known } = configs.groups();
  const titleOf = (file: string) => {
    const id = file.slice(file.indexOf("/") + 1);
    if (file.startsWith("db/")) return `DB: ${id}`;
    return known.find((c) => c.id === id)?.config.name ?? id;
  };
  const unregistered = ({ file, key }: PlaceLine, value: JsonValue) =>
    saved !== undefined &&
    typeof value === "string" &&
    HOST_KEYS.some(([folder, k]) => file.startsWith(folder) && key === k) &&
    saved.every((h) => h.name !== value);
  const none = <span className="text-ui-sm text-ui-muted-foreground">{T.none}</span>;
  const cell = ({ value, redacted }: PlaceCell) =>
    redacted ? (
      <span className="text-ui-sm">{T.secret}</span>
    ) : (
      <span className="font-mono text-ui-sm break-all">{agentLine(shown(value), VALUE_CHARS)}</span>
    );
  const hereOf = (line: PlaceLine, machine: string) => {
    if (reads[machine]?.state !== "read") return null;
    const own = line.here.get(machine);
    const value = own ? own.value : (line.shared?.value ?? null);
    return (
      <>
        {own ? (
          cell(own)
        ) : line.shared ? (
          <span className="text-ui-sm text-ui-muted-foreground">{T.same}</span>
        ) : (
          none
        )}
        {machine === LOCAL_MACHINE && unregistered(line, value) && <UnknownHost />}
      </>
    );
  };
  const problemsOf = (read: PlaceRead | undefined): string[] => {
    if (read?.state === "loading") return [T.loading];
    if (read?.state === "failed") return [T.failed(read.message)];
    return read?.places.problems.map((p) => T.failed(p)) ?? [];
  };
  const done = machines.length > 0 && machines.every((m) => reads[m]?.state !== "loading");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui-sm text-ui-muted-foreground">{T.hint}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] table-fixed border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${CELL} text-ui-sm font-semibold`}>
                {T.setting}
              </th>
              <th scope="col" className={`${CELL} text-ui-sm font-semibold`}>
                {T.shared}
              </th>
              {machines.map((machine) => (
                <th
                  key={machine}
                  scope="col"
                  data-machine={machine}
                  className={`${CELL} text-ui-sm font-semibold`}
                >
                  <span className="block truncate">{nameOf(machine)}</span>
                  {problemsOf(reads[machine]).map((problem) => (
                    <span
                      key={problem}
                      role="status"
                      className="block font-normal break-words text-ui-muted-foreground"
                    >
                      {problem}
                    </span>
                  ))}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={`${line.file}.${line.key}`} data-place={`${line.file}.${line.key}`}>
                <th scope="row" className={`${CELL} font-normal`}>
                  <span className="block truncate">{agentLine(titleOf(line.file))}</span>
                  <span className="font-mono text-ui-sm break-all text-ui-muted-foreground">
                    {agentLine(line.key)}
                  </span>
                </th>
                <td className={CELL}>{line.shared ? cell(line.shared) : none}</td>
                {machines.map((machine) => (
                  <td key={machine} className={CELL}>
                    {hereOf(line, machine)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {done && lines.length === 0 && (
        <p className="text-ui-sm text-ui-muted-foreground">{T.empty}</p>
      )}
    </div>
  );
}
