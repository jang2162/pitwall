// 실행 구성 편집 폼의 모델(17-m6-plan M6-07 ③): 칸 · 필수는 생성물 schema.json 의 `RunConfig` 에서 온다(손으로 쓴 칸 목록이 아니다).
// 아래 스냅숏은 그 스키마에서 읽은 종류마다의 칸이다 — Host 가 종류 · 칸을 바꾸면 스냅숏이 바뀌어 사람이 본다.

import { describe, expect, it } from "vitest";

import type { RunConfig } from "@pitwall/rpc-client";
import schemaJson from "../../../../packages/rpc-client/src/generated/schema.json";
import type { JsonSchemaNode } from "../db/connection/form";
import { bundledTranslator } from "../i18n/testing";
import {
  canWaitReady,
  COMMON,
  configOf,
  formOf,
  KEPT,
  missingRequired,
  newForm,
  runFormSchema,
  shownFields,
} from "./config-form";
import { runStrings } from "./strings";

const params = (schemaJson as unknown as { methods: Record<string, { params: JsonSchemaNode }> })
  .methods["run.config.save"]!.params;

describe("the run config form", () => {
  it("takes its kinds, fields and required fields from the schema", () => {
    const schema = runFormSchema(params);
    const summary = Object.fromEntries(
      schema.kinds.map((k) => [
        k.type,
        k.fields.map((f) => `${f.key}${f.required ? "*" : ""}:${f.kind}`),
      ]),
    );
    expect(summary).toMatchInlineSnapshot(`
      {
        "cargo": [
          "args:list",
          "command*:text",
        ],
        "command": [
          "args:list",
          "program*:text",
        ],
        "compound": [
          "configs*:list",
          "mode:enum",
        ],
        "docker-compose": [
          "file:text",
          "services:list",
        ],
        "go": [
          "args:list",
          "command*:text",
          "package:text",
        ],
        "gradle": [
          "tasks*:list",
        ],
        "maven": [
          "tasks*:list",
        ],
        "mise-task": [
          "task*:text",
        ],
        "npm": [
          "args:list",
          "script*:text",
        ],
        "python": [
          "args:list",
          "module:text",
          "script:text",
        ],
        "shell": [
          "command*:text",
        ],
        "sql": [
          "connection*:text",
          "files*:list",
          "transaction:enum",
        ],
        "ssh": [
          "args:list",
          "host*:text",
          "script*:text",
          "timeout:text",
        ],
      }
    `);
    expect(schema.commonRequired).toEqual(["name"]);
  });

  it("shows the program before its arguments", () => {
    const schema = runFormSchema(params);
    const kind = (type: string) => schema.kinds.find((k) => k.type === type)!;
    expect(shownFields(kind("command")).map((f) => f.key)).toEqual(["program", "args"]);
    expect(shownFields(kind("npm")).map((f) => f.key)).toEqual(["args", "script"]);
  });

  it("writes what a server is ready by, and nothing for kinds that have no process", () => {
    const schema = runFormSchema(params);
    const config = {
      name: "Web",
      type: "npm",
      script: "dev",
      args: ["--host"],
      ready: { port: 5173, log: null, timeout: "30s" },
      cwd: null,
      env: {},
      envFile: [],
      profiles: {},
      debug: null,
      before: [],
    } as unknown as Parameters<typeof formOf>[1];
    const form = formOf("web", config);
    expect(form.ready).toEqual({ by: "port", port: "5173", log: "", timeout: "30s" });
    expect(configOf(form, schema, config)).toEqual(config);
    const ready = (patch: Partial<typeof form.ready>) => ({
      ...form,
      ready: { ...form.ready, ...patch },
    });
    expect(configOf(ready({ by: "none" }), schema, config).ready).toBeNull();
    expect(configOf(ready({ by: "log", log: "listening", timeout: " " }), schema).ready).toEqual({
      port: null,
      log: "listening",
      timeout: null,
    });
    for (const port of ["", "0", "65536", "http", "80.5"])
      expect(missingRequired(ready({ port }), schema), port).toContain("readyPort");
    expect(missingRequired(ready({ by: "log" }), schema)).toContain("readyLog");
    expect(missingRequired(form, schema)).toEqual([]);
    expect(configOf({ ...form, type: "sql" }, schema, config).ready).toBeNull();
    expect(["shell", "npm", "sql", "compound", "ssh"].map(canWaitReady)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(configOf(ready({ by: "none" }), schema)).not.toHaveProperty("ready");
  });

  it("follows the schema rather than a list written here", () => {
    // 스키마가 칸 하나를 필수로 더하면 폼도 그 칸을 필수로 본다 — 칸 목록을 손으로 적으면 이 시험이 실패한다.
    const changed = structuredClone(params) as JsonSchemaNode & {
      $defs: { RunConfig: { oneOf: JsonSchemaNode[] } };
    };
    const shell = changed.$defs.RunConfig.oneOf.find((v) => v.properties?.type?.const === "shell")!;
    shell.properties!.login = { type: "string" };
    shell.required = [...(shell.required ?? []), "login"];
    const schema = runFormSchema(changed);
    expect(schema.kinds.find((k) => k.type === "shell")!.fields.map((f) => f.key)).toContain(
      "login",
    );
    const form = { ...newForm("dev"), name: "Dev", kind: { command: "x" } };
    expect(missingRequired(form, schema)).toEqual(["login"]);
    expect(missingRequired(form, runFormSchema(params))).toEqual([]);
  });

  it("covers every common field of the schema, in the form or kept as it is", () => {
    const config = (params.$defs as Record<string, JsonSchemaNode>).RunConfig!;
    expect(Object.keys(config.properties ?? {}).sort()).toEqual([...COMMON, ...KEPT].sort());
  });

  it("sends only the chosen kind's fields and keeps profiles and debug", () => {
    const schema = runFormSchema(params);
    const kept = {
      name: "Dev",
      type: "cargo" as const,
      command: "run",
      args: ["--release"],
      profiles: { fast: { args: ["-q"] } },
      debug: { adapter: "lldb", mode: "launch" as const },
    };
    const form = formOf("dev", kept, "local");
    expect(form.kind).toEqual({ command: "run", args: "--release" });
    expect(configOf(form, schema, kept)).toEqual({
      name: "Dev",
      type: "cargo",
      cwd: null,
      env: {},
      envFile: [],
      before: [],
      command: "run",
      args: ["--release"],
      profiles: { fast: { args: ["-q"] } },
      debug: { adapter: "lldb", mode: "launch" },
    });
    // 종류를 바꾸면 앞 종류의 칸은 빠진다.
    const shell = configOf(
      { ...form, type: "shell", kind: { ...form.kind, command: "ls" } },
      schema,
      kept,
    );
    expect(shell).not.toHaveProperty("args");
    expect(shell).toMatchObject({ type: "shell", command: "ls" });
  });

  it("turns lines, empty values and env rows into the config shape", () => {
    const schema = runFormSchema(params);
    const config = configOf(
      {
        ...newForm("api"),
        name: " API ",
        type: "python",
        cwd: " app ",
        env: [
          { name: "PORT", value: "3000" },
          { name: " ", value: "ignored" },
        ],
        envFile: ".env\n\n .env.local \n",
        before: "migrate\n\n seed \n",
        kind: { module: "app", script: "", args: "--reload\n" },
      },
      schema,
    );
    expect(config).toEqual({
      name: "API",
      type: "python",
      cwd: "app",
      env: { PORT: "3000" },
      envFile: [".env", ".env.local"],
      before: ["migrate", "seed"],
      module: "app",
      script: null,
      args: ["--reload"],
    });
  });

  it("keeps the arguments of an ssh command exactly as they are", () => {
    const schema = runFormSchema(params);
    const kept = {
      name: "disk",
      type: "ssh",
      host: "gone",
      script: 'df "$1"\n',
      args: ["  two  spaces ", "", "line\nbreak"],
      timeout: null,
    } as RunConfig;
    const form = formOf("disk", kept);
    expect(configOf(form, schema, kept)).toMatchObject({
      host: "gone",
      script: 'df "$1"\n',
      args: ["  two  spaces ", "", "line\nbreak"],
    });
    // 고치면 한 줄이 인수 하나다. 앞뒤 공백과 빈 줄도 값이다.
    const edited = { ...form, kind: { ...form.kind, args: " a \n\n'b c'\n" } };
    expect(configOf(edited, schema, kept)).toMatchObject({ args: [" a ", "", "'b c'"] });
    const none = { ...form, kind: { ...form.kind, args: "" } };
    expect(configOf(none, schema, kept)).toMatchObject({ args: [] });
  });

  // 설명이 없는 종류는 스키마의 영어 설명이 그대로 나온다.
  it("describes every kind in the language of the app", () => {
    const { kindHint } = runStrings(bundledTranslator("ko")).editor;
    const kinds = runFormSchema(params).kinds.map((k) => k.type);
    expect(kinds.filter((type) => !/[가-힣]/.test(kindHint(type)))).toEqual([]);
  });

  // 이름이 없는 칸과 값은 파일의 키(`tasks`, `per_file`)가 그대로 나온다.
  it("names every field and choice of every kind in both languages", () => {
    const kinds = runFormSchema(params).kinds;
    for (const language of ["ko", "en"] as const) {
      const { fields, choices } = runStrings(bundledTranslator(language)).editor;
      const named = (key: string) => fields[key] !== undefined && fields[key] !== key;
      const unnamed = kinds.flatMap((k) =>
        k.fields.flatMap((f) => [
          ...(named(f.key) ? [] : [`${k.type}.${f.key}`]),
          ...f.values.filter((v) => !choices[`${f.key}.${v}`]).map((v) => `${f.key}.${v}`),
        ]),
      );
      expect(unnamed).toEqual([]);
    }
  });

  it("sends nothing an ssh command cannot have when a configuration becomes one", () => {
    const schema = runFormSchema(params);
    const kept = {
      name: "api",
      type: "npm",
      script: "dev",
      cwd: "web",
      before: ["db"],
      ready: { port: 80, log: null, timeout: null },
      debug: { adapter: "js" },
      profiles: { fast: { env: { A: "1" } } },
    } as unknown as RunConfig;
    const form = { ...formOf("api", kept), type: "ssh" };
    const out = configOf(form, schema, kept);
    expect(out).toMatchObject({ type: "ssh", cwd: null, before: [], ready: null });
    expect(out).not.toHaveProperty("debug");
    expect(out).toHaveProperty("profiles");
  });
});

it("keeps `before` through the form, one id per line", () => {
  const form = formOf("app", {
    name: "App",
    type: "shell",
    command: "serve",
    before: ["migrate", "seed"],
  });
  expect(form.before).toBe("migrate\nseed");
  expect(newForm("x").before).toBe("");
});
