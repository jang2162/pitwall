// 설정 창의 일반 편집기(19-v1-plan V1-21 — F11-6): 설정 키 표(`config.keys`)가 아는 키를 줄마다 그린다 — 키 · 설명(UI 언어) ·
// 값을 정한 레이어 · 편집 칸 · 「기본값으로」.
//
// - **판정은 Host 가 한다**: 값은 `config.values`(키마다 값 · 레이어, 비밀은 `redacted` 로 값 없이)로 읽고, 쓰기는 `config.set` 이
//   그 키 하나만 쓴다. 표가 거절한 까닭(`data.reason` — 표에 없음 · 자리 · 레이어 · 타입 · 범위 · 고를 수 없음)과 연결 판정의
//   거절(`PERMISSION_DENIED`)을 번역해 그 줄 아래에 보인다 — 화면은 범위 · 레이어를 스스로 막지 않는다.
// - **비밀 키는 값을 보이지 않는다**: 표의 `secret` 이거나 Host 가 `redacted` 로 준 줄은 값을 그리지 않고, 칸은 비어 있는 암호
//   칸이다(넣은 값은 보내고 곧바로 비운다).
// - `*` 가 든 키(`lsp.*.enabled`)는 파일에 있는 이름마다 한 줄, 그리고 새 이름을 넣어 쓰는 줄 하나.
// - 테이블 · 목록 · 맵 값은 JSON 으로 고친다(칸의 글이 JSON 이 아니면 보내지 않는다 — 이것은 입력 읽기이지 판정이 아니다).
// - **고른 자리에서 보이는 값**(V1 실기 2회차 F-6): 칸 · 레이어 표시 · 「기본값으로」 는 고른 자리와 그 아래 레이어만 합친 값
//   (`config.values` 의 `layers`)을 따른다. 그 위 레이어(공유 탭에서 개인)가 이기면 그 줄에 「개인 파일의 값이 이긴다」 와 이긴 값,
//   「개인 값 지우기」(개인 자리에서 그 키를 지운다)를 보인다 — 고친 값이 공유 파일에 쓰여도 화면이 그대로라 아무 일 없어 보이지 않게.

import {
  ERROR_CODE,
  type ConfigScope,
  type ConfigValues,
  type JsonValue,
  type LayerValues,
  RpcCallError,
  type SettingEntry,
  type SettingKeyInfo,
  type SettingLayer,
} from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useI18n } from "../i18n/i18n-provider";
import { useHost } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";
import { type SettingsStrings, useSettingsStrings } from "./strings";

const BUTTON =
  "rounded-sm border border-ui-border bg-ui-panel px-2 py-0.5 hover:bg-ui-hover disabled:opacity-50";
const NOTE = "text-[12px] text-ui-muted-foreground";
const ALERT = "text-[12px] text-ui-accent";
const FIELD = "rounded-sm border border-ui-border bg-ui-background px-1.5 py-0.5";

type T = SettingsStrings["keys"];

/** 점 키 → 마디(`lsp."a.b".enabled` → [lsp, a.b, enabled]). Host 의 `render_key` 꼴(맨 키 또는 JSON 따옴표)을 읽는다. */
export function parseKey(key: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < key.length) {
    if (key[i] === '"') {
      let j = i + 1;
      while (j < key.length && key[j] !== '"') j += key[j] === "\\" ? 2 : 1;
      out.push(JSON.parse(key.slice(i, j + 1)) as string);
      i = j + 2;
    } else {
      const j = key.indexOf(".", i);
      const end = j < 0 ? key.length : j;
      out.push(key.slice(i, end));
      i = end + 1;
    }
  }
  return out;
}

/** 마디 → 점 키(맨 키 `A-Za-z0-9_-` 는 그대로, 아니면 큰따옴표). */
export function renderKey(segments: readonly string[]): string {
  return segments.map((s) => (/^[A-Za-z0-9_-]+$/.test(s) ? s : JSON.stringify(s))).join(".");
}

/**
 * 화면에 보이지 않거나 글의 방향을 바꾸는 문자: C0 · C1 제어 문자, 양방향 제어(U+061C · U+200E · U+200F · U+202A ~ U+202E ·
 * U+2066 ~ U+2069), 폭 없는 문자(U+200B ~ U+200D · U+2060 ~ U+2064 · U+FEFF). 악의적 저장소가 키 이름 · 값을 뒤집어 보이게 하지
 * 못하게(V1-21 리뷰 R-c) 이것들은 `\u{…}` 표지로 그린다. 표시만 바꾸고 보내는 값은 그대로다.
 */
const HIDDEN_CHAR =
  // 제어 문자를 찾는 것이 이 정규식의 목적이다.
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/u;

export function hasHiddenChars(text: string): boolean {
  return HIDDEN_CHAR.test(text);
}

/** `text` 를 글로 그리되 보이지 않는 문자는 `\u{…}` 표지(`data-hidden-char`)로. */
export function Visible({ text }: { text: string }) {
  if (!hasHiddenChars(text)) return <>{text}</>;
  return (
    <>
      {Array.from(text).map((c, i) =>
        HIDDEN_CHAR.test(c) ? (
          <span
            key={i}
            data-hidden-char=""
            className="rounded-sm bg-ui-hover px-0.5 text-ui-accent"
          >
            {`\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}`}
          </span>
        ) : (
          c
        ),
      )}
    </>
  );
}

/** 줄 하나: 표의 키(`*` 를 이름으로 채운 것)와 그 값. */
interface Row {
  def: SettingKeyInfo;
  key: string;
  /** 파일에 적힌 값(테이블 값이면 잎을 모은 것). 없으면 `undefined`. */
  value: JsonValue | undefined;
  /** 값을 정한 가장 위 레이어. 파일에 없으면 `undefined`(표의 기본값). */
  layer: SettingLayer | undefined;
  redacted: boolean;
  /** 고른 자리보다 위 레이어(공유 탭의 개인)가 이 키를 이긴다 — 그 레이어와 이긴 값. */
  /** 이 자리보다 위에서 이긴 레이어와 그 값. 비밀이면 값이 없다(`rowsOf` 가 비밀 줄의 값을 만들지 않는다). */
  winner?: { layer: SettingLayer; value: JsonValue | undefined };
}

const LAYER_ORDER: SettingLayer[] = ["builtin", "global", "shared", "personal"];

/** 표의 줄 `def` 에 닿는 값들로 줄을 만든다. `*` 마디는 파일의 이름마다 한 줄. */
export function rowsOf(def: SettingKeyInfo, entries: readonly SettingEntry[]): Row[] {
  const pattern = def.key.split(".");
  const holds = def.type.kind === "table" || def.type.kind === "textMap";
  const found = new Map<string, SettingEntry[]>();
  for (const entry of entries) {
    const path = parseKey(entry.key);
    if (holds ? path.length <= pattern.length : path.length !== pattern.length) continue;
    const head = path.slice(0, pattern.length);
    if (!pattern.every((p, i) => p === "*" || p === head[i])) continue;
    const key = renderKey(head);
    found.set(key, [...(found.get(key) ?? []), entry]);
  }
  const rows: Row[] = [];
  for (const [key, list] of found) {
    const redacted = def.secret || list.some((e) => e.redacted);
    let value: JsonValue | undefined;
    if (!redacted) {
      if (holds) {
        const object: Record<string, JsonValue> = {};
        for (const e of list) {
          const rest = parseKey(e.key).slice(pattern.length);
          let at = object;
          rest.slice(0, -1).forEach((s) => {
            at = (at[s] ??= {}) as Record<string, JsonValue>;
          });
          const last = rest[rest.length - 1];
          if (last !== undefined) at[last] = e.value;
        }
        value = object;
      } else {
        value = list[0]?.value;
      }
    }
    const layer = list
      .map((e) => e.layer)
      .sort((a, b) => LAYER_ORDER.indexOf(b) - LAYER_ORDER.indexOf(a))[0];
    rows.push({ def, key, value, layer, redacted });
  }
  if (!def.key.includes("*") && rows.length === 0)
    rows.push({ def, key: def.key, value: undefined, layer: undefined, redacted: def.secret });
  return rows;
}

/** 자리 → 그 자리의 레이어. */
const LAYER_OF: Record<ConfigScope, SettingLayer> = {
  global: "global",
  shared: "shared",
  personal: "personal",
};

/** `layer` 와 그 아래 레이어만 합친 잎(Host 가 합치는 차례대로 — 뒤가 이긴다). */
export function entriesUpTo(layers: readonly LayerValues[], layer: SettingLayer): SettingEntry[] {
  const rank = LAYER_ORDER.indexOf(layer);
  const merged = new Map<string, SettingEntry>();
  for (const one of layers)
    if (LAYER_ORDER.indexOf(one.layer) <= rank) for (const e of one.entries) merged.set(e.key, e);
  return [...merged.values()];
}

/**
 * 고른 자리(`target`)에서 보이는 줄: 이긴 레이어가 그 자리보다 위면, 그 자리 이하로 합친 값으로 바꾸고 이긴 쪽을 `winner` 로 단다.
 * 아니면 그대로다.
 */
export function rowsFor(
  def: SettingKeyInfo,
  values: Pick<ConfigValues, "entries" | "layers">,
  target: ConfigScope,
): Row[] {
  const rank = LAYER_ORDER.indexOf(LAYER_OF[target]);
  const below = rowsOf(def, entriesUpTo(values.layers, LAYER_OF[target]));
  return rowsOf(def, values.entries).map((row) => {
    if (row.layer === undefined || LAYER_ORDER.indexOf(row.layer) <= rank) return row;
    const seen = below.find((r) => r.key === row.key) ?? {
      ...row,
      value: undefined,
      layer: undefined,
    };
    return {
      ...seen,
      redacted: seen.redacted || row.redacted,
      winner: { layer: row.layer, value: row.value },
    };
  });
}

/** 개인 자리 파일의 이름(`targets` 의 경로 끝). 모르면 저장소 프로젝트의 이름. */
function personalFile(values: ConfigValues): string {
  const path = values.targets.find((t) => t.scope === "personal")?.path;
  return path?.split(/[\\/]/).at(-1) || "project.local.toml";
}

/** 표 · 값을 받아 줄을 그린다. `target` 은 이 탭이 쓰는 자리(전역 · 공유 · 개인). */
export function KeyTable({
  keys,
  values,
  target,
  projectId,
  query,
}: {
  keys: readonly SettingKeyInfo[];
  values: ConfigValues;
  target: ConfigScope;
  projectId: string | null;
  query: string;
}) {
  const S = useSettingsStrings().keys;
  const { locales } = useI18n();
  const ko = (locales[0] ?? "en").startsWith("ko");
  const q = query.trim().toLowerCase();
  const shown = keys.filter((def) => {
    if (!q) return true;
    const text = `${def.key} ${ko ? def.description.ko : def.description.en}`.toLowerCase();
    return text.includes(q);
  });
  if (shown.length === 0) return <span className={NOTE}>{S.none}</span>;
  return (
    <div data-key-table="" className="flex flex-col gap-2">
      {shown.map((def) => (
        <div key={def.key} className="flex flex-col gap-1">
          {rowsFor(def, values, target).map((row) => (
            <KeyRow
              key={`${row.key}:${target}:${projectId ?? ""}`}
              row={row}
              target={target}
              projectId={projectId}
              personalFile={personalFile(values)}
              description={ko ? def.description.ko : def.description.en}
            />
          ))}
          {def.key.includes("*") && (
            <NewNameRow
              def={def}
              target={target}
              projectId={projectId}
              description={ko ? def.description.ko : def.description.en}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/** `config.set` 을 부르고 값을 다시 읽는다. 실패하면 번역한 까닭을 돌려준다. */
function useWrite(target: ConfigScope, projectId: string | null) {
  const S = useSettingsStrings().keys;
  const { client, key: host } = useHost();
  const queries = useQueryClient();
  return async (key: string, value: JsonValue | null): Promise<string | undefined> => {
    if (!client) return S.notConnected;
    try {
      await client.call("config.set", {
        scope: target,
        projectId: target === "global" ? null : projectId,
        key,
        value,
      });
      await queries.invalidateQueries({ queryKey: rpcQueryKey(host, "config.values") });
      return undefined;
    } catch (e) {
      return refusalText(e, key, S);
    }
  };
}

/** `config.set` 의 거절 `data`(`ConfigSetRefused` — crates/pw-core/src/config/keys.rs `KeyRefusal`). */
type Refusal =
  | { kind: "badKey" }
  | { kind: "unknown" }
  | { kind: "scope"; allowed: "global" | "project" | "both" }
  | { kind: "layer" }
  | { kind: "type"; expected: { kind: string } }
  | { kind: "range"; min: number; max: number }
  | { kind: "choice"; choices: string[] };

export function refusalText(e: unknown, key: string, S: T): string {
  if (e instanceof RpcCallError) {
    const data = e.data as { reason?: unknown } | undefined;
    if (e.code === ERROR_CODE.INVALID_PARAMS && data && typeof data.reason === "object") {
      const r = data.reason as Refusal;
      switch (r.kind) {
        case "badKey":
          return S.refused.badKey(key);
        case "unknown":
          return S.refused.unknown(key);
        case "scope":
          return S.refused.scope(S.scope[r.allowed]);
        case "layer":
          return S.refused.layer;
        case "type":
          return S.refused.type(S.kind[r.expected.kind as keyof T["kind"]] ?? r.expected.kind);
        case "range":
          return S.refused.range(r.min, r.max);
        case "choice":
          return S.refused.choice(r.choices.join(", "));
      }
    }
    if (e.code === ERROR_CODE.PERMISSION_DENIED) return S.refused.denied(e.message);
    return S.failed(e.message);
  }
  return S.failed(e instanceof Error ? e.message : String(e));
}

function Head({ row, description }: { row: Row; description: string }) {
  const S = useSettingsStrings().keys;
  return (
    <div className="flex flex-wrap items-baseline gap-2">
      <code className="font-mono text-[12px] break-all">
        <Visible text={row.key} />
      </code>
      <span data-layer={row.layer ?? "default"} className={NOTE}>
        {row.layer ? S.layer[row.layer] : S.layerDefault}
      </span>
      {row.def.layers === "personal" && <span className={NOTE}>{S.personalOnly}</span>}
      <span className={NOTE}>{description}</span>
    </div>
  );
}

function KeyRow({
  row,
  target,
  projectId,
  personalFile,
  description,
}: {
  row: Row;
  target: ConfigScope;
  projectId: string | null;
  personalFile: string;
  description: string;
}) {
  const S = useSettingsStrings().keys;
  const write = useWrite(target, projectId);
  const writePersonal = useWrite("personal", projectId);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const save = async (value: JsonValue | null) => {
    setBusy(true);
    setError(await write(row.key, value));
    setBusy(false);
  };
  const clearWinner = async () => {
    setBusy(true);
    setError(await writePersonal(row.key, null));
    setBusy(false);
  };
  // 「기본값으로」 는 이 탭이 쓰는 자리의 파일에서 그 키를 지운다 — 그 자리에 적힌 값일 때만 켠다.
  const here = row.layer !== undefined && row.layer === (target === "global" ? "global" : target);
  return (
    <div data-setting-key={row.key} className="flex flex-col gap-0.5">
      <Head row={row} description={description} />
      <div className="flex flex-wrap items-center gap-2">
        <Editor row={row} busy={busy} onSave={save} />
        <button
          type="button"
          data-reset=""
          className={BUTTON}
          disabled={busy || !here}
          onClick={() => void save(null)}
        >
          {S.reset}
        </button>
        {row.def.default !== null && !row.redacted && (
          <span className={NOTE}>{S.defaultIs(JSON.stringify(row.def.default))}</span>
        )}
      </div>
      {row.winner && (
        <span data-overridden={row.winner.layer} className="flex flex-wrap items-center gap-2">
          <span className={ALERT}>{S.overridden(personalFile)}</span>
          {row.winner.value !== undefined && (
            <code className="font-mono text-[12px] break-all">
              <Visible text={JSON.stringify(row.winner.value)} />
            </code>
          )}
          {row.winner.layer === "personal" && (
            <button
              type="button"
              data-clear-winner=""
              className={BUTTON}
              disabled={busy}
              onClick={() => void clearWinner()}
            >
              {S.overriddenClear}
            </button>
          )}
        </span>
      )}
      {!row.redacted && hasHiddenChars(shownValue(row)) && (
        <span data-value-hidden-chars="" className={`${NOTE} break-all`}>
          {S.hiddenChars} <Visible text={shownValue(row)} />
        </span>
      )}
      {error && (
        <span role="alert" className={ALERT}>
          {error}
        </span>
      )}
    </div>
  );
}

/** `*` 키에 새 이름으로 쓰는 줄. */
function NewNameRow({
  def,
  target,
  projectId,
  description,
}: {
  def: SettingKeyInfo;
  target: ConfigScope;
  projectId: string | null;
  description: string;
}) {
  const S = useSettingsStrings().keys;
  const [name, setName] = useState("");
  const write = useWrite(target, projectId);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const segments = def.key.split(".");
  const key = renderKey(segments.map((s) => (s === "*" ? name : s)));
  const row: Row = { def, key, value: undefined, layer: undefined, redacted: def.secret };
  return (
    <div data-setting-new={def.key} className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <code className="font-mono text-[12px]">{def.key}</code>
        <span className={NOTE}>{description}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={S.name}
          placeholder={S.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={FIELD}
        />
        {name.trim() && (
          <Editor
            row={row}
            busy={busy}
            onSave={async (value) => {
              setBusy(true);
              const failed = await write(key, value);
              setError(failed);
              setBusy(false);
              if (!failed) setName("");
            }}
          />
        )}
      </div>
      {error && (
        <span role="alert" className={ALERT}>
          {error}
        </span>
      )}
    </div>
  );
}

function shownValue(row: Row): string {
  const v = row.value ?? row.def.default;
  if (v === undefined || v === null) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** 타입마다의 편집 칸. 바꾼 값은 `onSave` 로 — 칸을 떠나거나 Enter 를 누를 때(글 · 수 · JSON), 고를 때(불 · 고르기). */
function Editor({
  row,
  busy,
  onSave,
}: {
  row: Row;
  busy: boolean;
  onSave(value: JsonValue): void | Promise<void>;
}) {
  const S = useSettingsStrings().keys;
  const type = row.def.type;
  const [jsonError, setJsonError] = useState(false);
  if (row.redacted)
    return (
      <SecretEditor
        busy={busy}
        structured={["textList", "textMap", "table"].includes(type.kind)}
        onSave={onSave}
      />
    );
  const current = row.value ?? row.def.default ?? undefined;
  switch (type.kind) {
    case "bool":
      return (
        <input
          type="checkbox"
          aria-label={row.key}
          disabled={busy}
          checked={current === true}
          onChange={(e) => void onSave(e.target.checked)}
        />
      );
    case "choice":
      return (
        <select
          aria-label={row.key}
          disabled={busy}
          value={typeof current === "string" ? current : ""}
          onChange={(e) => void onSave(e.target.value)}
          className={FIELD}
        >
          {typeof current !== "string" && <option value="">{S.unset}</option>}
          {type.choices.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      );
    case "choiceList": {
      const list = Array.isArray(current) ? (current as string[]) : [];
      return (
        <span className="flex flex-wrap gap-2">
          {type.choices.map((c) => (
            <label key={c} className="flex items-center gap-1">
              <input
                type="checkbox"
                disabled={busy}
                checked={list.includes(c)}
                onChange={(e) =>
                  void onSave(e.target.checked ? [...list, c] : list.filter((item) => item !== c))
                }
              />
              {c}
            </label>
          ))}
        </span>
      );
    }
    case "int":
    case "text":
      return (
        <TextField
          initial={shownValue(row)}
          label={row.key}
          busy={busy}
          numeric={type.kind === "int"}
          onCommit={(text) => {
            if (type.kind === "int") {
              const n = Number(text);
              return void onSave(text.trim() !== "" && Number.isFinite(n) ? n : text);
            }
            return void onSave(text);
          }}
        />
      );
    default:
      return (
        <span className="flex items-center gap-2">
          <TextField
            initial={row.value === undefined ? "" : JSON.stringify(row.value)}
            label={row.key}
            busy={busy}
            numeric={false}
            onCommit={(text) => {
              try {
                const value = JSON.parse(text) as JsonValue;
                setJsonError(false);
                void onSave(value);
              } catch {
                setJsonError(true);
              }
            }}
          />
          {jsonError && (
            <span role="alert" className={ALERT}>
              {S.notJson}
            </span>
          )}
        </span>
      );
  }
}

/** 이보다 긴 값은 접어서 앞부분만 보이고 「펼치기」 로 연다(V1-21 리뷰 R-d). */
export const LONG_VALUE = 200;
const PREVIEW = 80;

function TextField({
  initial,
  label,
  busy,
  numeric,
  onCommit,
}: {
  initial: string;
  label: string;
  busy: boolean;
  numeric: boolean;
  onCommit(text: string): void;
}) {
  const S = useSettingsStrings().keys;
  const [text, setText] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [open, setOpen] = useState(false);
  // Host 가 다시 준 값이 바뀌면 칸을 그 값으로.
  if (seen !== initial) {
    setSeen(initial);
    setText(initial);
  }
  const commit = () => {
    if (text !== initial) onCommit(text);
  };
  const count = Array.from(text).length;
  if (count > LONG_VALUE && !open)
    return (
      <span data-collapsed="" className="flex min-w-0 flex-wrap items-center gap-2">
        <code className="font-mono text-[12px] break-all">
          <Visible text={Array.from(text).slice(0, PREVIEW).join("")} />…
        </code>
        <button type="button" className={BUTTON} onClick={() => setOpen(true)}>
          {S.expand(count)}
        </button>
      </span>
    );
  // 줄바꿈이 든 글은 여러 줄 칸 — 한 줄 칸은 줄바꿈을 걷어 고쳐 저장하면 조용히 사라진다(R-d). 여러 줄 칸은 떠날 때만 보낸다.
  const multiline = text.includes("\n");
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {multiline ? (
        <textarea
          aria-label={label}
          disabled={busy}
          value={text}
          rows={Math.min(8, text.split("\n").length)}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          className={`${FIELD} w-full font-mono text-[12px]`}
        />
      ) : (
        <input
          aria-label={label}
          inputMode={numeric ? "numeric" : undefined}
          disabled={busy}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          className={`${FIELD} min-w-0`}
        />
      )}
      {open && (
        <button type="button" className={BUTTON} onClick={() => setOpen(false)}>
          {S.collapse}
        </button>
      )}
    </span>
  );
}

/** 비밀 키: 값을 그리지 않는다. 넣은 값은 Enter 로 보내고 곧바로 비운다. */
function SecretEditor({
  busy,
  structured,
  onSave,
}: {
  busy: boolean;
  /** 목록 · 맵 · 표 값 — 글 칸 하나로는 고칠 수 없어 파일로 고치라고 적는다(V1-21 리뷰 R-e). */
  structured: boolean;
  onSave(value: JsonValue): void | Promise<void>;
}) {
  const S = useSettingsStrings().keys;
  const [text, setText] = useState("");
  if (structured)
    return (
      <span className="flex items-center gap-2">
        <span data-secret="" className={NOTE}>
          {S.secret}
        </span>
        <span className={NOTE}>{S.secretStructured}</span>
      </span>
    );
  return (
    <span className="flex items-center gap-2">
      <span data-secret="" className={NOTE}>
        {S.secret}
      </span>
      <input
        type="password"
        aria-label={S.secretNew}
        placeholder={S.secretNew}
        autoComplete="off"
        disabled={busy}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text) {
            const value = text;
            setText("");
            void onSave(value);
          }
        }}
        className={FIELD}
      />
    </span>
  );
}
