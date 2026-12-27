// 표 하나(`invoices`)를 가진 가짜 DB(tab-window-back.mjs).

const COLUMNS = [
  { name: "id", dbType: "int4", nullable: false },
  { name: "name", dbType: "text", nullable: true },
];
const ROWS = Array.from({ length: 12 }, (_, i) => [{ int: i + 1 }, { text: `row ${i + 1}` }]);
const SESSION = {
  sessionId: "s1",
  projectId: "p1",
  connectionId: "main",
  mode: "auto",
  state: { kind: "idle" },
};
const RANGE = { from: 0, to: 8 };
const page = (items) => ({ items, nextCursor: null });

/** `openWindow` 의 `overrides`. */
export const dbAnswers = () => [
  { method: "db.session.resume", result: null },
  {
    method: "db.session.open",
    result: {
      session: SESSION,
      name: "billing (개발)",
      readOnly: false,
      production: false,
      driver: {
        id: "postgres",
        dialect: "postgres",
        capabilities: {
          sql: true,
          kv: false,
          serverCursor: true,
          cancel: true,
          transactions: true,
          savepoints: true,
          readOnlyTransaction: true,
          explain: true,
          metadata: true,
          schemas: true,
          multipleDatabases: false,
          sslModes: [],
        },
      },
      server: { version: "17", tls: "plaintext" },
    },
  },
  { method: "db.edit.rowKey", result: { key: { index: "pk", columns: ["id"], primary: true } } },
  { method: "db.schema.foreignKeys", result: page([]) },
  { method: "db.schema.schemas", result: page([{ name: "public", system: false, comment: null }]) },
  { method: "db.schema.databases", result: page([{ name: "billing" }]) },
  {
    method: "db.schema.objects",
    result: page([{ kind: "table", name: "invoices", comment: null }]),
  },
  { method: "db.sql.split", result: { statements: [RANGE] } },
  { method: "db.sql.statementAt", result: { statement: { index: 0, range: RANGE } } },
  {
    method: "db.sql.classify",
    result: {
      statements: [{ index: 0, range: RANGE, grade: "read", reasons: [] }],
      grade: "read",
      statementsHash: "h",
      effects: [],
      params: [],
    },
  },
  {
    method: "db.query.execute",
    chunks: [
      { kind: "accepted", executionId: "x1", statements: 1 },
      { kind: "started", index: 0, range: RANGE, grade: "read" },
      { kind: "columns", index: 0, columns: COLUMNS },
      { kind: "rows", index: 0, rows: ROWS },
      { kind: "done", index: 0, rowsAffected: null, elapsedMs: 1, truncated: false },
    ],
    ends: true,
  },
];
