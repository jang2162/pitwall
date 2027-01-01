// 실행 · 디버그 장면의 가짜 답: 구성, 도는 실행, 멈춘 디버그 세션, 브레이크포인트. 모두 지어낸 것이다. `overrides` 로 준다.

import { NOW, ROOT } from "./data.mjs";

const config = (id, name, command, more = {}) => ({
  id,
  config: {
    name,
    type: "shell",
    command,
    cwd: null,
    env: { PORT: "5173" },
    envFile: [".env.local"],
    ...more,
  },
  layers: [{ origin: "shared", path: `${ROOT}/.pitwall/run/${id}.toml` }],
});

const run = (runId, over) => ({
  runId,
  projectId: "p1",
  config: runId,
  name: runId,
  kind: "process",
  launchedBy: { kind: "window" },
  worktree: null,
  cwd: ROOT,
  profile: null,
  pid: 4242,
  state: "running",
  exit: null,
  startedAt: NOW - 90_000,
  endedAt: null,
  restartOf: null,
  logStart: 0,
  logEnd: 0,
  ports: [],
  ...over,
});

const frame = (id, name, file, line) => ({
  id,
  name,
  path: `${ROOT}/src/${file}`,
  sourceReference: null,
  line,
  column: 1,
  presentationHint: null,
  token: null,
});

const variable = (name, value, type, variablesReference = 0) => ({
  name,
  value,
  type,
  evaluateName: name,
  variablesReference,
  namedVariables: null,
  indexedVariables: null,
});

const SHOWN = {
  key: "dev",
  name: "Dev Server",
  kind: "shell",
  argv: ["/bin/zsh", "-l", "-c", "pnpm dev --token demo"],
  cwd: "app",
  profile: null,
  env: [
    { name: "API_TOKEN", value: "•••• (sha256 1a2b3c4d)", masked: true },
    { name: "PORT", value: "5173", masked: false },
  ],
  envFiles: [{ path: ".env.local", sha256: "0123456789ab" }],
  definition: "vite --host",
  definitionSource: `${ROOT}/package.json`,
  secretLooking: true,
  recordable: true,
};

/** 디버그 세션이 멈췄다는 이벤트. 장면이 창을 연 뒤 보낸다. */
export const STOPPED = {
  runId: "app",
  session: null,
  threadId: 1,
  reason: "breakpoint",
  description: null,
  text: null,
  allThreadsStopped: true,
};

/** 기록의 한 줄. `ago` 는 시작한 지 몇 분인가. */
const past = (runId, ago, over = {}) => ({
  id: 1000 - ago,
  runId,
  config: runId.split("-")[0],
  name: runId.split("-")[0],
  kind: "process",
  configType: "npm",
  launchedBy: "person",
  client: null,
  worktree: null,
  cwd: ROOT,
  profile: null,
  startedAt: NOW - ago * 60_000,
  endedAt: NOW - ago * 60_000 + 42_000,
  outcome: "exited",
  exit: { code: 0, signal: null },
  stopped: false,
  unexpectedExit: false,
  restartOf: null,
  log: "kept",
  logBytes: 120,
  ...over,
});

const HISTORY = [
  past("test-3", 12),
  past("test-2", 34, {
    exit: { code: 1, signal: null },
    launchedBy: "agent",
    client: "claude-code",
  }),
  past("dev-1", 95, { name: "Dev Server", exit: { code: 143, signal: null }, stopped: true }),
  past("test-1", 180),
];
const LOG = "> test\r\n\r\nTests  42 passed (42)\r\n";

export const runAnswers = () => [
  {
    method: "run.history.list",
    result: { entries: HISTORY, more: false, enabled: true, logs: true },
  },
  {
    method: "run.history.log",
    result: { entry: HISTORY[0], data: Buffer.from(LOG).toString("base64") },
  },
  {
    method: "run.config.list",
    result: {
      configs: [
        config("dev", "Dev Server", "pnpm dev"),
        config("test", "test", undefined, { type: "npm", script: "test" }),
      ],
      unusable: [],
      detected: [],
      detectProblems: [],
      taskLists: [],
      problem: null,
    },
  },
  {
    method: "run.list",
    result: {
      runs: [
        run("dev", {
          name: "Dev Server",
          ports: [{ port: 5173, allAddresses: true, addresses: ["0.0.0.0"] }],
        }),
        run("e2e", { launchedBy: { kind: "agent", session: "s1", client: "claude-code" } }),
        run("test", { state: "exited", exit: { code: 1, signal: null }, endedAt: NOW }),
        run("app", { kind: "debug" }),
      ],
    },
  },
  {
    method: "run.start",
    error: { code: 7001, message: "not seen", data: { hash: "sha256:demo", shown: SHOWN } },
  },
  {
    method: "debug.threads",
    result: {
      threads: [
        { id: 1, name: "main" },
        { id: 2, name: "worker" },
      ],
    },
  },
  {
    method: "debug.stack",
    result: {
      frames: [frame(11, "taxOf", "App.kt", 3), frame(12, "main", "App.kt", 9)],
      totalFrames: 2,
    },
  },
  {
    method: "debug.scopes",
    result: {
      scopes: [
        {
          name: "Locals",
          variablesReference: 100,
          namedVariables: 3,
          indexedVariables: null,
          expensive: false,
        },
      ],
    },
  },
  {
    method: "debug.variables",
    result: {
      variables: [variable("amount", "12000", "Int"), variable("rate", "0.1", "Double")],
      start: 0,
      count: 100,
    },
  },
  {
    method: "debug.breakpoints.list",
    result: {
      files: [
        {
          path: "src/App.kt",
          breakpoints: [
            { line: 3, enabled: true, condition: "amount > 10000" },
            { line: 9, enabled: false },
          ],
        },
        { path: "src/Tax.kt", breakpoints: [{ line: 12, enabled: true, logMessage: "{rate}" }] },
      ],
      problem: null,
    },
  },
];
