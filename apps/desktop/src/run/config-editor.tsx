// 실행 구성 편집(17-m6-plan M6-07 ③ — 10-ui.md 「다이얼로그 · 팝업 목록」 의 「실행 구성 편집(폼 + TOML 보기)」).
//
// - 폼은 스키마에서(config-form.ts — `RunConfig` 의 `oneOf` 갈래), 상태는 react-hook-form(10-ui.md 「UI 스택」 의 폼 행).
// - 「TOML 보기」 는 읽기 전용이고 **저장하면 생길 글 그대로**다(`run.config.preview` — 저장과 같은 `pw_run::config::plan`, 주석 ·
//   모르는 키를 지킨 결과).
// - 저장은 `run.config.save` 하나(공유 `.pitwall/run/<id>.toml` · 개인 `<id>.local.toml` 고르기). 그 프로젝트 창이 저장한 구성은
//   Host 가 「사람이 본 구성」 으로 기록한다(M6-07 ④ — 처음 띄울 때 묻지 않는다). 지우기는 `run.config.delete`(git 이 추적하는 개인
//   파일이면 Host 가 거절한다 — ⑤).
// - 감지된 태스크의 「구성으로 저장」 은 그 태스크의 구성 값으로 새 구성 편집을 연다(`openRunConfigEditor`).

import {
  Alert,
  Field,
  NativeSelect,
  Radio,
  RadioGroup,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Textarea,
  TextInput,
} from "@develma/ui";
import type { RunConfig } from "@pitwall/rpc-client";
import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { MONO_TEXT } from "../ui/inputs";
import {
  canWaitReady,
  configOf,
  loadSaveSchema,
  missingRequired,
  type RunConfigForm,
  type RunFieldSpec,
  type RunFormSchema,
  runFormSchema,
  runsHere,
  shownFields,
} from "./config-form";
import { errorText, type RunConfigs, windowRunConfigs } from "./run-configs";
import { PlacesDialog } from "./places";
import { SshFields } from "./ssh-fields";
import { useRunStrings } from "./strings";

const HINT = "text-ui-sm text-ui-muted-foreground";

/** 편집기를 여는 값. */
export interface RunEditorOpen {
  /** 새 구성이면 참(id 를 고칠 수 있다). */
  creating: boolean;
  form: RunConfigForm;
  /** 편집을 시작한 구성 — 폼 밖의 칸(프로필 · `[debug]`)을 그대로 보낸다. */
  kept?: RunConfig;
}

const editorStore = createStore<{ open: RunEditorOpen | undefined }>()(() => ({
  open: undefined,
}));

/** 구성 편집을 연다(실행 선택기 · 액션 · 감지된 태스크의 「구성으로 저장」). */
export function openRunConfigEditor(open: RunEditorOpen): void {
  editorStore.setState({ open });
}

/** 시험: 떠 있는 편집기를 닫는다. */
export function closeRunConfigEditor(): void {
  editorStore.setState({ open: undefined });
}

/** 이 창의 구성 편집기. 열린 것이 없으면 그리지 않는다. */
export function RunConfigEditorHost({ configs = windowRunConfigs() }: { configs?: RunConfigs }) {
  const open = useStore(editorStore, (s) => s.open);
  const [schema, setSchema] = useState<RunFormSchema>();
  const [schemaError, setSchemaError] = useState<string>();
  useEffect(() => {
    if (!open || schema) return;
    let live = true;
    loadSaveSchema()
      .then((params) => live && setSchema(runFormSchema(params)))
      .catch((e: unknown) => live && setSchemaError(errorText(e)));
    return () => {
      live = false;
    };
  }, [open, schema]);
  if (!open) return null;
  // 스키마를 읽기 전에는 그리지 않는다 — 고르기 칸의 처음 값이 그 칸의 선택지가 생기기 전에 걸리면 사라진다.
  if (!schema)
    return schemaError ? (
      <p role="alert" className="text-ui-danger">
        {schemaError}
      </p>
    ) : null;
  return (
    <RunConfigEditor
      key={`${open.form.id}:${open.creating}`}
      open={open}
      schema={schema}
      schemaError={schemaError}
      configs={configs}
      onClose={() => editorStore.setState({ open: undefined })}
    />
  );
}

export function RunConfigEditor({
  open,
  schema,
  schemaError,
  configs,
  onClose,
}: {
  open: RunEditorOpen;
  schema: RunFormSchema;
  schemaError?: string;
  configs: RunConfigs;
  onClose(): void;
}) {
  const R = useRunStrings();
  const T = R.editor;
  const [placesOpen, setPlacesOpen] = useState(false);
  const { register, control, watch, getValues, setValue, handleSubmit } = useForm<RunConfigForm>({
    defaultValues: open.form,
  });
  const env = useFieldArray({ control, name: "env" });
  const type = watch("type");
  const location = watch("location");
  const readyBy = watch("ready.by");
  const [view, setView] = useState<"form" | "toml">("form");
  const [toml, setToml] = useState<{ path: string; text: string } | { error: string }>();
  const [failure, setFailure] = useState<string>();
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const kind = useMemo(() => schema?.kinds.find((k) => k.type === type), [schema, type]);
  const place = configs.place();

  const params = () => {
    const form = getValues();
    return {
      projectId: place!.projectId,
      worktree: place!.worktree,
      id: form.id.trim(),
      config: configOf(form, schema!, open.kept),
      location: form.location,
    };
  };

  const showToml = async () => {
    setView("toml");
    if (!place || !schema) return;
    setToml(undefined);
    try {
      const preview = await place.client.call("run.config.preview", params());
      setToml({ path: preview.path, text: preview.text });
    } catch (e) {
      setToml({ error: errorText(e) });
    }
  };

  const save = handleSubmit(async (form) => {
    if (!place || !schema) return;
    const empty = missingRequired(form, schema);
    setMissing(empty);
    if (empty.length > 0) {
      setView("form");
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      const p = params();
      await place.client.call("run.config.save", p);
      configs.select({ id: p.id, profile: null });
      await configs.reload();
      onClose();
    } catch (e) {
      setFailure(T.saveFailed(errorText(e)));
    } finally {
      setBusy(false);
    }
  });

  const remove = async () => {
    if (!place) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await place.client.call("run.config.delete", {
        projectId: place.projectId,
        worktree: place.worktree,
        id: open.form.id,
      });
      await configs.reload();
      onClose();
    } catch (e) {
      setFailure(T.deleteFailed(errorText(e)));
    } finally {
      setBusy(false);
    }
  };

  // 앱이 이름을 준 칸. 나머지는 파일의 키 그대로 보인다.
  const labels: Readonly<Record<string, string>> = {
    id: T.id,
    name: T.name,
    cwd: T.cwd,
    program: T.program,
    args: T.args,
    readyPort: T.portNumber,
    readyLog: T.readyPattern,
    host: R.ssh.host,
    script: R.ssh.script,
  };
  const label = (key: string) => labels[key] ?? key;
  const problem = (key: string) =>
    missing.includes(key)
      ? {
          isInvalid: true,
          errorMessage: (
            <span role="alert" data-missing={key}>
              {key === "readyPort" ? T.portInvalid : T.required(label(key))}
            </span>
          ),
        }
      : {};

  const kindField = (field: RunFieldSpec) => (
    <Field
      key={`${type}:${field.key}`}
      label={label(field.key)}
      isRequired={field.required}
      description={field.kind === "list" ? T.listHint : undefined}
      {...problem(field.key)}
    >
      {field.kind === "enum" ? (
        <NativeSelect
          size="sm"
          data-field={field.key}
          {...register(`kind.${field.key}`)}
          defaultValue={field.values[0]}
        >
          {field.nullable && <option value="" />}
          {field.values.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </NativeSelect>
      ) : field.kind === "list" ? (
        <Textarea
          size="sm"
          rows={2}
          style={MONO_TEXT}
          data-field={field.key}
          {...register(`kind.${field.key}`)}
        />
      ) : (
        <TextInput
          size="sm"
          style={MONO_TEXT}
          data-field={field.key}
          {...register(`kind.${field.key}`)}
        />
      )}
    </Field>
  );

  const kept = open.kept && (open.kept.profiles || open.kept.debug);

  return (
    <Dialog
      size="lg"
      testId="run-config-editor"
      title={open.creating ? T.titleNew : T.titleEdit(open.form.name || open.form.id)}
      onClose={onClose}
      footer={
        <>
          {!open.creating && (
            <Button
              variant="danger"
              size="md"
              className="mr-auto"
              disabled={busy}
              onClick={() => void remove()}
            >
              {T.remove}
            </Button>
          )}
          <Button size="md" onClick={onClose}>
            {T.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={busy || !schema || !place}
            onClick={() => void save()}
          >
            {T.save}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Tabs
          selectedKey={view}
          onSelectionChange={(key) => (key === "toml" ? void showToml() : setView("form"))}
        >
          <TabList
            aria-label={open.creating ? T.titleNew : T.titleEdit(open.form.name || open.form.id)}
          >
            <Tab id="form">{T.form}</Tab>
            <Tab id="toml">{T.toml}</Tab>
          </TabList>
          {/* 폼은 늘 그려 두고 숨긴다 — TOML 을 보고 돌아와도 제어하지 않는 칸의 값이 남게. */}
          <TabPanel id="form" shouldForceMount className={view === "form" ? "" : "hidden"}>
            <form
              className="flex flex-col gap-3"
              autoComplete="off"
              data-testid="run-config-form"
              onSubmit={(e) => void save(e)}
            >
              <div className="grid grid-cols-2 gap-3">
                <Field label={T.name} isRequired {...problem("name")}>
                  <TextInput size="sm" data-field="name" autoFocus {...register("name")} />
                </Field>
                <Field label={T.id} isRequired description={T.idHint} {...problem("id")}>
                  <TextInput
                    size="sm"
                    style={MONO_TEXT}
                    data-field="id"
                    readonly={!open.creating}
                    {...register("id")}
                  />
                </Field>
              </div>
              <Field
                label={T.type}
                description={
                  type === "command"
                    ? T.commandHint
                    : type === "ssh"
                      ? R.ssh.hint
                      : kind?.description
                }
              >
                <NativeSelect size="sm" data-field="type" {...register("type")}>
                  {schema.kinds.map((k) => (
                    <option key={k.type} value={k.type} title={k.description}>
                      {k.type}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {type === "ssh" ? (
                <SshFields
                  register={register}
                  watch={watch}
                  setValue={setValue}
                  problem={problem}
                />
              ) : (
                kind && shownFields(kind).map(kindField)
              )}
              {runsHere(type) && (
                <Field label={T.cwd} description={T.cwdHint}>
                  <TextInput size="sm" style={MONO_TEXT} data-field="cwd" {...register("cwd")} />
                </Field>
              )}
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 font-medium">{T.env}</legend>
                {env.fields.map((field, i) => (
                  <div key={field.id} className="flex items-center gap-1" data-env-row={i}>
                    <TextInput
                      size="sm"
                      className="min-w-0 flex-1"
                      style={MONO_TEXT}
                      aria-label={T.envName}
                      placeholder={T.envName}
                      {...register(`env.${i}.name`)}
                    />
                    <TextInput
                      size="sm"
                      className="min-w-0 flex-1"
                      style={MONO_TEXT}
                      aria-label={T.envValue}
                      placeholder={T.envValue}
                      {...register(`env.${i}.value`)}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      muted
                      aria-label={T.envRemove(getValues(`env.${i}.name`))}
                      onClick={() => env.remove(i)}
                    >
                      <X size={13} aria-hidden />
                    </Button>
                  </div>
                ))}
                <Button className="self-start" onClick={() => env.append({ name: "", value: "" })}>
                  {T.envAdd}
                </Button>
              </fieldset>
              <Field label={T.envFile} description={T.envFileHint}>
                <Textarea
                  size="sm"
                  rows={2}
                  style={MONO_TEXT}
                  data-field="envFile"
                  {...register("envFile")}
                />
              </Field>
              {runsHere(type) && (
                <Field label={T.before} description={T.beforeHint}>
                  <Textarea
                    size="sm"
                    rows={2}
                    style={MONO_TEXT}
                    data-field="before"
                    {...register("before")}
                  />
                </Field>
              )}
              {canWaitReady(type) && (
                <fieldset className="flex flex-col gap-2" data-testid="run-editor-ready">
                  <div className="grid grid-cols-3 items-start gap-3">
                    <Field label={T.ready}>
                      <NativeSelect size="sm" data-field="readyBy" {...register("ready.by")}>
                        <option value="none">{T.readyNone}</option>
                        <option value="port">{T.readyPort}</option>
                        <option value="log">{T.readyLog}</option>
                      </NativeSelect>
                    </Field>
                    {readyBy === "port" && (
                      <Field label={T.portNumber} isRequired {...problem("readyPort")}>
                        <TextInput
                          size="sm"
                          style={MONO_TEXT}
                          inputMode="numeric"
                          data-field="readyPort"
                          {...register("ready.port")}
                        />
                      </Field>
                    )}
                    {readyBy === "log" && (
                      <Field label={T.readyPattern} isRequired {...problem("readyLog")}>
                        <TextInput
                          size="sm"
                          style={MONO_TEXT}
                          data-field="readyLog"
                          {...register("ready.log")}
                        />
                      </Field>
                    )}
                    {readyBy !== "none" && (
                      <Field label={T.readyTimeout} description={T.readyTimeoutHint}>
                        <TextInput
                          size="sm"
                          style={MONO_TEXT}
                          placeholder="60s"
                          data-field="readyTimeout"
                          {...register("ready.timeout")}
                        />
                      </Field>
                    )}
                  </div>
                  <p className={HINT}>{T.readyHint}</p>
                </fieldset>
              )}
              <Field label={T.location}>
                <RadioGroup
                  value={location}
                  onChange={(value) => setValue("location", value as RunConfigForm["location"])}
                >
                  <Radio value="shared">{T.locationShared}</Radio>
                  <Radio value="local">{T.locationLocal}</Radio>
                </RadioGroup>
              </Field>
              <Button className="self-start" onClick={() => setPlacesOpen(true)}>
                {R.places.open}
              </Button>
              {kept && <p className={HINT}>{T.kept}</p>}
            </form>
          </TabPanel>
          <TabPanel id="toml">
            <div className="flex flex-col gap-1" data-testid="run-config-toml">
              <p className={HINT}>{T.tomlHint}</p>
              {toml && "path" in toml && (
                <p className={`${HINT} font-mono`}>{T.tomlPath(toml.path)}</p>
              )}
              {toml && "error" in toml ? (
                <Alert color="danger" role="alert">
                  {T.tomlFailed(toml.error)}
                </Alert>
              ) : (
                <pre
                  aria-readonly
                  className="max-h-[50vh] overflow-auto rounded-sm border border-ui-border bg-ui-background px-2 py-1 font-mono text-ui-sm whitespace-pre select-text"
                >
                  {toml && "text" in toml ? toml.text : ""}
                </pre>
              )}
            </div>
          </TabPanel>
        </Tabs>
        {schemaError && (
          <Alert color="danger" role="alert">
            {schemaError}
          </Alert>
        )}
        {failure && (
          <Alert color="danger" role="alert" data-testid="run-config-failure">
            {failure}
          </Alert>
        )}
        {placesOpen && <PlacesDialog configs={configs} onClose={() => setPlacesOpen(false)} />}
      </div>
    </Dialog>
  );
}
