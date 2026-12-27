// 고른 단계의 양식과, 아무 단계도 고르지 않았을 때의 흐름 설정(docs/design/25-flow-plan.md 「편집」). 그림 없이도 단계를 잇고 값을 고를 수
// 있어야 하므로 「앞 단계」 는 체크 상자 목록이다 — 여러 단계를 기다릴 수 있다.
//
// 무엇이 틀렸는지는 Host 의 검사(`problems`)만 말한다. 문제는 그 칸 아래에 붙이고, 칸을 모르는 문제는 맨 위에 둔다.

import { Checkbox, NativeSelect, Switch, TextInput } from "@develma/ui";
import type { FlowEdit, JsonValue, Problem } from "@pitwall/rpc-client";
import { Plus, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import { SelectField, TextField, useLocalText, ValueField } from "./fields";
import { UnknownHost, useSavedHosts } from "../run/ssh-fields";
import {
  type CalledFlow,
  type FlowModel,
  inputLiteral,
  listOf,
  sqlNames,
  type StepModel,
  tableOf,
  textOf,
  upstream,
} from "./flow-model";
import { agentLine } from "../mcp/agent-text";
import { isFileProblem, useFlowStrings } from "./strings";

/** 양식이 고를 수 있는 것. */
export interface Catalog {
  connections: { id: string; name: string; production: boolean }[];
  queries: { id: string; name: string; sql: string; connection: string | null }[];
  configs: { id: string; name: string }[];
  /** 읽을 수 있는 흐름. 지금 흐름도 든다. */
  flows: CalledFlow[];
  /** 저장한 `ssh` 실행 구성. */
  sshConfigs: { id: string; name: string }[];
}

export interface FormProps {
  flow: FlowModel;
  problems: readonly Problem[];
  catalog: Catalog;
  disabled: boolean;
  /** `merge` 가 같은 고침이 잇달으면 되돌리기 하나가 된다. */
  onEdit(edits: FlowEdit[], merge?: string): Promise<void>;
  /** 부르는 흐름의 탭을 연다. */
  onOpenFlow?(flow: { id: string; name: string }): void;
}

const OPS = [">", ">=", "<", "<=", "==", "!="] as const;

/** 비교할 값: 수와 참 · 거짓으로 적힌 것은 그 꼴로 둔다. 크고 작음은 수끼리만 견준다(crates/pw-flow/src/file.rs `When::holds`). */
export function literal(text: string): JsonValue {
  if (text === "true" || text === "false") return text === "true";
  return text.trim() !== "" && String(Number(text)) === text ? Number(text) : text;
}

/** 목록 칸의 번호(`args[2]`)를 뺀 칸 이름. */
const plain = (field: string) => field.replace(/\[\d+\]$/, "");

/** 지금 양식에 그 칸이 보이는가. 보이지 않는 칸의 문제는 맨 위에서 말한다. */
function hasField({ kind, raw, writes }: StepModel, field: string): boolean {
  if (["when", "when.value", "needs"].includes(field)) return true;
  if (kind === "unknown") return false;
  if (kind === "confirm") return ["message", "show"].includes(field);
  if (kind === "flow") return field === "flow" || field.startsWith("inputs");
  if (field === "timeout") return true;
  if (kind === "ssh")
    return ["host", "script", "args", "env", "run", "profile", "output"].includes(field);
  if (kind === "command")
    return (
      ["stdin", "output"].includes(field) ||
      (raw.run === undefined
        ? ["program", "cwd", "args", "env"].includes(field)
        : ["run", "profile"].includes(field))
    );
  return (
    ["connection", "params", raw.query === undefined ? "sql" : "query"].includes(field) ||
    (field === "batch" && (writes || raw.batch !== undefined)) ||
    (field === "expect_rows" && writes) ||
    (field.startsWith("params.") && paramNames(raw, "").includes(field.slice("params.".length)))
  );
}

/** SQL 에 있는 이름과, 이제 SQL 에 없지만 적혀 있는 이름. `saved` 는 저장한 쿼리의 글. */
const paramNames = (raw: StepModel["raw"], saved: string): string[] => [
  ...new Set([
    ...sqlNames(raw.query === undefined ? textOf(raw.sql) : saved),
    ...Object.keys(tableOf(raw.params)),
  ]),
];

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-ui-sm font-semibold">{label}</legend>
      {children}
    </fieldset>
  );
}

const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-ui-sm break-keep text-ui-muted-foreground">{children}</p>
);

export function StepForm({
  step,
  flow,
  problems,
  catalog,
  disabled,
  onEdit,
  onOpenFlow,
  onRemove,
}: FormProps & { step: StepModel; onRemove(): void }) {
  const F = useFlowStrings();
  const { raw } = step;
  const mine = problems.filter((p) => p.step === step.id);
  /** 그 칸의 문제. */
  const wrong = (...fields: string[]): string | undefined => {
    const found = mine.filter(
      (p) => p.blocks && p.field !== null && fields.includes(plain(p.field)),
    );
    return found.length > 0 ? found.map((p) => F.problem(p, flow.steps)).join(" ") : undefined;
  };
  const set = (path: string[], value: JsonValue, merge = false) =>
    onEdit(
      [{ op: "set", step: step.id, path, value }],
      merge ? `${step.id}.${path.join(".")}` : undefined,
    );
  const swap = (keys: Record<string, JsonValue>) =>
    onEdit(
      Object.entries(keys).map(([key, value]) => ({
        op: "set" as const,
        step: step.id,
        path: [key],
        value,
      })),
    );
  const text = (key: string, more: { empty?: string } = {}) => ({
    value: textOf(raw[key]),
    onCommit: (next: string) => set([key], next === "" ? (more.empty ?? null) : next, true),
    disabled,
  });
  const value = { flow, step, disabled };
  const kind =
    step.kind === "query" ? (
      <QueryFields {...{ step, flow, catalog, disabled, set, swap, text, wrong, value }} />
    ) : step.kind === "command" ? (
      <CommandFields {...{ step, flow, catalog, disabled, set, swap, text, wrong, value }} />
    ) : step.kind === "ssh" ? (
      <SshStepFields {...{ step, flow, catalog, disabled, set, swap, text, wrong, value }} />
    ) : step.kind === "flow" ? (
      <CallFields
        {...{ step, flow, catalog, disabled, set, swap, text, wrong, value, onOpenFlow }}
      />
    ) : step.kind === "confirm" ? (
      <ConfirmFields {...{ step, flow, catalog, disabled, set, swap, text, wrong, value }} />
    ) : null;
  const when = tableOf(raw.when);
  const afterSteps = flow.steps.filter(
    (s) => s.id !== step.id && !upstream(flow.steps, s.id).has(step.id),
  );
  const whenError = wrong("when", "when.value");
  const needsError = wrong("needs");
  const timeoutError = wrong("timeout");
  // 칸이 말하는 것은 맨 위에 되풀이하지 않는다.
  const rest = mine.filter(
    (p) => !(p.blocks && p.field !== null && hasField(step, plain(p.field))),
  );
  return (
    <div
      className="flex flex-col gap-3 p-3"
      data-testid="flow-form"
      data-step={step.id}
      role="group"
      aria-label={step.title}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-ui-base font-semibold">{F.kind(step.kind)}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={F.form.remove}
          title={F.form.remove}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 size={13} aria-hidden />
        </Button>
      </div>
      {rest.map((p, i) => (
        <p
          key={i}
          role={p.blocks ? "alert" : undefined}
          data-testid="flow-form-problem"
          className={`break-keep ${p.blocks ? "text-ui-danger" : "text-ui-warning"}`}
        >
          {F.problem(p, flow.steps)}
        </p>
      ))}
      <TextField label={F.form.name} {...text("name")} placeholder={step.id} />
      {(afterSteps.length > 0 || needsError) && (
        <Group label={F.form.before}>
          {afterSteps.map((s) => (
            <Checkbox
              key={s.id}
              isSelected={step.needs.includes(s.id)}
              isDisabled={disabled}
              onChange={(on: boolean) => {
                const needs = on ? [...step.needs, s.id] : step.needs.filter((n) => n !== s.id);
                void set(["needs"], needs.length > 0 ? needs : null);
              }}
            >
              {s.title}
            </Checkbox>
          ))}
          {needsError ? (
            <p role="alert" className="text-ui-sm text-ui-danger">
              {needsError}
            </p>
          ) : (
            <Hint>{F.form.beforeHint}</Hint>
          )}
        </Group>
      )}
      {(step.needs.length > 0 || flow.inputs.length > 0 || raw.when !== undefined) && (
        <>
          <ValueField
            {...value}
            label={F.form.when}
            none={F.form.always}
            typed={false}
            value={textOf(when.value)}
            error={whenError}
            onCommit={(next) =>
              set(
                ["when"],
                next === null ? null : { value: next, op: when.op ?? ">", than: when.than ?? 0 },
              )
            }
          />
          {raw.when !== undefined && (
            <div className="-mt-1.5 grid grid-cols-[72px_minmax(0,1fr)] gap-2">
              <NativeSelect
                size="sm"
                aria-label={F.form.whenOp}
                value={textOf(when.op)}
                disabled={disabled}
                onChange={(e) => void set(["when"], { ...when, op: e.target.value })}
              >
                {OPS.map((op) => (
                  <option key={op}>{op}</option>
                ))}
              </NativeSelect>
              <Plain
                label={F.form.whenThan}
                value={String(when.than ?? "")}
                disabled={disabled}
                onCommit={(next) => set(["when"], { ...when, than: literal(next) }, true)}
              />
            </div>
          )}
        </>
      )}
      {kind}
      {step.kind !== "confirm" && step.kind !== "flow" && (
        <TextField
          label={F.form.timeout}
          description={step.kind === "ssh" ? F.form.timeoutSsh : F.form.timeoutHint}
          error={timeoutError}
          mono
          {...text("timeout")}
        />
      )}
    </div>
  );
}

function Plain({
  label,
  value,
  onCommit,
  disabled,
}: {
  label: string;
  value: string;
  onCommit(text: string): Promise<void> | void;
  disabled: boolean;
}) {
  const [text, change] = useLocalText(value, onCommit);
  return (
    <TextInput
      size="sm"
      aria-label={label}
      value={text}
      disabled={disabled}
      onChange={(e) => change(e.target.value)}
    />
  );
}

interface KindProps {
  step: StepModel;
  flow: FlowModel;
  catalog: Catalog;
  disabled: boolean;
  set(path: string[], value: JsonValue, merge?: boolean): Promise<void>;
  /** 함께 바뀌어야 하는 칸. 되돌리기도 하나다. */
  swap(keys: Record<string, JsonValue>): Promise<void>;
  text(
    key: string,
    more?: { empty?: string },
  ): { value: string; onCommit(text: string): Promise<void>; disabled: boolean };
  wrong(...fields: string[]): string | undefined;
  value: { flow: FlowModel; step: StepModel; disabled: boolean };
}

/** 적힌 값이 목록에 없어도 고르는 칸에 보인다 — 없는 이름이 첫 항목으로 바뀌어 보이지 않게. */
function Unknown({ value, known }: { value: string; known: readonly string[] }) {
  return value !== "" && !known.includes(value) ? <option value={value}>{value}</option> : null;
}

function QueryFields({ step, catalog, disabled, set, swap, text, wrong, value }: KindProps) {
  const F = useFlowStrings();
  const { raw, writes } = step;
  const saved = raw.query === undefined ? undefined : textOf(raw.query);
  const sql =
    saved === undefined
      ? textOf(raw.sql)
      : (catalog.queries.find((q) => q.id === saved)?.sql ?? "");
  const params = tableOf(raw.params);
  const names = paramNames(raw, sql);
  const batch = textOf(raw.batch);
  const connection = textOf(raw.connection);
  const paramsError = wrong("params");
  return (
    <>
      <SelectField
        label={F.form.connection}
        value={connection}
        disabled={disabled}
        error={wrong("connection")}
        onChange={(next) => void set(["connection"], next)}
      >
        <option value="">{F.choose}</option>
        {catalog.connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        <Unknown value={connection} known={catalog.connections.map((c) => c.id)} />
      </SelectField>
      {(catalog.queries.length > 0 || saved !== undefined) && (
        <SelectField
          label={F.form.sqlFrom}
          value={saved ?? ""}
          disabled={disabled}
          error={wrong("query")}
          onChange={(next) => {
            // 둘 가운데 하나만 적는다. 저장한 쿼리에서 돌아오면 그 글에서 이어 쓴다.
            void swap(next === "" ? { query: null, sql } : { sql: null, query: next });
          }}
        >
          <option value="">{F.form.sqlHere}</option>
          {catalog.queries.map((q) => (
            <option key={q.id} value={q.id}>
              {q.name}
            </option>
          ))}
          <Unknown value={saved ?? ""} known={catalog.queries.map((q) => q.id)} />
        </SelectField>
      )}
      {saved === undefined ? (
        <TextField
          label={F.form.sql}
          description={F.form.sqlHint}
          error={wrong("sql")}
          rows={6}
          mono
          {...text("sql", { empty: "" })}
        />
      ) : (
        <pre className="max-h-40 overflow-auto rounded-sm border border-ui-border bg-ui-background p-2 font-mono text-ui-sm whitespace-pre-wrap select-text">
          {sql}
        </pre>
      )}
      <Switch
        isSelected={writes}
        isDisabled={disabled}
        onChange={(on: boolean) => void set(["access"], on ? "write" : null)}
      >
        {F.form.access}
      </Switch>
      {writes && <Hint>{F.form.accessHint}</Hint>}
      {(writes || batch !== "") && (
        <ValueField
          {...value}
          label={F.form.batch}
          description={F.form.batchHint}
          none={F.form.batchNone}
          lists
          typed={false}
          value={batch}
          error={wrong("batch")}
          onCommit={(next) => set(["batch"], next)}
        />
      )}
      {names.length > 0 && (
        <Group label={F.form.params}>
          {names.map((name) => (
            <ValueField
              key={name}
              {...value}
              label={`:${name}`}
              item={batch !== ""}
              value={
                typeof params[name] === "string"
                  ? params[name]
                  : JSON.stringify(params[name] ?? "").replace(/^""$/, "")
              }
              error={wrong(`params.${name}`)}
              onCommit={(next) => set(["params", name], next, true)}
            />
          ))}
          {paramsError && (
            <p role="alert" className="text-ui-sm text-ui-danger">
              {paramsError}
            </p>
          )}
        </Group>
      )}
      {writes && (
        <RowCount
          label={batch === "" ? F.form.expect : F.form.expectEach}
          description={F.form.expectHint}
          value={typeof raw.expect_rows === "number" ? String(raw.expect_rows) : ""}
          error={wrong("expect_rows")}
          disabled={disabled}
          onCommit={(next) => set(["expect_rows"], next, true)}
        />
      )}
    </>
  );
}

/** 수만 받는 칸. 비우면 정하지 않은 것이다. 수가 아닌 글은 적지 않고 치던 대로 둔다. */
function RowCount({
  onCommit,
  ...rest
}: {
  label: string;
  description: string;
  value: string;
  error?: string;
  disabled: boolean;
  onCommit(value: number | null): Promise<void>;
}) {
  return (
    <TextField
      {...rest}
      placeholder="1"
      onCommit={(next) => {
        if (next === "") return onCommit(null);
        return /^\d{1,9}$/.test(next) ? onCommit(Number(next)) : undefined;
      }}
    />
  );
}

function CommandFields({ step, catalog, disabled, set, swap, text, wrong, value }: KindProps) {
  const F = useFlowStrings();
  const { raw } = step;
  const saved = raw.run === undefined ? undefined : textOf(raw.run);
  const output = raw.output === "json" || raw.output === "none" ? raw.output : "text";
  return (
    <>
      {(catalog.configs.length > 0 || saved !== undefined) && (
        <SelectField
          label={F.form.commandFrom}
          value={saved ?? ""}
          disabled={disabled}
          error={wrong("run", "profile")}
          onChange={(next) => {
            void swap(
              next === ""
                ? { run: null, profile: null, program: "" }
                : { program: null, args: null, env: null, cwd: null, run: next },
            );
          }}
        >
          <option value="">{F.form.commandHere}</option>
          {catalog.configs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <Unknown value={saved ?? ""} known={catalog.configs.map((c) => c.id)} />
        </SelectField>
      )}
      {saved === undefined && (
        <>
          <TextField
            label={F.form.program}
            error={wrong("program", "cwd")}
            mono
            {...text("program", { empty: "" })}
          />
          <TextField
            label={F.form.args}
            description={F.form.argsHint}
            error={wrong("args", "env")}
            rows={4}
            mono
            disabled={disabled}
            value={listOf(raw.args).join("\n")}
            onCommit={(next) => set(["args"], next === "" ? null : next.split("\n"), true)}
          />
        </>
      )}
      <Switch
        isSelected={raw.allow_leading_dash === true}
        isDisabled={disabled}
        onChange={(on: boolean) => void set(["allow_leading_dash"], on ? true : null)}
      >
        {F.form.dash}
      </Switch>
      <ValueField
        {...value}
        label={F.form.stdin}
        none={F.none}
        value={textOf(raw.stdin)}
        error={wrong("stdin")}
        onCommit={(next) => set(["stdin"], next, true)}
      />
      <SelectField
        label={F.form.output}
        value={output}
        disabled={disabled}
        error={wrong("output")}
        onChange={(next) => void set(["output"], next === "text" ? null : next)}
      >
        {(["text", "json", "none"] as const).map((k) => (
          <option key={k} value={k}>
            {F.form.outputKind(k)}
          </option>
        ))}
      </SelectField>
    </>
  );
}

function SshStepFields({ step, catalog, disabled, set, swap, text, wrong }: KindProps) {
  const F = useFlowStrings();
  const hosts = useSavedHosts();
  const { raw } = step;
  const saved = raw.run === undefined ? undefined : textOf(raw.run);
  const host = textOf(raw.host);
  const output = raw.output === "json" || raw.output === "none" ? raw.output : "text";
  return (
    <>
      {(catalog.sshConfigs.length > 0 || saved !== undefined) && (
        <SelectField
          label={F.form.commandFrom}
          value={saved ?? ""}
          disabled={disabled}
          error={wrong("run", "profile")}
          onChange={(next) =>
            void swap(
              next === ""
                ? { run: null, profile: null, host: "", script: "" }
                : { host: null, script: null, args: null, env: null, run: next },
            )
          }
        >
          <option value="">{F.form.scriptHere}</option>
          {catalog.sshConfigs.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <Unknown value={saved ?? ""} known={catalog.sshConfigs.map((c) => c.id)} />
        </SelectField>
      )}
      {saved === undefined && (
        <>
          <SelectField
            label={F.form.host}
            value={host}
            disabled={disabled}
            error={wrong("host")}
            onChange={(next) => void set(["host"], next)}
          >
            <option value="">{F.choose}</option>
            {hosts?.map((h) => (
              <option key={h.name} value={h.name}>
                {h.access?.production ? F.form.productionHost(h.name) : h.name}
              </option>
            ))}
            <Unknown value={host} known={hosts?.map((h) => h.name) ?? []} />
          </SelectField>
          {host !== "" && hosts?.every((h) => h.name !== host) && <UnknownHost />}
          <TextField
            label={F.form.script}
            description={F.form.scriptHint}
            error={wrong("script")}
            rows={5}
            mono
            {...text("script", { empty: "" })}
          />
          <TextField
            label={F.form.args}
            description={F.form.argsHint}
            error={wrong("args", "env")}
            rows={3}
            mono
            disabled={disabled}
            value={listOf(raw.args).join("\n")}
            onCommit={(next) => set(["args"], next === "" ? null : next.split("\n"), true)}
          />
        </>
      )}
      <Switch
        isSelected={raw.allow_leading_dash === true}
        isDisabled={disabled}
        onChange={(on: boolean) => void set(["allow_leading_dash"], on ? true : null)}
      >
        {F.form.dash}
      </Switch>
      <SelectField
        label={F.form.output}
        value={output}
        disabled={disabled}
        error={wrong("output")}
        onChange={(next) => void set(["output"], next === "text" ? null : next)}
      >
        {(["text", "json", "none"] as const).map((k) => (
          <option key={k} value={k}>
            {F.form.outputKind(k)}
          </option>
        ))}
      </SelectField>
    </>
  );
}

function CallFields({
  step,
  catalog,
  disabled,
  set,
  swap,
  wrong,
  value,
  onOpenFlow,
}: KindProps & Pick<FormProps, "onOpenFlow">) {
  const F = useFlowStrings();
  const id = textOf(step.raw.flow);
  const flow = catalog.flows.find((f) => f.id === id);
  const inputs = tableOf(step.raw.inputs);
  return (
    <>
      <SelectField
        label={F.flow}
        value={id}
        disabled={disabled}
        error={wrong("flow")}
        // 다른 흐름의 입력은 뜻이 다르다. 남겨 두면 모르는 입력이 된다.
        onChange={(next) => void swap({ flow: next, inputs: null })}
      >
        <option value="">{F.choose}</option>
        {catalog.flows.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
        <Unknown value={id} known={catalog.flows.map((f) => f.id)} />
      </SelectField>
      {flow && (
        <div className="flex flex-col items-start gap-1.5">
          <Hint>{F.form.callHint}</Hint>
          {onOpenFlow && <Button onClick={() => onOpenFlow(flow)}>{F.form.openFlow}</Button>}
        </div>
      )}
      {flow && flow.inputs.length > 0 && (
        <Group label={F.form.inputs}>
          {flow.inputs.map((i) => (
            <ValueField
              key={i.id}
              {...value}
              label={i.label}
              value={
                typeof inputs[i.id] === "string"
                  ? textOf(inputs[i.id])
                  : JSON.stringify(inputs[i.id] ?? "").replace(/^""$/, "")
              }
              error={wrong(`inputs.${i.id}`)}
              onCommit={(next) =>
                set(["inputs", i.id], next === null ? null : inputLiteral(i.type, next), true)
              }
            />
          ))}
        </Group>
      )}
    </>
  );
}

function ConfirmFields({ step, disabled, set, text, wrong, value }: KindProps) {
  const F = useFlowStrings();
  const show = listOf(step.raw.show);
  const put = (next: string[], merge = false) =>
    set(["show"], next.length > 0 ? next : null, merge);
  return (
    <>
      <TextField
        label={F.form.message}
        error={wrong("message")}
        rows={2}
        {...text("message", { empty: "" })}
      />
      <Group label={F.form.show}>
        {[...show, ""].map((one, i) => (
          <ValueField
            key={i}
            {...value}
            label={`${F.form.show} ${i + 1}`}
            none={F.none}
            value={one}
            disabled={disabled}
            onCommit={(next) =>
              put(
                next === null
                  ? show.filter((_, at) => at !== i)
                  : i < show.length
                    ? show.map((s, at) => (at === i ? next : s))
                    : [...show, next],
                true,
              )
            }
          />
        ))}
        {wrong("show") && (
          <p role="alert" className="text-ui-sm text-ui-danger">
            {wrong("show")}
          </p>
        )}
      </Group>
    </>
  );
}

const INPUT_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const INPUT_TYPES = ["string", "integer", "number", "boolean"] as const;

/** 흐름의 이름과 입력값. */
export function FlowSettings({ flow, problems, disabled, onEdit }: FormProps) {
  const F = useFlowStrings();
  const [id, setId] = useState("");
  const taken = flow.inputs.some((i) => i.id === id);
  const set = (path: string[], value: JsonValue, merge = false) =>
    onEdit([{ op: "set", step: null, path, value }], merge ? path.join(".") : undefined);
  return (
    <div
      className="flex flex-col gap-3 p-3"
      data-testid="flow-settings"
      role="group"
      aria-label={F.editor.settings}
    >
      <h2 className="text-ui-base font-semibold">{F.editor.settings}</h2>
      {problems
        .filter((p) => p.step === null)
        .map((p, i) => (
          <p
            key={i}
            role={p.blocks ? "alert" : undefined}
            className={`break-keep ${p.blocks ? "text-ui-danger" : "text-ui-warning"}`}
          >
            {F.problem(p, flow.steps)}
            {isFileProblem(p.code) && (
              <span
                className="mt-1 block text-ui-sm break-words text-ui-muted-foreground"
                lang="en"
              >
                {agentLine(p.message, 300)}
              </span>
            )}
          </p>
        ))}
      <TextField
        label={F.form.name}
        value={flow.name}
        disabled={disabled}
        onCommit={(next) => set(["name"], next, true)}
      />
      <TextField
        label={F.form.description}
        value={flow.description}
        rows={2}
        disabled={disabled}
        onCommit={(next) => set(["description"], next === "" ? null : next, true)}
      />
      <Group label={F.form.inputs}>
        {flow.inputs.map((input) => (
          <div
            key={input.id}
            role="group"
            aria-label={input.id}
            className="flex flex-col gap-2 border-b border-ui-border pb-2"
          >
            <div className="flex items-center justify-between">
              <span className="truncate font-mono text-ui-sm">{input.id}</span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`${F.form.removeInput}: ${input.id}`}
                title={F.form.removeInput}
                disabled={disabled}
                onClick={() => void set(["inputs", input.id], null)}
              >
                <Trash2 size={13} aria-hidden />
              </Button>
            </div>
            <TextField
              label={F.form.inputLabel}
              value={input.label === input.id ? "" : input.label}
              placeholder={input.id}
              disabled={disabled}
              onCommit={(next) =>
                set(["inputs", input.id, "label"], next === "" ? null : next, true)
              }
            />
            <SelectField
              label={F.form.type}
              value={input.type}
              disabled={disabled}
              onChange={(next) => void set(["inputs", input.id, "type"], next)}
            >
              {INPUT_TYPES.map((k) => (
                <option key={k} value={k}>
                  {F.form.typeName(k)}
                </option>
              ))}
            </SelectField>
            <TextField
              label={F.form.inputDefault}
              value={input.default === undefined ? "" : String(input.default)}
              disabled={disabled}
              onCommit={(next) =>
                set(
                  ["inputs", input.id, "default"],
                  next === "" ? null : input.type === "string" ? next : literal(next),
                  true,
                )
              }
            />
            <Checkbox
              isSelected={input.required}
              isDisabled={disabled}
              onChange={(on: boolean) =>
                void set(["inputs", input.id, "required"], on ? true : null)
              }
            >
              {F.form.inputRequired}
            </Checkbox>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <TextInput
            size="sm"
            aria-label={F.form.inputId}
            placeholder={F.form.inputId}
            value={id}
            disabled={disabled}
            spellCheck={false}
            onChange={(e) => setId(e.target.value)}
          />
          <Button
            disabled={disabled || taken || !INPUT_ID.test(id)}
            onClick={() => void set(["inputs", id], { type: "string" }).then(() => setId(""))}
          >
            <Plus size={12} aria-hidden />
            {F.form.addInput}
          </Button>
        </div>
      </Group>
    </div>
  );
}
