// 흐름의 문자열(docs/design/25-flow-plan.md). 내용은 extensions/i18n-default/i18n/*/flow.ftl 이다. id 가 두 언어에 모두 있는지는
// src/i18n/resources.test.ts 가 본다.

import { useLocalization } from "@fluent/react";
import type {
  Problem,
  ProblemCode,
  RunPhaseKind,
  StepReason,
  StepReport,
} from "@pitwall/rpc-client";
import { useMemo } from "react";

import { type Translate, translator } from "../i18n/localization";
import type { ShownKind, ValueSay } from "./flow-model";

export type ShownState =
  | "waiting"
  | "running"
  | "connecting"
  | "done"
  | "skipped"
  | "failed"
  | "stopped"
  | "asking"
  | "unknown";

/** 번역한 문제의 갈래. 뒤 판의 Host 가 준 모르는 갈래는 그 글을 그대로 보인다. */
const PROBLEMS: Record<Exclude<ProblemCode, "other">, true> = {
  notBefore: true,
  noStep: true,
  noInput: true,
  noConnection: true,
  missingParam: true,
  unusedParam: true,
  emptySql: true,
  manyStatements: true,
  valueInSql: true,
  noProgram: true,
  circle: true,
  secretName: true,
  valueInScript: true,
  noFlow: true,
  flowProblem: true,
  flowCircle: true,
  flowTooDeep: true,
  flowTooLarge: true,
  missingInput: true,
  adviseConfirm: true,
  adviseOneWrite: true,
  adviseWriteLast: true,
  unreadable: true,
  unknownPart: true,
  newerFile: true,
};
/** 파일을 쓸 수 없는 까닭. 화면의 말 아래에 Host 의 자세한 글을 함께 보인다. */
const FILE_PROBLEMS: ReadonlySet<ProblemCode> = new Set(["unreadable", "unknownPart", "newerFile"]);
export const isFileProblem = (code: ProblemCode) => FILE_PROBLEMS.has(code);
const PHASES: Record<RunPhaseKind, true> = { connecting: true, prompt: true, retryWait: true };
const REASONS: Record<StepReason, true> = {
  timedOut: true,
  refused: true,
  unanswered: true,
  changed: true,
  exited: true,
  connection: true,
  server: true,
  connectTimedOut: true,
  notStarted: true,
  mayStillRun: true,
  commitUnknown: true,
  rowsDiffer: true,
};

export function flowStrings(t: Translate) {
  /** 90초까지는 초로, 그보다 길고 나누어떨어지면 분으로. */
  const length = (seconds: number) =>
    seconds > 90 && seconds % 60 === 0
      ? t("flow-minutes", { count: seconds / 60 })
      : t("flow-seconds", { count: seconds });
  return {
    flows: t("flow-flows"),
    flow: t("flow-flow"),
    below: t("flow-below"),
    showBelow: t("flow-show-below"),
    cancel: t("flow-cancel"),
    retry: t("flow-retry"),
    none: t("flow-none"),
    choose: t("flow-choose"),
    writes: t("flow-writes"),
    kind: (kind: ShownKind) => t("flow-kind", { kind }),
    list: {
      create: t("flow-new"),
      queries: t("flow-queries"),
      newQuery: t("flow-new-query"),
      steps: (count: number) => t("flow-steps", { count }),
      untrusted: t("flow-untrusted"),
      trust: t("flow-trust"),
      empty: t("flow-empty"),
      emptyHint: t("flow-empty-hint"),
      noQueries: t("flow-no-queries"),
      failed: t("flow-list-failed"),
      run: (name: string) => t("flow-run-named", { name }),
      remove: t("flow-delete"),
      removeTitle: (name: string, kind: "flow" | "query") => t("flow-delete-title", { name, kind }),
      removeMany: (count: number, kind: "flow" | "query") =>
        t("flow-delete-many-title", { count, kind }),
      removeCount: (count: number) => t("flow-delete-count", { count }),
      removeFailed: t("flow-delete-failed"),
      removeChanged: t("flow-delete-changed"),
      hasProblems: t("flow-has-problems"),
      queryUnreadable: t("flow-query-unreadable"),
      removeFlow: t("flow-delete-body"),
      removeQuery: t("flow-delete-query-body"),
      name: t("flow-name"),
      file: t("flow-file"),
      fileRule: t("flow-file-rule"),
      fileTaken: t("flow-file-taken"),
      make: t("flow-create"),
    },
    editor: {
      resizeSteps: t("flow-resize-steps"),
      resizeSide: t("flow-resize-side"),
      save: t("flow-save"),
      saving: t("flow-saving"),
      run: t("flow-run"),
      stop: t("flow-stop"),
      arrange: t("flow-arrange"),
      undo: t("flow-undo"),
      redo: t("flow-redo"),
      noProblem: t("flow-no-problem"),
      problems: (count: number) => t("flow-problems", { count }),
      advice: (count: number) => t("flow-advice", { count }),
      unsaved: t("flow-unsaved"),
      loading: t("flow-loading"),
      loadFailed: t("flow-load-failed"),
      missing: t("flow-missing"),
      readOnly: t("flow-read-only"),
      diskChanged: t("flow-disk-changed"),
      diskRemoved: t("flow-disk-removed"),
      takeDisk: t("flow-take-disk"),
      keepMine: t("flow-keep-mine"),
      saveFailed: t("flow-save-failed"),
      moveFailed: t("flow-move-failed"),
      add: t("flow-add"),
      addHint: t("flow-add-hint"),
      configs: t("flow-configs"),
      otherFlows: t("flow-other-flows"),
      settings: t("flow-settings"),
      graph: t("flow-graph"),
      list: t("flow-list"),
    },
    form: {
      name: t("flow-step-name"),
      description: t("flow-description"),
      before: t("flow-before"),
      beforeHint: t("flow-before-hint"),
      when: t("flow-when"),
      always: t("flow-when-always"),
      whenValue: t("flow-when-value"),
      whenOp: t("flow-when-op"),
      whenThan: t("flow-when-than"),
      connection: t("flow-connection"),
      sql: t("flow-sql"),
      sqlHint: t("flow-sql-hint"),
      sqlFrom: t("flow-sql-from"),
      sqlHere: t("flow-sql-here"),
      access: t("flow-access"),
      accessHint: t("flow-access-hint"),
      params: t("flow-params"),
      chooseValue: t("flow-choose-value"),
      typeValue: t("flow-type-value"),
      batch: t("flow-batch"),
      batchNone: t("flow-batch-none"),
      batchHint: t("flow-batch-hint"),
      expectEach: t("flow-expect-each"),
      expect: t("flow-expect"),
      expectHint: t("flow-expect-hint"),
      commandFrom: t("flow-command-from"),
      commandHere: t("flow-command-here"),
      program: t("flow-program"),
      args: t("flow-args"),
      argsHint: t("flow-args-hint"),
      dash: t("flow-dash"),
      stdin: t("flow-stdin"),
      output: t("flow-output"),
      outputKind: (kind: "text" | "json" | "none") => t("flow-output-kind", { kind }),
      timeout: t("flow-timeout"),
      timeoutHint: t("flow-timeout-hint"),
      timeoutSsh: t("flow-timeout-ssh"),
      host: t("flow-host"),
      productionHost: (name: string) => t("flow-host-production", { name }),
      script: t("flow-script"),
      scriptHint: t("flow-script-hint"),
      scriptHere: t("flow-script-here"),
      callHint: t("flow-call-hint"),
      openFlow: t("flow-open-flow"),
      message: t("flow-message"),
      show: t("flow-show"),
      remove: t("flow-remove"),
      inputs: t("flow-inputs"),
      addInput: t("flow-add-input"),
      removeInput: t("flow-remove-input"),
      inputId: t("flow-input-id"),
      inputLabel: t("flow-input-label"),
      inputRequired: t("flow-input-required"),
      inputDefault: t("flow-input-default"),
      type: t("flow-type"),
      typeName: (kind: string) => t("flow-type-name", { kind }),
      itemOf: t("flow-value-item-of"),
      jsonOf: (step: string) => t("flow-value-json-field", { step }),
      fieldName: t("flow-value-field-name"),
    },
    value: (say: ValueSay | { kind: "changed" | "exit"; step: string }): string => {
      switch (say.kind) {
        case "input":
          return t("flow-value-input", { name: say.name });
        case "rows":
          return t("flow-value-rows", { step: say.step });
        case "count":
          return t("flow-value-count", { step: say.step });
        case "text":
          return t("flow-value-text", { step: say.step });
        case "json":
          return t("flow-value-json", { step: say.step });
        case "changed":
          return t("flow-value-changed", { step: say.step });
        case "exit":
          return t("flow-value-exit", { step: say.step });
        case "output":
          return t("flow-value-output", { step: say.step, field: say.field });
        case "field":
          return t("flow-value-field", { step: say.step, field: say.field });
        case "item":
          return t("flow-value-item");
        case "itemField":
          return t("flow-value-item-field", { field: say.field });
      }
    },
    aria: {
      node: t("flow-aria-node"),
      edge: t("flow-aria-edge"),
      moved: (x: number, y: number) => t("flow-aria-moved", { x, y }),
      controls: t("flow-aria-controls"),
      zoomIn: t("flow-aria-zoom-in"),
      zoomOut: t("flow-aria-zoom-out"),
      fit: t("flow-aria-fit"),
      handle: t("flow-aria-handle"),
    },
    pick: {
      title: (step: string) => t("flow-pick", { step }),
      hint: t("flow-pick-hint"),
      order: t("flow-pick-order"),
      stdin: t("flow-pick-stdin"),
      arg: t("flow-pick-arg"),
      batch: t("flow-pick-batch"),
      show: t("flow-pick-show"),
      param: (name: string) => t("flow-pick-param", { name }),
      input: (name: string) => t("flow-pick-input", { name }),
      to: t("flow-pick-to"),
      connect: t("flow-connect"),
      circle: t("flow-circle"),
    },
    /** 이 언어로 적은 문제. 갈래를 모르면 Host 의 글. */
    problem: (
      p: Pick<Problem, "code" | "names" | "message">,
      steps: readonly { id: string; title: string }[],
    ): string => {
      if (!(p.code in PROBLEMS)) return p.message;
      // 단계를 가리키는 문제는 id 대신 그림에 보이는 이름으로 말한다.
      const names =
        p.code === "notBefore"
          ? p.names.map((id) => steps.find((s) => s.id === id)?.title ?? id)
          : p.names;
      return t(`flow-problem-${p.code}`, { names: names.join(", "), line: names[0] ?? "none" });
    },
    confirm: {
      title: (name: string) => t("flow-confirm-title", { name }),
      writes: t("flow-confirm-writes"),
      command: t("flow-confirm-command"),
      unsaved: t("flow-confirm-unsaved"),
      content: t("flow-content"),
      run: t("flow-run-now"),
      inputsChanged: t("flow-inputs-changed"),
      inputInvalid: t("flow-input-invalid"),
      failed: t("flow-plan-failed"),
      changed: t("flow-plan-changed"),
    },
    plan: {
      batch: (list: string) => t("flow-plan-batch", { list }),
      once: t("flow-plan-once"),
      expectEach: (count: number) => t("flow-plan-expect-each", { count }),
      expect: (count: number) => t("flow-plan-expect", { count }),
      expectNone: t("flow-plan-expect-none"),
      params: t("flow-plan-params"),
      when: (condition: string) => t("flow-plan-when", { condition }),
      retry: (count: number) => t("flow-plan-retry", { count }),
      folder: t("flow-plan-folder"),
      profile: t("flow-plan-profile"),
      env: t("flow-plan-env"),
      envFiles: t("flow-plan-env-files"),
      runs: t("flow-plan-runs"),
      stdin: t("flow-plan-stdin"),
      show: t("flow-plan-show"),
      download: t("flow-plan-download"),
      secret: t("flow-plan-secret"),
      production: t("flow-plan-production"),
      calls: t("flow-plan-calls"),
      values: t("flow-plan-values"),
    },
    resume: {
      open: t("flow-resume"),
      restart: t("flow-restart"),
      title: (name: string) => t("flow-resume-title", { name }),
      from: (step: string) => t("flow-resume-from", { step }),
      kept: t("flow-resume-kept"),
      keptAge: (minutes: number) => t("flow-resume-kept-age", { minutes }),
      keptStep: t("flow-resume-kept-step"),
      changed: (count: number) => t("flow-resume-changed", { count }),
      changedMark: t("flow-resume-changed-mark"),
      checked: (step: string) => t("flow-resume-checked", { step }),
      checkedHint: t("flow-resume-checked-hint"),
      blocked: t("flow-resume-blocked"),
      doneChanged: (steps: string) => t("flow-resume-done-changed", { steps }),
      removed: (steps: string) => t("flow-resume-removed", { steps }),
      cannotRun: t("flow-resume-cannot-run"),
      quoted: (name: string) => t("flow-resume-quoted", { name }),
      values: t("flow-resume-values"),
      hidden: (length: number) => t("flow-resume-value-hidden", { length }),
      length: (length: number) => t("flow-resume-value-length", { length }),
      cut: (shown: number, length: number) => t("flow-resume-value-cut", { shown, length }),
      more: t("flow-resume-value-more"),
      less: t("flow-resume-value-less"),
      gone: t("flow-resume-gone"),
      go: t("flow-resume-go"),
    },
    run: {
      state: (state: ShownState) => t("flow-state", { state }),
      result: t("flow-result"),
      log: t("flow-log"),
      back: t("flow-back"),
      show: t("flow-show-run"),
      rowsRead: (count: number) => t("flow-rows-read", { count }),
      rowsChanged: (count: number) => t("flow-rows-changed", { count }),
      exit: (code: number) => t("flow-exit", { code }),
      tries: (count: number) => t("flow-tries", { count }),
      host: (host: string) => t("flow-run-host", { host }),
      inside: t("flow-run-inside"),
      dbUser: (user: string) => t("flow-db-user", { user }),
      notUndone: t("flow-not-undone"),
      /** 이 언어로 적은 까닭. 갈래를 모르면 없다(Host 의 글을 보인다). */
      reason: (
        step: Pick<
          StepReport,
          "reason" | "exitCode" | "rowsDiffer" | "connectLimitSecs" | "ranBefore"
        >,
      ): string | undefined => {
        const { reason, rowsDiffer: rows } = step;
        if (reason === null || !(reason in REASONS)) return undefined;
        const said = t(`flow-reason-${reason}`, {
          code: String(step.exitCode ?? "none"),
          time: length(step.connectLimitSecs ?? 0),
          ran: String(step.ranBefore ?? false),
          expected: String(rows?.expected ?? ""),
          got: String(rows?.got ?? "none"),
        });
        const item = rows?.item ?? null;
        return item === null ? said : `${t("flow-reason-item", { item: String(item) })} ${said}`;
      },
      /** 연결을 기다리는 동안 결과 칸에 보이는 글. `ran` 은 앞 시도에서 명령이 돌았는가다. */
      phase: (kind: RunPhaseKind, seconds: number | null, ran: boolean) =>
        kind in PHASES
          ? t(`flow-phase-${kind}`, { time: length(seconds ?? 0), ran: String(ran) })
          : "",
      attempt: (count: number) => t("flow-attempt", { count }),
      changeLimit: t("flow-change-connect-limit"),
      noHost: (name: string) => t("flow-connect-limit-no-host", { name }),
      memory: t("flow-memory"),
      noResult: t("flow-no-result"),
      cut: t("flow-result-cut"),
      gone: t("flow-run-gone"),
      ended: (name: string) => t("flow-ended", { name }),
      unknown: (name: string) => t("flow-unknown", { name }),
      failed: (name: string) => t("flow-failed", { name }),
    },
    ask: {
      title: (name: string) => t("flow-ask-title", { name }),
      left: (time: string) => t("flow-ask-left", { time }),
      proceed: t("flow-ask-proceed"),
      stop: t("flow-ask-stop"),
      open: t("flow-ask-open"),
      waiting: (name: string) => t("flow-ask-waiting", { name }),
      gone: t("flow-ask-gone"),
      filledTitle: t("flow-filled-title"),
      filled: t("flow-filled"),
      allow: t("flow-allow-once"),
      deny: t("flow-deny"),
      openProject: t("flow-waiting-open"),
    },
    query: {
      save: t("flow-save-query"),
      title: t("flow-save-query-title"),
      hint: t("flow-save-query-hint"),
      failed: t("flow-save-query-failed"),
      values: t("flow-values-title"),
      valuesHint: t("flow-values-hint"),
      nothing: t("flow-value-null"),
    },
    agentUser: {
      title: t("flow-agent-user"),
      on: t("flow-agent-on"),
      hint: t("flow-agent-hint"),
      user: t("flow-agent-user-name"),
      password: t("flow-agent-password"),
      kept: t("flow-agent-kept"),
      noPassword: t("flow-agent-no-password"),
      example: t("flow-agent-example"),
      copy: t("flow-agent-copy"),
      test: t("flow-agent-test"),
      testing: t("flow-agent-testing"),
      ok: t("flow-agent-ok"),
      unknown: t("flow-agent-unknown"),
      canWrite: (rights: string) => t("flow-agent-can-write", { rights }),
      save: t("flow-agent-save"),
      saveFailed: t("flow-agent-save-failed"),
      gone: t("flow-agent-gone"),
      offTitle: t("flow-agent-off-title"),
      offBody: (user: string) => t("flow-agent-off-body", { user }),
      off: t("flow-agent-off"),
      afterSave: t("flow-agent-after-save"),
    },
    approval: {
      graph: t("flow-approval-graph"),
      mark: (mark: "added" | "removed" | "changed") => t("flow-mark", { mark }),
    },
  };
}

export type FlowStrings = ReturnType<typeof flowStrings>;

export function useFlowStrings(): FlowStrings {
  const { l10n } = useLocalization();
  return useMemo(() => flowStrings(translator(l10n)), [l10n]);
}
