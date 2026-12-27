// 툴 윈도우 「흐름」(시안 1 가 · 3 가): 저장한 흐름과 그 아래의 저장한 쿼리. 신뢰하지 않은 프로젝트에서는 이름만 보인다.

import { Field, TextInput } from "@develma/ui";
import type { FlowQuerySummary, FlowSummary } from "@pitwall/rpc-client";
import { FileCode2, Play, Plus, Trash2, TriangleAlert, Workflow } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useStore } from "zustand";

import { useKeymap } from "../keymap/keymap-provider";
import { agentLine } from "../mcp/agent-text";
import { useNotify } from "../notifications/notifications";
import { TRUST_ACTION } from "../trust/trust";
import { Button } from "../ui/button";
import { ConfirmDialog, Dialog } from "../ui/dialog";
import { MONO_TEXT } from "../ui/inputs";
import { fileFrom } from "./file-name";
import { errorText } from "./flow-draft";
import { type FlowHub, flowHubStore } from "./flow-hub";
import { readFlow, writingFlows } from "./flow-model";
import { FlowRunDialog } from "./flow-run-dialog";
import { isFileProblem, useFlowStrings } from "./strings";

const HEAD =
  "flex items-center gap-1 px-2 pt-2 pb-0.5 text-ui-sm font-semibold text-ui-muted-foreground";
const ROW = "flex w-full min-w-0 items-start gap-1.5 px-2 py-1 text-left hover:bg-ui-hover";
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
  | { kind: "removeFlow"; flow: FlowSummary }
  | { kind: "removeQuery"; query: FlowQuerySummary }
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
  const { list, failure } = useStore(hub.store);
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
    try {
      if (what.kind === "removeQuery") {
        await hub.client.call("flow.saveQuery", {
          ...hub.target,
          id: what.query.id,
          text: null,
          before: what.query.hash,
        });
      } else {
        // 지금 파일의 지문으로 지운다. 확인하는 사이 바뀌었으면 Host 가 지우지 않는다.
        const file = await hub.client.call("flow.get", { ...hub.target, id: what.flow.id });
        await hub.client.call("flow.save", {
          ...hub.target,
          id: what.flow.id,
          text: null,
          before: file.hash,
        });
      }
    } catch (e) {
      failed(F.list.remove)(e);
    }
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
      <ul>
        {flows.map((flow) => {
          const name = agentLine(flow.name ?? flow.id);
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
          return (
            <Line
              key={flow.id}
              icon={flow.problem ? <Warn /> : <Mark icon={Workflow} />}
              name={name}
              line={trusted ? line : ""}
              detail={flow.problem ?? undefined}
              warn={flow.problem !== null}
              disabled={!trusted}
              onOpen={() => open(flow.id, flow.name ?? flow.id)}
            >
              {!flow.problem && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={F.list.run(name)}
                  title={F.list.run(name)}
                  onClick={() => void run(flow)}
                >
                  <Play size={12} aria-hidden />
                </Button>
              )}
              <Remove name={name} onClick={() => setAsked({ kind: "removeFlow", flow })} />
            </Line>
          );
        })}
      </ul>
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
      <ul data-testid="saved-queries">
        {queries.map((q) => {
          const name = agentLine(q.query?.name ?? q.id);
          return (
            <Line
              key={q.id}
              icon={q.problem ? <Warn /> : <Mark icon={FileCode2} />}
              name={name}
              line={
                q.problem
                  ? F.list.queryUnreadable
                  : [q.query?.connection ?? "", ...(q.query?.params ?? []).map((p) => `:${p.name}`)]
                      .filter(Boolean)
                      .join(" · ")
              }
              detail={q.problem ?? undefined}
              warn={q.problem !== null}
              disabled={!trusted || !q.query}
              onOpen={() =>
                q.query &&
                void registry.run("db.console.openText", {
                  connectionId: q.query.connection,
                  title: q.query.name,
                  text: q.query.sql,
                })
              }
            >
              <Remove name={name} onClick={() => setAsked({ kind: "removeQuery", query: q })} />
            </Line>
          );
        })}
      </ul>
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
          onClose={() => setAsked(undefined)}
          onStarted={(started) => {
            setAsked(undefined);
            void hub.started(started);
            open(asked.id, asked.name);
          }}
        />
      )}
      {(asked?.kind === "removeFlow" || asked?.kind === "removeQuery") && (
        <ConfirmDialog
          danger
          testId="flow-remove"
          title={
            asked.kind === "removeFlow"
              ? F.list.removeTitle(agentLine(asked.flow.name ?? asked.flow.id), "flow")
              : F.list.removeTitle(agentLine(asked.query.query?.name ?? asked.query.id), "query")
          }
          description={asked.kind === "removeFlow" ? F.list.removeFlow : F.list.removeQuery}
          confirmLabel={F.list.remove}
          cancelLabel={F.cancel}
          onAnswer={(ok) => (ok ? void remove(asked) : setAsked(undefined))}
        />
      )}
    </div>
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

function Line({
  icon,
  name,
  line,
  detail,
  warn,
  disabled,
  onOpen,
  children,
}: {
  icon: ReactNode;
  name: string;
  line: string;
  /** Host 의 자세한 글. */
  detail: string | undefined;
  warn: boolean;
  disabled: boolean;
  onOpen(): void;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start pr-1">
      <button type="button" disabled={disabled} className={ROW} onClick={onOpen}>
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{name}</span>
          {line !== "" && (
            <span
              className={`block text-ui-sm break-keep ${warn ? "text-ui-warning" : "text-ui-muted-foreground"}`}
            >
              {line}
            </span>
          )}
          {detail !== undefined && (
            <span className="block text-ui-sm break-words text-ui-muted-foreground" lang="en">
              {agentLine(detail, 300)}
            </span>
          )}
        </span>
      </button>
      {!disabled && <span className="flex flex-none pt-0.5">{children}</span>}
    </li>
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
