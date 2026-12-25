// 화면 검사의 가짜 자료. 모두 지어낸 것이다.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = (path) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

export const NOW = Date.UTC(2026, 11, 20, 3, 0);
export const ROOT = "/Users/demo/work/billing-api";
const sha = (c) => c.repeat(40);

const project = (id, name, extra = {}) => ({
  id,
  name,
  host: "local",
  roots: [`/Users/demo/work/${name}`],
  favorite: false,
  tags: [],
  configMode: "repository",
  slug: name,
  createdAt: NOW - 9e9,
  openedAt: null,
  ...extra,
});

export const PROJECTS = [
  project("p1", "billing-api", { favorite: true, tags: ["kotlin"], openedAt: NOW - 36e5 }),
  project("p2", "admin-console", { tags: ["web"], openedAt: NOW - 864e5 }),
  project("p3", "infra-notes", { openedAt: NOW - 5 * 864e5 }),
  project("p4", "아주-긴-이름의-데이터-수집-파이프라인-프로젝트", { openedAt: NOW - 9 * 864e5 }),
];

const FILES = {
  "": [
    ["db", "dir"],
    ["docs", "dir"],
    ["src", "dir"],
    [".gitignore", "file"],
    ["api.http", "file"],
    ["build.gradle.kts", "file"],
    ["README.md", "file"],
  ],
  "/src": [
    ["main", "dir"],
    ["App.kt", "file"],
    ["InvoiceService.kt", "file"],
    ["TaxRules.kt", "file"],
  ],
  "/db": [
    ["schema.sql", "file"],
    ["seed.sql", "file"],
  ],
};

const list = (dir) => ({
  path: `${ROOT}${dir}`,
  entries: FILES[dir].map(([name, kind]) => ({
    name,
    kind,
    target: null,
    outside: false,
    size: kind === "file" ? 420 : 0,
    mtimeMs: NOW - 864e5,
    ignored: false,
  })),
});

const SOURCE = `package demo.billing

import demo.billing.invoice.InvoiceService

/** Entry point of the demo billing service. */
fun main(args: Array<String>) {
    val service = InvoiceService(rate = 0.1)
    val total = service.total(listOf(1200, 3400, 560))
    println("total = $total")
}
`;

/** 긴 파일(글자 치기 · 스크롤을 잴 때). */
const LONG_SOURCE = Array.from(
  { length: 3000 },
  (_, i) => `    val line${i} = service.total(listOf(${i}, ${i * 2}, ${i * 3})) // 합계 ${i}`,
).join("\n");

const read = (path, text) => ({
  method: "fs.read",
  when: { path },
  result: {
    path,
    size: text.length,
    mtimeMs: NOW - 864e5,
    offset: 0,
    eof: true,
    version: "v1",
    content: { kind: "text", text },
    judgment: {
      binary: false,
      encoding: "UTF-8",
      lossy: false,
      bom: null,
      lineEnding: "lf",
      longLines: false,
      sizeClass: "editable",
      editable: true,
      highlight: true,
    },
  },
});

const change = (path, staged, unstaged, extra = {}) => ({
  path,
  origPath: null,
  staged,
  unstaged,
  conflict: null,
  ...extra,
});

const STATUS = [
  change("src/InvoiceService.kt", "modified", null),
  change("src/App.kt", null, "modified"),
  change("db/schema.sql", null, "added"),
  change("src/TaxRules.kt", "modified", "modified"),
  change("api.http", null, "untracked"),
];

const setting = (key, type, scope, ko, extra = {}) => ({
  key,
  type,
  default: null,
  scope,
  layers: "any",
  description: { ko, en: ko },
  secret: false,
  agentWritable: true,
  remoteWritable: false,
  sync: "synced",
  ...extra,
});

const KEYS = [
  setting("editor.font_family", { kind: "text" }, "global", "코드 글꼴"),
  setting("editor.font_size", { kind: "int", min: 6, max: 72 }, "global", "코드 글자 크기(px)", {
    default: 13,
  }),
  setting("editor.ligatures", { kind: "bool" }, "global", "글꼴의 합자를 쓴다", { default: false }),
  setting("terminal.shell", { kind: "text" }, "global", "터미널이 띄울 셸"),
  setting(
    "terminal.keep_minutes",
    { kind: "int", min: 0, max: 1440 },
    "global",
    "닫은 셸을 살려 두는 시간(분)",
    {
      default: 10,
    },
  ),
  setting("lsp.*.enabled", { kind: "bool" }, "both", "언어 서버 사용"),
  setting(
    "open_with.default",
    { kind: "text" },
    "both",
    "기본 외부 도구(⌘⌥E)의 ID. 비워 두면 ‘다음에서 열기’ 창이 열립니다",
  ),
  setting("files.exclude", { kind: "textList" }, "both", "파일 트리와 검색에서 제외할 경로"),
  setting("sample.api_token", { kind: "text" }, "both", "예시 비밀 값", {
    secret: true,
    agentWritable: false,
  }),
  setting(
    "update.channel",
    { kind: "choice", choices: ["stable", "beta", "nightly"] },
    "global",
    "업데이트를 받을 채널",
    { default: "stable" },
  ),
];

const entry = (key, value, layer, redacted = false) => ({ key, value, layer, redacted });
const layered = (entries) =>
  ["builtin", "global", "shared", "personal"].map((layer) => ({
    layer,
    entries: entries.filter((e) => e.layer === layer),
  }));
const GLOBAL_ENTRIES = [
  entry("editor.font_family", "JetBrains Mono", "global"),
  entry("editor.font_size", 14, "global"),
  entry("sample.api_token", null, "global", true),
];
const PROJECT_ENTRIES = [
  entry("lsp.kotlin.enabled", true, "shared"),
  entry("open_with.default", "zed", "global"),
  entry("files.exclude", ["build", "out"], "personal"),
];
const target = (scope, path, exists) => ({ scope, path, exists, link: false });
const GLOBAL_TARGET = target("global", "/Users/demo/.config/pitwall/settings.toml", true);

const tool = (name, group, tier, enabled, description) => ({
  name,
  description,
  tier,
  group,
  inputSchema: { type: "object", properties: { projectId: { type: "string" } } },
  enabled,
  rule: "preset",
  key: "standard",
  recentCalls: name.length % 5,
});

const installed = (name, version, extra = {}) => ({
  name,
  version,
  previous: null,
  kind: "github",
  licenses: ["MIT"],
  checksum: "pinned",
  size: 48_200_000,
  installedAtMs: NOW - 3 * 864e5,
  sourceUrls: [`https://example.com/${name}`],
  bins: [name],
  problem: null,
  ...extra,
});

const db = (key, value, extra = {}) => ({
  key,
  fileKey: `db.${key}`,
  value,
  default: value,
  configured: false,
  min: 1,
  max: 10_000_000_000,
  unit: "rows",
  refused: null,
  ...extra,
});

const driver = (kind, sslModes) => ({
  kind,
  capabilities: {
    sql: kind !== "redis",
    kv: kind === "redis",
    serverCursor: false,
    cancel: true,
    transactions: true,
    savepoints: false,
    readOnlyTransaction: true,
    explain: true,
    metadata: true,
    schemas: kind === "postgres",
    multipleDatabases: false,
    sslModes,
  },
});
const SSL = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"];

const connection = (id, name, extra = {}) => ({
  id,
  config: {
    name,
    driver: "postgres",
    host: "db.example.com",
    port: 5432,
    database: "billing",
    user: "app",
    ...extra,
  },
  layers: ["shared"],
  readOnly: false,
  state: { kind: "ready" },
});

const client = (id, scope, entryState, isInstalled = true) => ({
  client: id,
  scope,
  installed: isInstalled,
  configPath: `/Users/demo/.config/${id}/config.json`,
  entry: entryState,
  writer: { kind: "file" },
});

const LOCALES = ["ko", "en"];

/** 가짜 Host 의 답. 앞엣것이 이긴다. */
export function answers({ theme, manyChanges = 0 } = {}) {
  const themeFile =
    theme ?? JSON.parse(readFileSync(repo("extensions/theme-default/themes/default.json"), "utf8"));
  const status = manyChanges
    ? Array.from({ length: manyChanges }, (_, i) =>
        change(
          `src/module${Math.floor(i / 40)}/File${String(i).padStart(5, "0")}.kt`,
          null,
          "modified",
        ),
      )
    : STATUS;
  return [
    {
      method: "i18n.get",
      result: {
        setting: "ko",
        locales: LOCALES,
        languages: [
          { locale: "en", name: "English", extension: "dev.pitwall.i18n-default" },
          { locale: "ko", name: "한국어", extension: "dev.pitwall.i18n-default" },
        ],
        resources: LOCALES.flatMap((locale) =>
          readdirSync(repo(`extensions/i18n-default/i18n/${locale}`)).map((path) => ({
            locale,
            file: `builtin:i18n-default/i18n/${locale}/${path}`,
            source: readFileSync(repo(`extensions/i18n-default/i18n/${locale}/${path}`), "utf8"),
            extension: "dev.pitwall.i18n-default",
          })),
        ),
      },
    },
    {
      method: "theme.get",
      result: { id: themeFile.id, extension: "dev.pitwall.theme-default", content: themeFile },
    },
    {
      method: "keymap.get",
      result: {
        id: "pitwall-default",
        extension: "dev.pitwall.keymap-default",
        kind: "base",
        content: readFileSync(repo("extensions/keymap-default/keymaps/default.toml"), "utf8"),
      },
    },
    { method: "config.get", result: { snapshot: { files: [], notices: [] }, error: null } },
    {
      method: "host.info",
      result: { hostId: "local", kind: "local", version: "0.1.0", os: "macos", arch: "aarch64" },
    },
    { method: "project.list", result: PROJECTS },
    ...PROJECTS.map((p) => ({ method: "project.get", when: { id: p.id }, result: p })),
    { method: "project.trust", result: { projectId: "p1", ownerId: "p1", state: "trusted" } },
    { method: "project.storage", result: { kind: "ok", path: "/Users/demo/data/state.db" } },
    { method: "project.claimTrustPrompt", result: false },
    {
      method: "project.resolve",
      result: { project: PROJECTS[0], root: ROOT, path: ROOT, worktree: null },
    },
    { method: "fs.list", when: { path: ROOT }, result: list("") },
    { method: "fs.list", when: { path: `${ROOT}/src` }, result: list("/src") },
    { method: "fs.list", when: { path: `${ROOT}/db` }, result: list("/db") },
    {
      method: "fs.stat",
      result: {
        path: `${ROOT}/src/App.kt`,
        kind: "file",
        target: null,
        size: 420,
        mtimeMs: NOW,
        readonly: false,
        sizeClass: "editable",
      },
    },
    read(`${ROOT}/src/App.kt`, SOURCE),
    read(`${ROOT}/src/InvoiceService.kt`, LONG_SOURCE),
    read(`${ROOT}/src/TaxRules.kt`, SOURCE),
    read(`${ROOT}/README.md`, "# billing-api\n\n청구 서비스의 예시 저장소다.\n"),
    { method: "fs.watch", chunks: [{ roots: [ROOT] }] },
    { method: "git.watch", chunks: [{ workTree: ROOT }] },
    { method: "git.status", result: { workTree: ROOT, entries: status, unsupported: null } },
    {
      method: "git.refs",
      result: {
        workTree: ROOT,
        head: { kind: "branch", name: "main", commit: sha("a") },
        branches: [
          {
            name: "main",
            refName: "refs/heads/main",
            commit: sha("a"),
            head: true,
            upstream: null,
          },
          {
            name: "feature/tax-rules",
            refName: "refs/heads/feature/tax-rules",
            commit: sha("b"),
            head: false,
            upstream: null,
          },
        ],
        remoteBranches: [],
        tags: [],
        unsupported: null,
        broken: [],
      },
    },
    { method: "git.operation", result: { operation: null } },
    { method: "git.repo", result: { repo: { workTree: ROOT } } },
    { method: "git.commit.template", result: { template: null, commentChar: "#" } },
    {
      method: "git.stash.list",
      result: {
        workTree: ROOT,
        stashes: [
          {
            index: 0,
            commit: sha("c"),
            message: "On main: 세금 규칙을 나누다 만 것",
            time: NOW / 1000 - 7200,
          },
          {
            index: 1,
            commit: sha("d"),
            message: "WIP on main: a1b2c3d Add invoice totals",
            time: NOW / 1000 - 86400,
          },
        ],
      },
    },
    { method: "config.keys", result: KEYS },
    {
      method: "config.values",
      when: { projectId: null },
      result: {
        projectId: null,
        entries: GLOBAL_ENTRIES,
        layers: layered(GLOBAL_ENTRIES),
        files: [],
        targets: [GLOBAL_TARGET],
      },
    },
    {
      method: "config.values",
      result: {
        projectId: "p1",
        entries: PROJECT_ENTRIES,
        layers: layered(PROJECT_ENTRIES),
        files: [],
        targets: [
          GLOBAL_TARGET,
          target("shared", `${ROOT}/.pitwall/project.toml`, true),
          target("personal", `${ROOT}/.pitwall/project.local.toml`, false),
        ],
      },
    },
    {
      method: "git.executable",
      result: {
        configured: null,
        program: "/opt/homebrew/bin/git",
        version: "2.52.0",
        minimum: "2.38.0",
        writesOff: null,
        pathSource: { kind: "loginShell", shell: "/bin/zsh" },
        shellFailure: null,
      },
    },
    {
      method: "db.settings.get",
      result: {
        items: [
          db("gridMaxRows", 100_000, { configured: true, max: 1_000_000 }),
          db("gridMaxBytes", 268_435_456, { unit: "bytes" }),
          db("cellMaxBytes", 1_048_576, { unit: "bytes" }),
          db("connectTimeout", 10, { unit: "seconds", max: 300 }),
          db("redisResponseTimeout", 5, { unit: "seconds", max: 300 }),
          db("redisKeySeparator", ":", { unit: "text", min: null, max: null }),
        ],
      },
    },
    {
      method: "mcp.settings.get",
      result: {
        file: "/Users/demo/.config/pitwall/settings.toml",
        preset: "standard",
        autoApprove: ["read"],
        groups: ["project", "run", "debug", "db", "git", "code", "open_with"].map((group) => ({
          group,
          enabled: group === "debug" ? false : null,
        })),
        retentionDays: 90,
        defaultRetentionDays: 90,
        maxRetentionDays: 3650,
        warnings: [],
        project: null,
        http: {
          enabled: true,
          port: 7425,
          url: "http://127.0.0.1:7425/mcp",
          listening: true,
          problem: null,
          tokenFile: "/Users/demo/.local/state/pitwall/mcp/http-token",
        },
      },
    },
    {
      method: "mcp.tools.list",
      result: [
        tool("project_list", "project", "read", true, "Lists the registered projects."),
        tool("run_start", "run", "execute", true, "Starts a run configuration."),
        tool("db_query", "db", "read", true, "Runs a read-only query on a connection."),
        tool("db_execute", "db", "write", false, "Runs a statement that changes data."),
        tool("git_status", "git", "read", true, "Shows the working tree status."),
        tool("code_search", "code", "read", true, "Searches symbols and text."),
      ],
    },
    {
      method: "mcp.clients.detect",
      result: {
        command: { program: "/Applications/Pitwall.app/Contents/MacOS/pitwall", args: ["mcp"] },
        commandProblem: null,
        targets: [
          client("claudeCode", "global", { kind: "same" }),
          client("codex", "global", { kind: "absent" }),
          client("cursor", "global", { kind: "different", existing: "/old/pitwall mcp" }),
        ],
      },
    },
    {
      method: "tools.list",
      result: {
        items: [
          installed("rust-analyzer", "2026-12-01"),
          installed("kotlin-lsp", "0.9.2", {
            licenses: ["Apache-2.0"],
            checksum: "none",
            previous: "0.9.1",
          }),
          installed("basedpyright", "1.30.0", { problem: "venv 를 만든 python 이 사라졌다" }),
        ],
        unreadable: [],
        installing: [],
      },
    },
    {
      method: "tools.updates",
      result: {
        items: [
          {
            name: "kotlin-lsp",
            installed: "0.9.2",
            available: "1.0.0",
            confirmRequired: true,
            checksum: "none",
          },
        ],
        registryVersion: "2026-12-10",
      },
    },
    {
      method: "tools.registry.status",
      result: {
        mode: "pinned",
        origin: "bundled",
        version: "2026-12-10",
        pinnedVersion: "2026-12-10",
        fetchedAtMs: null,
        fetching: false,
        lastError: null,
        supported: 412,
        target: "darwin_arm64",
        unreadable: 0,
        unsupported: 31,
        unsupportedByReason: {},
      },
    },
    { method: "lsp.servers.packages", result: [] },
    {
      method: "sync.status",
      result: {
        repo: "git@example.com:demo/pitwall-settings.git",
        enabled: true,
        includeProjects: true,
        lastSyncedCommit: "abc1234",
        last: null,
        running: false,
        reviewPending: 0,
        device: "demo-laptop",
      },
    },
    {
      method: "cli.status",
      result: {
        target: "/usr/local/bin/pitwall",
        app: "/Applications/Pitwall.app/Contents/MacOS/pitwall",
        source: { kind: "ok" },
        install: { kind: "missing" },
        onPath: { kind: "notFound" },
        pathSource: { kind: "loginShell", shell: "/bin/zsh" },
        pathStatus: { kind: "ok" },
      },
    },
    {
      method: "db.driver.list",
      result: [
        driver(
          "mysql",
          SSL.filter((m) => m !== "verify-ca"),
        ),
        driver("postgres", SSL),
        driver("redis", ["disable", "require", "verify-full"]),
        driver("sqlite", []),
      ],
    },
    {
      method: "db.connection.list",
      result: {
        connections: [
          connection("main", "billing (개발)"),
          connection("prod", "billing (운영)", { production: true, readOnly: true }),
        ],
        problem: null,
        stateProblem: null,
        trusted: true,
      },
    },
    { method: "db.ssh.hosts", result: { hosts: ["bastion.example.com"], problem: null } },
  ];
}

/** MCP 승인 요청. 시한(`expiresAt`)은 쓰는 쪽이 준다. */
export const APPROVAL = {
  id: 1,
  projectId: "p1",
  machine: null,
  notThisProject: false,
  session: "s1",
  client: "demo-agent",
  cli: false,
  tool: "fake_write",
  tier: "write",
  plan: {
    method: "test.write",
    tier: "write",
    summary: "write a.txt",
    changes: [{ kind: "text", label: "a.txt", text: "세율을 표로 뺀다.\nrate = 0.1" }],
    rules: { autoApprove: true, remember: { kind: "tool" }, policyAuto: false },
    hash: "sha256:1",
  },
  answers: ["deny", "once", "session"],
  timeoutSecs: 300,
};
