// 빠진 번역을 잡는다: 내장 언어(ko · en)가 같은 메시지 집합을 갖는지, 화면 코드(welcome · layout · settings · file-tree · search · structure · file-window · git/gutter · git/log · git/merge · git/commit · git/history · db/safety(strings · access-strings) · db/grid · db/explorer · db/connection · db/redis · mcp · run 의 strings.ts ·
// git/branch-strings.ts · git/send/strings.ts · app-strings.ts)와 네이티브 메뉴 · 대화상자 · OS 창 제목(src-tauri/src/menu.rs · shell_command.rs · windows.rs)이 쓰는 id 가
// 두 언어에 모두 있고 오류 없이 만들어지는지. 폴백(en)이 빠진 메시지를 덮어 화면에서는
// 티가 나지 않으므로 여기서 언어마다 따로 본다.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { FluentBundle, FluentResource, type FluentVariable } from "@fluent/bundle";
import { parseKeySequence, reservedReason } from "@pitwall/keymap";
import { describe, expect, it } from "vitest";

import { dbConnectionStrings } from "../db/connection/strings";
import { dbExplorerStrings } from "../db/explorer/strings";
import { dbConsoleStrings } from "../db/console/strings";
import { dbTableDataStrings } from "../db/table-data/strings";
import { dbGridStrings } from "../db/grid/strings";
import { dbRedisStrings } from "../db/redis/strings";
import { dbAccessStrings } from "../db/safety/access-strings";
import { dbSafetyStrings } from "../db/safety/strings";
import { fileTreeStrings } from "../file-tree/strings";
import { fileWindowStrings } from "../file-window/strings";
import { branchStrings } from "../git/branch-strings";
import { flowStrings } from "../flow/strings";
import { gitCommitStrings } from "../git/commit/strings";
import { gitDialogStrings } from "../git/dialogs/strings";
import { gitGutterStrings } from "../git/gutter/strings";
import { gitHistoryStrings } from "../git/history/strings";
import { gitLogStrings } from "../git/log/strings";
import { gitMergeStrings } from "../git/merge/strings";
import { gitSendStrings } from "../git/send/strings";
import { PANELS } from "../layout/project-layout";
import { projectStrings } from "../layout/strings";
import { mcpStrings } from "../mcp/strings";
import { runStrings } from "../run/strings";
import { findStrings } from "../search/strings";
import { structureStrings } from "../structure/strings";
import { settingsStrings } from "../settings/strings";
import { tabStrings } from "../tabs/strings";
import { toolsStrings } from "../tools/strings";
import { welcomeStrings } from "../welcome/strings";
import { appStrings } from "./app-strings";
import {
  BUNDLED_LOCALES,
  BUNDLED_RESOURCES,
  initialLocales,
  selectedLanguage,
  type Translate,
} from "./localization";

const LOCALES = ["en", "ko"];

function ids(locale: string): string[] {
  return BUNDLED_RESOURCES.filter((r) => r.locale === locale)
    .flatMap((r) => new FluentResource(r.source).body.map((entry) => entry.id))
    .sort();
}

/** 언어 하나만 든 번들(폴백 없이). 없는 id · 만들다 난 오류를 모은다. */
function strictTranslator(locale: string) {
  const bundle = new FluentBundle(locale, { useIsolating: false });
  for (const r of BUNDLED_RESOURCES.filter((r) => r.locale === locale)) {
    expect(bundle.addResource(new FluentResource(r.source))).toEqual([]);
  }
  const used = new Set<string>();
  const problems: string[] = [];
  const t: Translate = (id, vars) => {
    used.add(id);
    const message = bundle.getMessage(id);
    if (!message?.value) {
      problems.push(`${locale}: missing ${id}`);
      return id;
    }
    const errors: Error[] = [];
    const text = bundle.formatPattern(
      message.value,
      vars as Record<string, FluentVariable>,
      errors,
    );
    for (const e of errors) problems.push(`${locale}: ${id}: ${e.message}`);
    return text;
  };
  return { t, used, problems };
}

/** 문자열 객체의 함수(값이 끼는 문자열)를 모두 불러 본다. 인자는 아무 문자열이다 — 선택식은 기본 갈래로 간다. */
function callAll(value: unknown) {
  if (typeof value === "function") (value as (...a: string[]) => unknown)("x", "y", "z");
  else if (value && typeof value === "object") Object.values(value).forEach(callAll);
}

describe("built-in translations", () => {
  it("bundles every built-in language the Rust registry loads", () => {
    expect(BUNDLED_LOCALES).toEqual(LOCALES);
  });

  it("define the same messages in ko and en", () => {
    expect(ids("ko")).toEqual(ids("en"));
    expect(ids("en").length).toBeGreaterThan(0);
  });

  it.each(LOCALES)("have every message the screens use, without format errors (%s)", (locale) => {
    const { t, used, problems } = strictTranslator(locale);
    callAll(welcomeStrings(t));
    callAll(appStrings(t));
    callAll(projectStrings(t));
    callAll(settingsStrings(t));
    callAll(toolsStrings(t));
    callAll(tabStrings(t));
    for (const count of [1, 3]) tabStrings(t).approvals(count);
    for (const command of [
      "show",
      "newTab",
      "close",
      "closeOthers",
      "move",
      "reveal",
      "reorder",
    ] as const)
      tabStrings(t).failed(command, "e");
    callAll(mcpStrings(t));
    callAll(runStrings(t));
    projectStrings(t).terminal.linkHint(
      { kind: "url", url: "https://a/", differs: true, host: "b" },
      "mac",
    );
    for (const state of ["running", "stopping", "exited"] as const) runStrings(t).state(state);
    for (const exit of [
      { code: 0, signal: null },
      { code: null, signal: "Terminated: 15" },
    ]) {
      runStrings(t).exit(exit);
      runStrings(t).exitedLine(exit);
    }
    for (const count of [1, 3]) runStrings(t).close.title(count);
    callAll(fileTreeStrings(t));
    callAll(findStrings(t));
    callAll(structureStrings(t));
    callAll(fileWindowStrings(t));
    callAll(branchStrings(t));
    for (const kind of ["merge", "rebase", "cherryPick", "revert", "bisect", "am"] as const)
      branchStrings(t).status.operation(kind);
    callAll(gitGutterStrings(t));
    callAll(gitLogStrings(t));
    callAll(dbGridStrings(t));
    callAll(dbConnectionStrings(t));
    for (const driver of ["postgres", "mysql", "sqlite", "redis"])
      dbConnectionStrings(t).field.driverName(driver);
    for (const tls of ["verified", "unverified", "plaintext", "notApplicable"] as const)
      dbConnectionStrings(t).test.tls(tls);
    for (const kind of ["env", "file", "tunnel", "certFiles"])
      dbConnectionStrings(t).test.approval(kind);
    callAll(dbRedisStrings(t));
    callAll(flowStrings(t));
    for (const kind of ["rows", "count", "text", "json", "changed", "exit"] as const)
      flowStrings(t).value({ kind, step: "a" });
    flowStrings(t).value({ kind: "input", name: "a" });
    flowStrings(t).value({ kind: "field", step: "a", field: "b" });
    flowStrings(t).value({ kind: "item" });
    flowStrings(t).value({ kind: "itemField", field: "b" });
    for (const code of [
      "notBefore",
      "noStep",
      "noInput",
      "noConnection",
      "missingParam",
      "unusedParam",
      "emptySql",
      "manyStatements",
      "valueInSql",
      "noProgram",
      "circle",
      "secretName",
      "adviseConfirm",
      "adviseOneWrite",
      "adviseWriteLast",
      "unreadable",
      "unknownPart",
      "newerFile",
    ] as const)
      flowStrings(t).problem({ code, names: ["a"], message: "" }, []);
    for (const kind of ["connecting", "prompt", "retryWait"] as const) {
      for (const ran of [false, true])
        for (const seconds of [1, 60, 300]) flowStrings(t).run.phase(kind, seconds, ran);
      runStrings(t).phase(kind);
    }
    for (const reason of [
      "server",
      "connectTimedOut",
      "notStarted",
      "mayStillRun",
      "commitUnknown",
      "timedOut",
      "refused",
      "unanswered",
      "changed",
      "exited",
      "connection",
      "rowsDiffer",
    ] as const)
      for (const ranBefore of [false, true])
        flowStrings(t).run.reason({
          reason,
          exitCode: 1,
          rowsDiffer: { item: 2, expected: 1, got: 4 },
          ranBefore,
        });
    for (const format of ["csv", "json", "insert", "tsv"] as const) {
      dbGridStrings(t).copy.copied(format, 2);
    }
    callAll(gitMergeStrings(t));
    callAll(gitSendStrings(t));
    for (const reason of [
      "diverged",
      "branchMoved",
      "incomingMoved",
      "blocked",
      "inOtherWorktree",
    ] as const)
      gitSendStrings(t).result.reason(reason);
    callAll(gitHistoryStrings(t));
    for (const kind of ["merge", "rebase", "cherryPick", "revert", "bisect", "am"] as const) {
      const m = gitMergeStrings(t);
      m.kind(kind);
      m.banner.title(kind);
      m.abort.title(kind);
      m.results.done(kind);
    }
    for (const kind of [
      "bothModified",
      "bothAdded",
      "addedByUs",
      "addedByThem",
      "deletedByUs",
      "deletedByThem",
      "bothDeleted",
    ] as const)
      gitMergeStrings(t).conflicts.kind(kind);
    for (const reason of ["binary", "large", "deleted", "submodule", "symlink", "other"] as const)
      gitMergeStrings(t).conflicts.pickOnly(reason);
    callAll(gitDialogStrings(t));
    for (const count of [1, 3]) {
      const g = gitDialogStrings(t);
      g.lost.count(count);
      g.push.commits(count);
    }
    for (const source of ["input", "pushRefspec", "pushDefault"] as const)
      gitDialogStrings(t).push.source(source);
    for (const reason of [
      "nothing",
      "matching",
      "noUpstream",
      "upstreamNameDiffers",
      "notUpstreamRemote",
      "multipleUpstreams",
      "notPushedByConfig",
      "mirror",
      "invalidConfig",
      "unqualifiedDestination",
    ] as const)
      gitDialogStrings(t).push.refused(reason);
    callAll(gitCommitStrings(t));
    callAll(dbConsoleStrings(t));
    callAll(dbTableDataStrings(t));
    for (const count of [1, 3]) {
      dbTableDataStrings(t).bar.pending(count);
      dbTableDataStrings(t).preview.statements(count);
    }
    callAll(dbSafetyStrings(t));
    callAll(dbExplorerStrings(t));
    callAll(dbAccessStrings(t));
    for (const count of [1, 3]) {
      dbSafetyStrings(t).confirm.statements(count);
      dbSafetyStrings(t).confirm.more(count);
    }
    // 선택식은 갈래를 하나씩 본다 — 아무 문자열로 부르면 기본 갈래만 지난다.
    for (const count of [0, 1, 3]) projectStrings(t).toolWindowBar.notifications(count);
    for (const count of [1, 3]) findStrings(t).summary(count, count);
    for (const count of [1, 3]) {
      const g = gitLogStrings(t);
      g.filter.branchCount(count);
      g.status.count(count);
      g.status.matched(count);
      g.menu.cherryPick(count);
      g.menu.revert(count);
      const m = gitMergeStrings(t);
      m.banner.conflicts(count);
      m.doc.unresolved(count);
      m.doc.unresolvedTitle(count);
      m.abort.unsaved(count);
      gitCommitStrings(t).rollback.body(count);
      gitHistoryStrings(t).count(count);
    }
    gitMergeStrings(t).banner.conflicts(0);
    gitMergeStrings(t).doc.unresolved(0);
    for (const count of [1, 2]) fileTreeStrings(t).ops.delete.body(count, "x");
    for (const level of ["info", "warning", "error"] as const)
      projectStrings(t).notifications.level(level);
    for (const [chars, breaks] of [
      [1, 0],
      [15, 1],
      [40, 3],
    ] as const)
      projectStrings(t).editor.status.selection(chars, breaks);
    for (const ending of ["lf", "crlf", "cr", "mixed"] as const)
      projectStrings(t).editor.status.lineEnding(ending);
    for (const total of [1, 12, "9999+"]) projectStrings(t).editor.find.count(total);
    // 플랫폼마다 갈래가 다른 문자열은 갈래를 하나씩 본다.
    for (const platform of ["mac", "win", "linux"] as const) {
      welcomeStrings(t).menu.reveal(platform);
      welcomeStrings(t).actions.reveal(platform);
      welcomeStrings(t).errors.reveal(platform);
      tabStrings(t).menu.reveal(platform);
      tabStrings(t).actions.reveal(platform);
    }
    expect(problems).toEqual([]);
    expect(used.size).toBeGreaterThan(50);
  });

  it.each(LOCALES)("name every tool window (%s)", (locale) => {
    const { t, problems } = strictTranslator(locale);
    const names = projectStrings(t).toolWindows;
    expect(Object.keys(names)).toEqual(PANELS.map((p) => p.id));
    expect(problems).toEqual([]);
  });

  it.each(LOCALES)(
    "have every message the native menu, dialogs and window titles use (%s)",
    (locale) => {
      const source = ["menu.rs", "shell_command.rs", "windows.rs"]
        .map((file) =>
          readFileSync(
            fileURLToPath(new URL(`../../src-tauri/src/${file}`, import.meta.url)),
            "utf8",
          ),
        )
        .join("\n");
      const nativeIds = [
        ...new Set(
          [...source.matchAll(/"((?:menu|shell-command|window-title)-[a-z-]+)"/g)].map(
            (m) => m[1]!,
          ),
        ),
      ];
      expect(nativeIds.filter((id) => id.startsWith("shell-command-")).length).toBe(5);
      expect(nativeIds.filter((id) => id.startsWith("window-title-")).sort()).toEqual([
        "window-title-settings",
      ]);
      const { t, problems } = strictTranslator(locale);
      const vars = { app: "Pitwall", target: "/t", previous: "/p", error: "e", version: "1.2.3" };
      for (const id of nativeIds) t(id, vars);
      expect(problems).toEqual([]);
    },
  );
});

describe("English counts", () => {
  /** 늘 둘 이상일 때만 쓰는 문구. */
  const ALWAYS_MANY = new Set([
    "branch-delete-many",
    "checkout-add-large",
    "db-grid-capped",
    "db-redis-scan-capped",
    "flow-problem-flowTooLarge",
    "git-files-too-many",
    "git-log-detail-commits",
    "git-log-detail-too-many",
  ]);
  const NOUNS =
    "branches|changes|commits|connections|files|items|keys|lines|rows|runs|statements|terminals";

  it("does not put a plural noun after 1", () => {
    const bundle = new FluentBundle("en", { useIsolating: false });
    const wrong: string[] = [];
    for (const { source } of BUNDLED_RESOURCES.filter((r) => r.locale === "en")) {
      const resource = new FluentResource(source);
      bundle.addResource(resource);
      const ones = Object.fromEntries(
        [...source.matchAll(/\$(\w+)/g)].map(([, name]) => [name!, 1]),
      );
      for (const { id } of resource.body) {
        const value = bundle.getMessage(id)?.value;
        if (!value || ALWAYS_MANY.has(id)) continue;
        const text = bundle.formatPattern(value, ones, []);
        // 「{ $path } runs this app」 은 동사다.
        if (new RegExp(`(?<![\\d.,])1 (?:other \\w+ )?(?:${NOUNS})\\b(?! this)`).test(text))
          wrong.push(`${id}: ${text}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("task titles", () => {
  it.each(LOCALES)("translate every `task-title-*` id the host sends (%s)", (locale) => {
    const crates = fileURLToPath(new URL("../../../../crates", import.meta.url));
    const source = readdirSync(crates, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".rs"))
      .map((file) => readFileSync(join(crates, file), "utf8"))
      .join("\n");
    const titleIds = [
      ...new Set([...source.matchAll(/"(task-title-[a-z-]+)"/g)].map((m) => m[1]!)),
    ];
    expect(titleIds).toContain("task-title-indexing-files");
    const { t, problems } = strictTranslator(locale);
    const { title } = projectStrings(t).tasks;
    for (const id of titleIds) expect(title(id)).not.toBe(id);
    expect(problems).toEqual([]);
  });

  it("show other titles as they are", () => {
    const { t, used } = strictTranslator("en");
    expect(projectStrings(t).tasks.title("demo")).toBe("demo");
    expect(used.has("demo")).toBe(false);
  });
});

describe("keys the OS takes", () => {
  it("are explained in the language of the app", () => {
    const keys = ["cmd+q", "ctrl+space", "cmd+space"].map((k) =>
      reservedReason(parseKeySequence(k), "mac")!,
    );
    const said = (locale: string) => {
      const { t, problems } = strictTranslator(locale);
      const T = appStrings(t).findAction;
      const text = keys.map((k) => T.reserved(T.reservedKeys[k]));
      expect(problems).toEqual([]);
      return text;
    };
    expect(said("ko")[1]).toContain("입력 소스 전환");
    for (const text of said("en")) expect(text).not.toMatch(/[가-힣]/);
  });
});

describe("initialLocales", () => {
  it("uses the remembered choice, then the browser language, then English", () => {
    expect(initialLocales(["ko", "en"], ["en-US"])).toEqual(["ko", "en"]);
    expect(initialLocales(undefined, ["ko-KR", "en-US"])).toEqual(["ko", "en"]);
    expect(initialLocales(["fr", "en"], ["ja-JP"])).toEqual(["en"]);
    expect(initialLocales(undefined, [])).toEqual(["en"]);
  });
});

describe("selectedLanguage", () => {
  it("shows the language in use when the setting names it differently", () => {
    expect(selectedLanguage("system", ["ko", "en"])).toBe("system");
    expect(selectedLanguage("ko", ["ko", "en"])).toBe("ko");
    expect(selectedLanguage("ko-KR", ["ko", "en"])).toBe("ko");
    expect(selectedLanguage("ja", ["en"])).toBe("en");
  });
});
