// 화면 검사(run.mjs)의 가짜 네이티브. 배포용으로 지은 앱(`vite build`)을 고치지 않고 그대로 열 수 있게, 페이지가 뜨기 전에
// `window.__TAURI_INTERNALS__` 를 넣어 Tauri IPC 와 Host RPC 에 메모리에서 답한다. 전 · 후 두 빌드를 같은 조건으로 견주는 데 쓴다.
//
// `data.mjs` 가 정하지 않은 메서드는 생성물 schema.json 의 결과 스키마에서 가장 빈 값(널 · 빈 목록 · 첫 고름)을 만들어 답한다.
// 자료는 모두 지어낸 것이고 파일 · 네트워크를 읽지 않는다.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = (path) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));

/** 스키마에 맞는 가장 빈 값. */
function emptyOf(schema, defs, depth = 0) {
  if (schema === true || schema === undefined || depth > 12) return null;
  if (schema.$ref) return emptyOf(defs[schema.$ref.split("/").pop()], defs, depth + 1);
  if ("const" in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (Array.isArray(schema.type) && schema.type.includes("null")) return null;
  const any = schema.anyOf ?? schema.oneOf;
  if (any) {
    if (any.some((s) => s.type === "null")) return null;
    return emptyOf(any[0], defs, depth + 1);
  }
  if (schema.allOf)
    return Object.assign({}, ...schema.allOf.map((s) => emptyOf(s, defs, depth + 1)));
  switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(schema.properties ?? {})
          .filter(([name]) => (schema.required ?? []).includes(name))
          .map(([name, s]) => [name, emptyOf(s, defs, depth + 1)]),
      );
    case "array":
      return [];
    case "string":
      return "";
    case "integer":
    case "number":
      return schema.minimum ?? 0;
    case "boolean":
      return false;
    default:
      return null;
  }
}

/** 메서드마다 { kind, empty }. */
export function rpcDefaults() {
  const { methods } = JSON.parse(
    readFileSync(repo("packages/rpc-client/src/generated/schema.json"), "utf8"),
  );
  return Object.fromEntries(
    Object.entries(methods).map(([name, m]) => {
      const schema = m.kind === "stream" ? m.item : m.result;
      return [name, { kind: m.kind, empty: emptyOf(schema, schema?.$defs ?? {}) }];
    }),
  );
}

/** 페이지 안에서 돈다(`page.addInitScript`). 밖의 이름을 쓰지 않는다. */
export function installFakeNative({ defaults, answers, label, tabs, fixedTime, frozen }) {
  if (fixedTime) {
    const start = performance.now();
    const real = Date;
    const now = () => (frozen ? fixedTime : fixedTime + (performance.now() - start));
    globalThis.Date = class extends real {
      constructor(...args) {
        super(...(args.length ? args : [now()]));
      }
      static now() {
        return now();
      }
    };
  }
  const callbacks = new Map();
  let nextCallback = 1;
  let nextConn = 1;
  let nextStream = 1;
  const calls = (window.__calls = []);
  let windows = 0;
  const listeners = new Map();
  const conns = new Map();
  const streams = [];
  /** 끊긴 다른 머신. */
  const gone = new Set();
  const transformCallback = (fn, once = false) => {
    const id = nextCallback++;
    callbacks.set(id, (value) => {
      if (once) callbacks.delete(id);
      return fn?.(value);
    });
    return id;
  };
  const runCallback = (id, value) => callbacks.get(id)?.(value);

  function rpc(conn, frame) {
    const { id, method, params } = frame;
    if (id === undefined) return;
    calls.push({ method, params });
    const send = (m) => {
      const message = { jsonrpc: "2.0", ...m };
      // 실제 IPC 처럼 다음 일감에 도착한다.
      setTimeout(() => runCallback(conn.channel, { index: conn.index++, message }), 0);
    };
    const reply = (result) => send({ id, result });
    if (method === "events.subscribe") {
      const subscriptionId = nextStream++;
      conn.subs.set(subscriptionId, params);
      return reply({ subscriptionId });
    }
    // 장면이 부를 때마다 답을 만든다(고침을 받아 고친 글을 주는 `flow.edit` 등).
    const live = window.__answer?.(method, params);
    if (live !== undefined) return reply(live);
    const rule = answers.find((a) => {
      if (a.method !== method) return false;
      // `host` 는 다른 머신의 Host 에 연 연결의 답이다.
      if (a.host !== conn.host) return false;
      return Object.entries(a.when ?? {}).every(
        ([k, v]) => JSON.stringify(params?.[k] ?? null) === JSON.stringify(v),
      );
    });
    if (rule?.hang) return;
    if (rule?.error) return send({ id, error: rule.error });
    const known = defaults[method];
    if (!known) return send({ id, error: { code: -32601, message: `no method ${method}` } });
    const result = rule ? rule.result : known.empty;
    if (known.kind !== "stream") {
      // 요청한 경로를 되돌려 주는 답(`fs.list` · `fs.stat` · `fs.read`).
      if (rule === undefined && result && typeof result === "object" && "path" in result)
        return reply({ ...result, path: params?.path ?? "" });
      return reply(result);
    }
    const streamId = nextStream++;
    streams.push({
      method,
      chunk: (data) => send({ method: "stream.chunk", params: { streamId, data } }),
    });
    reply({ streamId });
    // 정하지 않은 스트림은 열어 두기만 한다 — 빈 조각은 「암호를 묻는다」 처럼 뜻이 있는 것이 있다.
    for (const data of rule?.chunks ?? [])
      send({ method: "stream.chunk", params: { streamId, data } });
    if (rule?.ends) send({ method: "stream.end", params: { streamId, status: "completed" } });
  }

  /** 열린 스트림에 조각을 보낸다(장면이 부른다) — 뒤늦게 오는 MCP 승인 요청 등. */
  window.__stream = (method, data) => {
    for (const s of streams) if (s.method === method) s.chunk(data);
  };

  /** 다른 머신과의 연결을 끊는다(장면이 부른다). */
  window.__dropHost = (host) => {
    gone.add(host);
    for (const [id, conn] of conns)
      if (conn.host === host) {
        conns.delete(id);
        runCallback(conn.channel, { index: conn.index++, message: { pitwallTransport: "closed" } });
      }
  };

  /** Host 의 이벤트를 보낸다(장면이 부른다). */
  window.__emit = (topic, payload, projectId = null) => {
    for (const conn of conns.values())
      for (const [subscriptionId, s] of conn.subs)
        if (s.topics.includes(topic)) {
          const message = {
            jsonrpc: "2.0",
            method: "events.event",
            params: { subscriptionId, projectId, topic, payload },
          };
          runCallback(conn.channel, { index: conn.index++, message });
        }
  };

  const invoke = async (command, args = {}) => {
    switch (command) {
      case "rpc_page":
        return 1;
      case "rpc_connect": {
        const machine = args.target.member?.host ?? args.target.hostId ?? "local";
        const host = machine === "local" ? undefined : machine;
        if (gone.has(host)) throw new Error("unknownHost");
        const conn = nextConn++;
        conns.set(conn, { channel: args.channel.id, index: 0, subs: new Map(), host });
        return conn;
      }
      case "rpc_send": {
        const conn = conns.get(args.conn);
        if (!conn) throw new Error("closed");
        return rpc(conn, args.frame);
      }
      case "rpc_disconnect":
        conns.delete(args.conn);
        return null;
      case "plugin:event|listen": {
        const id = nextCallback++;
        listeners.set(id, { event: args.event, handler: args.handler });
        return id;
      }
      case "plugin:event|unlisten":
        return void listeners.delete(args.eventId);
      case "tabs_list":
        return tabs;
      case "tabs_move_targets":
        return [];
      case "take_pending_project_opens":
        return (window.__opens ?? []).splice(0);
      case "path_kind":
        return "missing";
      // 에디터 탭의 새 창을 메뉴로 열 자리와, 그 창의 label.
      case "tab_window_beside":
        return { left: 88, top: 138, width: args.width, height: args.height };
      case "tab_window_claim":
        return `popout-${++windows}`;
      case "tabs_ack_close":
        return true;
      case "tabs_drag_move":
        return false;
      default:
        calls.push({ command, args: JSON.parse(JSON.stringify(args)) });
        return null;
    }
  };
  /** Rust 가 보내는 창 이벤트(메뉴 등). */
  window.__native = (event, payload) => {
    for (const [id, l] of listeners)
      if (l.event === event) runCallback(l.handler, { event, id, payload });
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { label, windowLabel: label } },
    transformCallback,
    unregisterCallback: (id) => callbacks.delete(id),
    runCallback,
    callbacks,
    invoke,
    convertFileSrc: (path) => path,
    plugins: {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event, id) => listeners.delete(id),
  };
}
