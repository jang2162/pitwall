// 콘솔의 매개변수 값과 「쿼리로 저장」(docs/design/25-flow-plan.md 「저장한 쿼리」). 값은 SQL 글에 끼우지 않고 따로 보낸다(`db.query.execute` 의
// `params`). 친 값은 이 창의 메모리에만 있다 — 콘솔 파일이나 로그에 적지 않는다.

import { Field, NativeSelect, TextInput } from "@develma/ui";
import type { JsonValue, RpcClient } from "@pitwall/rpc-client";
import { useCallback, useRef, useState } from "react";

import { useNotify } from "../notifications/notifications";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { MONO_TEXT } from "../ui/inputs";
import { errorText } from "./flow-draft";
import { fileFrom } from "./file-name";
import { sqlNames } from "./flow-model";
import { useFlowStrings } from "./strings";

type Kind = "string" | "number" | "boolean" | "null";
export interface TypedValue {
  kind: Kind;
  text: string;
}
export type ParamValues = Record<string, JsonValue>;

/** 보낼 값. 형식에 맞지 않으면 `undefined`. */
export function valueOf({ kind, text }: TypedValue): JsonValue | undefined {
  switch (kind) {
    case "null":
      return null;
    case "boolean":
      return text === "true";
    case "string":
      return text;
    case "number": {
      const n = Number(text);
      if (text.trim() === "" || !Number.isFinite(n)) return undefined;
      // 자바스크립트의 수로 담지 못하는 정수는 글자로 보낸다. 바꾸면 다른 값이 나간다.
      return Number.isInteger(n) && !Number.isSafeInteger(n) ? text.trim() : n;
    }
  }
}

export function ParamValuesDialog({
  names,
  before,
  onAnswer,
}: {
  names: readonly string[];
  /** 이 콘솔에서 앞서 친 값. */
  before: Readonly<Record<string, TypedValue>>;
  onAnswer(typed: Record<string, TypedValue> | undefined): void;
}) {
  const F = useFlowStrings();
  const [typed, setTyped] = useState<Record<string, TypedValue>>(() =>
    Object.fromEntries(names.map((n) => [n, before[n] ?? { kind: "string", text: "" }])),
  );
  const set = (name: string, over: Partial<TypedValue>) =>
    setTyped((t) => ({ ...t, [name]: { ...t[name]!, ...over } }));
  const ok = names.every((n) => valueOf(typed[n]!) !== undefined);
  return (
    <Dialog
      size="md"
      testId="flow-query-values"
      title={F.query.values}
      onClose={() => onAnswer(undefined)}
      footer={
        <>
          <Button size="md" onClick={() => onAnswer(undefined)}>
            {F.cancel}
          </Button>
          <Button size="md" variant="primary" disabled={!ok} onClick={() => onAnswer(typed)}>
            {F.confirm.run}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="break-keep text-ui-muted-foreground">{F.query.valuesHint}</p>
        {names.map((name, i) => {
          const { kind, text } = typed[name]!;
          return (
            <Field
              key={name}
              label={`:${name}`}
              isInvalid={text !== "" && valueOf(typed[name]!) === undefined}
              errorMessage={F.confirm.inputInvalid}
            >
              <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2">
                {kind === "boolean" ? (
                  <NativeSelect
                    size="sm"
                    aria-label={`:${name}`}
                    value={text === "true" ? "true" : "false"}
                    onChange={(e) => set(name, { text: e.target.value })}
                  >
                    <option>true</option>
                    <option>false</option>
                  </NativeSelect>
                ) : (
                  <TextInput
                    size="sm"
                    autoFocus={i === 0}
                    aria-label={`:${name}`}
                    value={kind === "null" ? "" : text}
                    disabled={kind === "null"}
                    spellCheck={false}
                    onChange={(e) => set(name, { text: e.target.value })}
                  />
                )}
                <NativeSelect
                  size="sm"
                  aria-label={`${F.form.type} :${name}`}
                  value={kind}
                  onChange={(e) => set(name, { kind: e.target.value as Kind })}
                >
                  <option value="string">{F.form.typeName("string")}</option>
                  <option value="number">{F.form.typeName("number")}</option>
                  <option value="boolean">{F.form.typeName("boolean")}</option>
                  <option value="null">{F.query.nothing}</option>
                </NativeSelect>
              </div>
            </Field>
          );
        })}
      </div>
    </Dialog>
  );
}

/** 콘솔이 매개변수 값을 묻는 함수와 그 창. 취소면 `undefined`. */
export function useParamValues() {
  const [asked, setAsked] = useState<{
    names: readonly string[];
    answer(values: ParamValues | undefined): void;
  }>();
  const last = useRef<Record<string, TypedValue>>({});
  const open = useRef(false);
  const ask = useCallback(
    (names: readonly string[]) =>
      new Promise<ParamValues | undefined>((resolve) => {
        if (open.current) return resolve(undefined);
        open.current = true;
        setAsked({
          names,
          answer: (values) => {
            open.current = false;
            setAsked(undefined);
            resolve(values);
          },
        });
      }),
    [],
  );
  const element = asked && (
    <ParamValuesDialog
      names={asked.names}
      before={last.current}
      onAnswer={(typed) => {
        if (!typed) return asked.answer(undefined);
        last.current = { ...last.current, ...typed };
        asked.answer(
          Object.fromEntries(Object.entries(typed).map(([n, v]) => [n, valueOf(v) ?? null])),
        );
      }}
    />
  );
  return { ask, element };
}

type ParamKind = "text" | "number" | "integer" | "boolean";

/** 파일의 글. 머리 주석(`crates/pw-flow/src/query_file.rs`)을 붙인다. 이름의 줄바꿈은 머리를 깨므로 빈칸으로 바꾼다. */
export function queryText(
  name: string,
  connection: string | undefined,
  params: readonly (readonly [string, ParamKind])[],
  sql: string,
): string {
  // 저장한 쿼리를 열어 다시 저장하면 앞의 머리가 겹친다. 우리가 쓰는 줄만 걷는다.
  const lines = sql.split("\n");
  const at = lines.findIndex((l) => l.trim() !== "" && !l.trim().startsWith("--"));
  const head = lines.slice(0, at < 0 ? lines.length : at);
  const kept = head.filter((l) => !/^\s*--\s*@(name|connection|param)\b/.test(l));
  const body = [...kept, ...lines.slice(head.length)].join("\n").trim();
  return `${[
    `-- @name ${name.replace(/\s+/g, " ").trim()}`,
    ...(connection ? [`-- @connection ${connection}`] : []),
    ...params.map(([n, kind]) => `-- @param ${n} ${kind}`),
  ].join("\n")}\n\n${body}\n`;
}

export function SaveQueryDialog({
  calls,
  projectId,
  worktree,
  connection,
  sql,
  onClose,
}: {
  calls: Pick<RpcClient, "call">;
  projectId: string;
  worktree?: string;
  connection: string | undefined;
  sql: string;
  onClose(): void;
}) {
  const F = useFlowStrings();
  const notify = useNotify();
  const [name, setName] = useState("");
  const [typedFile, setFile] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const names = sqlNames(sql);
  const [kinds, setKinds] = useState<Record<string, ParamKind>>({});
  const file = typedFile ?? fileFrom(name);
  const valid = /^[a-z0-9_-]{1,64}$/.test(file);
  const save = async () => {
    setBusy(true);
    try {
      await calls.call("flow.saveQuery", {
        projectId,
        worktree: worktree ?? null,
        id: file,
        text: queryText(
          name,
          connection,
          names.map((n) => [n, kinds[n] ?? "text"]),
          sql,
        ),
        // 새 파일로만 저장한다. 같은 이름이 있으면 Host 가 쓰지 않는다.
        before: null,
      });
      notify({ level: "info", title: name.trim(), body: `.pitwall/queries/${file}.sql` });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      size="md"
      testId="flow-save-query"
      title={F.query.title}
      onClose={onClose}
      footer={
        <>
          <Button size="md" onClick={onClose}>
            {F.cancel}
          </Button>
          <Button
            size="md"
            variant="primary"
            disabled={busy || name.trim() === "" || !valid || sql.trim() === ""}
            onClick={() => void save()}
          >
            {F.editor.save}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={F.list.name} description={F.query.hint}>
          <TextInput size="sm" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label={F.list.file}
          description={file === "" ? F.list.fileRule : `.pitwall/queries/${file}.sql`}
          isInvalid={file !== "" && !valid}
          errorMessage={F.list.fileRule}
        >
          <TextInput
            size="sm"
            style={MONO_TEXT}
            value={file}
            spellCheck={false}
            onChange={(e) => setFile(e.target.value)}
          />
        </Field>
        {names.length > 0 && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-ui-sm font-semibold">{F.form.params}</legend>
            {names.map((n) => (
              <label key={n} className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
                <span className="truncate font-mono text-ui-sm">:{n}</span>
                <NativeSelect
                  size="sm"
                  value={kinds[n] ?? "text"}
                  onChange={(e) => setKinds((k) => ({ ...k, [n]: e.target.value as ParamKind }))}
                >
                  <option value="text">{F.form.typeName("string")}</option>
                  <option value="integer">{F.form.typeName("integer")}</option>
                  <option value="number">{F.form.typeName("number")}</option>
                  <option value="boolean">{F.form.typeName("boolean")}</option>
                </NativeSelect>
              </label>
            ))}
          </fieldset>
        )}
        {error !== undefined && (
          <p role="alert" className="break-words text-ui-danger">
            {F.query.failed}: {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
