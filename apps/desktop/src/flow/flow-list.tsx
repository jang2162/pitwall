// 툴 윈도우 「흐름」(시안 1 가 · 3 가): 저장한 흐름과 그 아래의 저장한 쿼리. 신뢰하지 않은 프로젝트에서는 이름만 보인다.
//
// 두 목록은 앱의 다른 트리와 같은 부품이다(10-ui.md 「트리」): 한 번 누르면 고르고, Enter · 더블클릭이 연다. ⌫(Win/Linux `Delete`)는 고른 것을
// 지운다. 줄의 단추는 고른 것과 상관없이 그 줄에만 한다.

import { Field, TextInput } from "@develma/ui";
import { ERROR_CODE, type FlowQuerySummary, type FlowSummary } from "@pitwall/rpc-client";
import { FileCode2, Play, Plus, Trash2, TriangleAlert, Workflow } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { useStore } from "zustand";

import { useAppStrings } from "../i18n/app-strings";
import { useKeymap } from "../keymap/keymap-provider";
import { keymapPlatform } from "../keymap/platform";
import { agentLine } from "../mcp/agent-text";
import { useNotify } from "../notifications/notifications";
import { TRUST_ACTION } from "../trust/trust";
import { Button } from "../ui/button";
import { ContextMenu, MenuItem, useContextMenu } from "../ui/context-menu";
import { ConfirmDialog, Dialog } from "../ui/dialog";
import { FOCUS_FRAME, FOCUS_FRAME_CHILD } from "../ui/focus-ring";
import { MONO_TEXT } from "../ui/inputs";
import { NOTHING, type Picked } from "../ui/tree/selection";
import { treeRowClass } from "../ui/tree/tree-row";
import { useTree } from "../ui/tree/use-tree";
import { fileFrom } from "./file-name";
import { errorText, isCode } from "./flow-draft";
import { type FlowHub, flowHubStore, unsureStep } from "./flow-hub";
import { readFlow, writingFlows } from "./flow-model";
import { FlowRunDialog } from "./flow-run-dialog";
import { isFileProblem, useFlowStrings } from "./strings";

const HEAD =
  "flex items-center gap-1 px-2 pt-2 pb-0.5 text-ui-sm font-semibold text-ui-muted-foreground";
/** 줄의 높이(px). 글이 두 줄 이상이면 더 높다 — PageUp · PageDown 의 거리에만 쓴다. */
const ROW_HEIGHT = 40;
/** 파일 이름(`pw_run::config::valid_id`). */
const FILE = /^[a-z0-9_-]{1,64}$/;

export function FlowListToolWindow() {
  const F = useFlowStrings();
  const hub = useStore(flowHubStore, (s) => s.hub);
  return (
    <div className="h-full overflow-auto bg-ui-panel text-ui-base text-ui-foreground">
      {hub ? (
        <FlowLists hub={hub} />
      ) : (
        <p className="p-3 text-ui-muted-foreground">{F.editor.loading}</p>
      )}
    </div>
  );
}

type Asked =
  | { kind: "new" }
  | { kind: "removeFlow"; flows: readonly FlowSummary[] }
  | { kind: "removeQuery"; queries: readonly FlowQuerySummary[] }
  | {
      kind: "run";
      id: string;
      name: string;
      inputs: Parameters<typeof FlowRunDialog>[0]["inputs"];
    };

function FlowLists({ hub }: { hub: FlowHub }) {
  const F = useFlowStrings();
  const notify = useNotify();
  const { registry } = useKeymap();
  const { list, failure, runs, catalog } = useStore(hub.store);
  const [asked, setAsked] = useState<Asked>();
  const failed = (title: string) => (e: unknown) =>
    notify({ level: "error", title, body: errorText(e) });

  const open = (flowId: string, name: string, fresh = false) =>
    void registry.run("flow.open", { flowId, name, fresh });
  const run = async (flow: FlowSummary) => {
    const name = flow.name ?? flow.id;
    try {
      const file = await hub.client.call("flow.get", { ...hub.target, id: flow.id });
      const draft = await hub.client.call("flow.edit", {
        ...hub.target,
        text: file.text,
        edits: [],
      });
      setAsked({ kind: "run", id: flow.id, name, inputs: readFlow(draft.model)?.inputs ?? [] });
    } catch (e) {
      failed(F.confirm.failed)(e);
    }
  };
  const remove = async (what: Extract<Asked, { kind: "removeFlow" | "removeQuery" }>) => {
    setAsked(undefined);
    // 물을 때 보인 것의 지문으로 지운다. 지금 지문을 새로 읽으면, 묻는 사이(git pull · 에이전트) 바뀐 파일을 보지 못한 채 지운다.
    const gone = (f: { id: string; hash?: string | null }) => ({
      ...hub.target,
      id: f.id,
      text: null,
      before: f.hash ?? null,
    });
    const each =
      what.kind === "removeFlow"
        ? what.flows.map((f) => ({
            name: flowName(f),
            run: () => hub.client.call("flow.save", gone(f)),
          }))
        : what.queries.map((q) => ({
            name: queryName(q),
            run: () => hub.client.call("flow.saveQuery", gone(q)),
          }));
    // 하나가 안 되어도 나머지는 지운다. 못 지운 것은 이름과 함께 알린다.
    const wrong: string[] = [];
    for (const { name, run } of each)
      try {
        await run();
      } catch (e) {
        const why = isCode(e, ERROR_CODE.CONFLICT) ? F.list.removeChanged : errorText(e);
        wrong.push(`${name}: ${why}`);
      }
    if (wrong.length > 0)
      notify({ level: "error", title: F.list.removeFailed, body: wrong.join("\n") });
    void hub.reload();
  };

  if (failure !== undefined && !list)
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-3">
        <p>{F.list.failed}</p>
        <p className="break-words text-ui-muted-foreground select-text">{failure}</p>
        <Button onClick={() => void hub.reload()}>{F.retry}</Button>
      </div>
    );
  if (!list) return <p className="p-3 text-ui-muted-foreground">{F.editor.loading}</p>;
  const { trusted, flows, queries } = list;
  const connectionName = (id: string | null | undefined) =>
    catalog.connections.find((c) => c.id === id)?.name ?? id ?? "";
  const writing = writingFlows(flows);
  return (
    <div data-testid="flow-list">
      {!trusted && (
        <div className="flex flex-col items-start gap-2 border-b border-ui-border p-2">
          <p className="break-keep">{F.list.untrusted}</p>
          <Button onClick={() => void registry.run(TRUST_ACTION)}>{F.list.trust}</Button>
        </div>
      )}
      <h2 className={HEAD}>
        <span className="flex-1">{F.flows}</span>
        <Button
          size="icon"
          variant="ghost"
          aria-label={F.list.create}
          title={F.list.create}
          disabled={!trusted}
          onClick={() => setAsked({ kind: "new" })}
        >
          <Plus size={13} aria-hidden />
        </Button>
      </h2>
      {trusted && flows.length === 0 && (
        <div className="flex flex-col items-center gap-2 p-4 text-center">
          <p>{F.list.empty}</p>
          <p className="break-keep text-ui-muted-foreground">{F.list.emptyHint}</p>
          <Button variant="primary" onClick={() => setAsked({ kind: "new" })}>
            {F.list.create}
          </Button>
        </div>
      )}
      <Rows
        label={F.flows}
        testId="flows"
        items={flows.map((flow) => {
          const name = flowName(flow);
          const code = flow.problemCode;
          const line = flow.problem
            ? code !== null && isFileProblem(code)
              ? F.problem(
                  {
                    code,
                    names: flow.problemLine === null ? [] : [String(flow.problemLine)],
                    message: flow.problem,
                  },
                  [],
                )
              : F.list.hasProblems
            : [F.list.steps(flow.steps), writing.has(flow.id) ? F.writes : ""]
                .filter(Boolean)
                .join(" · ");
          return {
            key: flow.id,
            name,
            icon: flow.problem ? <Warn /> : <Mark icon={Workflow} />,
            line: trusted ? line : "",
            detail: flow.problem ?? undefined,
            warn: flow.problem !== null,
            disabled: !trusted,
            open: () => open(flow.id, flow.name ?? flow.id),
            run: flow.problem ? undefined : () => void run(flow),
          };
        })}
        onRemove={(ids) =>
          setAsked({ kind: "removeFlow", flows: flows.filter((f) => ids.includes(f.id)) })
        }
      />
      <h2 className={HEAD}>
        <span className="flex-1">{F.list.queries}</span>
        <Button
          size="icon"
          variant="ghost"
          aria-label={F.list.newQuery}
          title={F.list.newQuery}
          disabled={!trusted}
          onClick={() => void registry.run("db.console.open")}
        >
          <Plus size={13} aria-hidden />
        </Button>
      </h2>
      {trusted && queries.length === 0 && (
        <p className="px-2 py-1 text-ui-muted-foreground">{F.list.noQueries}</p>
      )}
      <Rows
        label={F.list.queries}
        testId="saved-queries"
        items={queries.map((q) => ({
          key: q.id,
          name: queryName(q),
          icon: q.problem ? <Warn /> : <Mark icon={FileCode2} />,
          line: q.problem
            ? F.list.queryUnreadable
            : [
                connectionName(q.query?.connection),
                ...(q.query?.params ?? []).map((p) => `:${p.name}`),
              ]
                .filter(Boolean)
                .join(" · "),
          detail: q.problem ?? undefined,
          warn: q.problem !== null,
          disabled: !trusted || !q.query,
          open: () =>
            q.query &&
            void registry.run("db.console.openText", {
              connectionId: q.query.connection,
              title: q.query.name,
              text: q.query.sql,
            }),
          run: undefined,
        }))}
        onRemove={(ids) =>
          setAsked({ kind: "removeQuery", queries: queries.filter((q) => ids.includes(q.id)) })
        }
      />
      {asked?.kind === "new" && (
        <NewFlow
          taken={flows.map((f) => f.id)}
          onClose={() => setAsked(undefined)}
          onMake={(id, name) => {
            setAsked(undefined);
            open(id, name, true);
          }}
        />
      )}
      {asked?.kind === "run" && (
        <FlowRunDialog
          calls={hub.client}
          projectId={hub.projectId}
          worktree={hub.worktree}
          flowId={asked.id}
          name={agentLine(asked.name)}
          inputs={asked.inputs}
          unsure={unsureStep(runs, asked.id)}
          onClose={() => setAsked(undefined)}
          onStarted={(started) => {
            setAsked(undefined);
            void hub.started(started);
            open(asked.id, asked.name);
          }}
        />
      )}
      {(asked?.kind === "removeFlow" || asked?.kind === "removeQuery") && (
        <RemoveConfirm
          names={
            asked.kind === "removeFlow" ? asked.flows.map(flowName) : asked.queries.map(queryName)
          }
          kind={asked.kind === "removeFlow" ? "flow" : "query"}
          onAnswer={(ok) => (ok ? void remove(asked) : setAsked(undefined))}
        />
      )}
    </div>
  );
}

const flowName = (flow: FlowSummary) => agentLine(flow.name ?? flow.id);
const queryName = (q: FlowQuerySummary) => agentLine(q.query?.name ?? q.id);

function RemoveConfirm({
  names,
  kind,
  onAnswer,
}: {
  names: readonly string[];
  kind: "flow" | "query";
  onAnswer(ok: boolean): void;
}) {
  const F = useFlowStrings();
  const body = kind === "flow" ? F.list.removeFlow : F.list.removeQuery;
  const one = names.length === 1;
  return (
    <ConfirmDialog
      danger
      testId="flow-remove"
      title={one ? F.list.removeTitle(names[0]!, kind) : F.list.removeMany(names.length, kind)}
      description={body}
      confirmLabel={one ? F.list.remove : F.list.removeCount(names.length)}
      cancelLabel={F.cancel}
      onAnswer={onAnswer}
    >
      {!one && (
        <ul className="max-h-60 overflow-auto">
          {names.map((name, i) => (
            <li key={i} className="truncate">
              {name}
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}

const Mark = ({ icon: Icon }: { icon: typeof Workflow }) => (
  <Icon size={13} aria-hidden className="mt-0.5 flex-none text-ui-muted-foreground" />
);
const Warn = () => (
  <TriangleAlert size={13} aria-hidden className="mt-0.5 flex-none text-ui-warning" />
);

function Remove({ name, onClick }: { name: string; onClick(): void }) {
  const F = useFlowStrings();
  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label={`${F.list.remove}: ${name}`}
      title={F.list.remove}
      onClick={onClick}
    >
      <Trash2 size={12} aria-hidden />
    </Button>
  );
}

interface Row {
  key: string;
  icon: ReactNode;
  name: string;
  line: string;
  /** Host 의 자세한 글. */
  detail: string | undefined;
  warn: boolean;
  /** 열 수도 지울 수도 없다(신뢰하지 않은 프로젝트, 읽지 못한 쿼리). */
  disabled: boolean;
  open(): void;
  run: (() => void) | undefined;
}

function Rows({
  label,
  testId,
  items,
  onRemove,
}: {
  label: string;
  testId: string;
  items: readonly Row[];
  onRemove(keys: readonly string[]): void;
}) {
  const F = useFlowStrings();
  const treeStrings = useAppStrings().tree;
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const scroller = useRef<HTMLDivElement>(null);
  const { menu, open: openMenu } = useContextMenu();
  const row = (key: string | undefined) => items.find((r) => r.key === key);
  const removable = (keys: readonly string[]) => keys.filter((k) => row(k)?.disabled === false);
  const removePicked = () => {
    const keys = removable(ui.picked.selected);
    if (keys.length > 0) onRemove(keys);
  };
  const ui = useTree({
    items: items.map((r) => ({ key: r.key, depth: 0, label: r.name })),
    picked,
    onPick: setPicked,
    scroller,
    rowHeight: ROW_HEIGHT,
    scrollTo: (index) => scroller.current?.children[index]?.scrollIntoView({ block: "nearest" }),
    onActivate: (key) => {
      const r = row(key);
      if (r && !r.disabled) r.open();
    },
    onMenu: (e, at) => removable(ui.picked.selected).length > 0 && openMenu(e, at),
    onKey: (e) => {
      if (!isRemoveKey(e)) return false;
      removePicked();
      return true;
    },
  });
  if (items.length === 0) return null;
  const chosen = removable(ui.picked.selected);
  const many = chosen.length > 1;
  const only = many ? undefined : row(chosen[0]);
  const single = { disabledReason: many ? treeStrings.oneOnly : undefined };
  return (
    <div className={FOCUS_FRAME}>
      {ui.searchBox}
      <div
        ref={scroller}
        aria-label={label}
        data-testid={testId}
        {...ui.treeProps}
        className={FOCUS_FRAME_CHILD}
      >
        {items.map((r, index) => (
          <div
            {...ui.rowProps(index)}
            key={r.key}
            aria-disabled={r.disabled || undefined}
            onContextMenu={(e) => {
              const keys = ui.pickForMenu(index).selected;
              if (removable(keys).length > 0) openMenu(e);
            }}
            className={`flex cursor-default items-start pr-1 ${treeRowClass({ picked: ui.isPicked(r.key), lead: index === ui.leadIndex })}`}
          >
            <span className="flex min-w-0 flex-1 items-start gap-1.5 px-2 py-1">
              {r.icon}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{r.name}</span>
                {r.line !== "" && (
                  <span
                    className={`block text-ui-sm break-keep ${r.warn ? "text-ui-warning" : "text-ui-muted-foreground"}`}
                  >
                    {r.line}
                  </span>
                )}
                {r.detail !== undefined && (
                  <span className="block text-ui-sm break-words text-ui-muted-foreground" lang="en">
                    {agentLine(r.detail, 300)}
                  </span>
                )}
              </span>
            </span>
            {!r.disabled && (
              // 단추의 누름은 줄의 것이 아니다 — 고른 것을 바꾸거나 흐름을 열지 않는다.
              <span
                className="flex flex-none pt-0.5"
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {r.run && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={F.list.run(r.name)}
                    title={F.list.run(r.name)}
                    onClick={r.run}
                  >
                    <Play size={12} aria-hidden />
                  </Button>
                )}
                <Remove name={r.name} onClick={() => onRemove([r.key])} />
              </span>
            )}
          </div>
        ))}
      </div>
      <ContextMenu {...menu} label={only?.name ?? label} fallbackFocusRef={scroller}>
        {items.some((r) => r.run) && (
          <MenuItem
            id="run"
            disabled={many || only?.run === undefined}
            {...single}
            textValue={F.editor.run}
            onSelect={() => only?.run?.()}
          >
            {F.editor.run}
          </MenuItem>
        )}
        <MenuItem id="remove" textValue={F.list.remove} onSelect={removePicked}>
          {F.list.remove}
        </MenuItem>
      </ContextMenu>
    </div>
  );
}

/** 파일 트리의 삭제(`fileTree.delete`)와 같은 키. */
function isRemoveKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return false;
  return (
    e.key === "Delete" || (e.key === "Backspace" && keymapPlatform(navigator.userAgent) === "mac")
  );
}

export function NewFlow({
  taken,
  onClose,
  onMake,
}: {
  taken: readonly string[];
  onClose(): void;
  onMake(id: string, name: string): void;
}) {
  const F = useFlowStrings();
  const [name, setName] = useState("");
  const [typedFile, setFile] = useState<string>();
  const file = typedFile ?? fileFrom(name);
  const wrong =
    file === ""
      ? undefined
      : taken.includes(file)
        ? F.list.fileTaken
        : FILE.test(file)
          ? undefined
          : F.list.fileRule;
  return (
    <Dialog
      size="sm"
      testId="flow-new"
      title={F.list.create}
      onClose={onClose}
      footer={
        <>
          <Button size="md" onClick={onClose}>
            {F.cancel}
          </Button>
          <Button
            size="md"
            variant="primary"
            disabled={name.trim() === "" || file === "" || wrong !== undefined}
            onClick={() => onMake(file, name.trim())}
          >
            {F.list.make}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={F.list.name}>
          <TextInput size="sm" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label={F.list.file}
          description={file === "" ? F.list.fileRule : `.pitwall/flow/${file}.toml`}
          isInvalid={wrong !== undefined}
          errorMessage={wrong}
        >
          <TextInput
            size="sm"
            style={MONO_TEXT}
            value={file}
            spellCheck={false}
            onChange={(e) => setFile(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
