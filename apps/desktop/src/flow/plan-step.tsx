// 흐름을 돌리기 전에 보일 단계 하나(docs/design/25-flow-plan.md 「허락」). 에이전트의 승인 창과 사람의 실행 확인 창이 같은 것을 쓴다.
//
// 쿼리 단계의 SQL 은 바로 뒤의 `sql` 변경이 보인다. 그 글만으로는 몇 번 도는지 알 수 없으므로 여기서 말한다: 무엇의 항목마다 도는지,
// `:이름` 에 무엇이 들어가는지, 몇 행이 바뀌어야 하는지. 흐름은 에이전트가 썼을 수 있어 모든 글을 드러내는 칸에 그리고 줄이지 않는다.

import type {
  FlowCommandChange,
  FlowKnownValue,
  FlowSshChange,
  FlowStepChange,
  FlowValue,
  PlanChange,
} from "@pitwall/rpc-client";
import { type ReactNode, useMemo, useState } from "react";

import { AgentBlock, AgentLine } from "../mcp/agent-view";
import { useMcpStrings } from "../mcp/strings";
import { Button } from "../ui/button";
import type { StepKind } from "./flow-model";
import { type FlowStrings, useFlowStrings } from "./strings";

const WHOLE = Number.POSITIVE_INFINITY;

/** 안쪽 흐름의 단계는 `바깥/안` 이다. */
const placeOf = (c: FlowStepChange) => [...(c.inside ?? []), c.id].join("/");

/** 단계마다 `2.1` 처럼 부르는 단계의 번호 아래의 번호. 자리는 도는 차례로 온다. */
export function stepNumbers(places: Iterable<string>): Map<string, string> {
  const numbers = new Map<string, string>();
  const count = new Map<string, number>();
  for (const place of places) {
    const cut = place.lastIndexOf("/");
    const outer = cut < 0 ? "" : place.slice(0, cut);
    const n = (count.get(outer) ?? 0) + 1;
    count.set(outer, n);
    const before = numbers.get(outer);
    numbers.set(place, before === undefined ? String(n) : `${before}.${n}`);
  }
  return numbers;
}

/** 이어서 하는 실행의 확인에만 있는 것. */
export interface ResumeView {
  /** 앞 실행 뒤에 바뀌었거나 새로 생긴 단계. */
  changed: ReadonlySet<string>;
  /** 단계마다, 앞 결과로 실제로 들어갈 값. */
  values: ReadonlyMap<string, readonly FlowKnownValue[]>;
  /** 다시 돌지 않는 단계의 이름. */
  earlier: ReadonlyMap<string, string>;
}

/** 접었을 때 보이는 글자 수. */
const SHORT_VALUE = 160;

/** 값 하나. 길면 앞부분과 길이를 보이고 펼친다. */
function KnownValue({ value: v }: { value: FlowKnownValue }) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  const [open, setOpen] = useState(false);
  const chars = useMemo(() => [...v.text], [v.text]);
  const long = chars.length > SHORT_VALUE;
  return (
    <li data-testid="flow-known" className="flex flex-col gap-1">
      <AgentLine text={v.written} max={WHOLE} T={T} testId="flow-known-written" />
      {v.hidden ? (
        <p className="text-ui-sm text-ui-muted-foreground">{F.resume.hidden(v.length)}</p>
      ) : (
        <AgentBlock
          text={open ? v.text : chars.slice(0, SHORT_VALUE).join("")}
          max={WHOLE}
          T={T}
          testId="flow-known-text"
          height="max-h-56"
        />
      )}
      {!v.hidden && (long || v.length > chars.length) && (
        <span className="flex items-center gap-2 text-ui-sm text-ui-muted-foreground">
          {open && v.length > chars.length
            ? F.resume.cut(chars.length, v.length)
            : F.resume.length(v.length)}
          {long && (
            <Button aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? F.resume.less : F.resume.more}
            </Button>
          )}
        </span>
      )}
    </li>
  );
}

/** 계획에 든 단계의 id 와 사람이 볼 이름. 이름이 겹치면 id 를 붙여 가린다. */
export function stepNames(changes: readonly PlanChange[]): Map<string, string> {
  const steps = changes
    .filter((c) => c.kind === "flowStep")
    .map((s) => ({ name: s.name, id: placeOf(s) }));
  const count = new Map<string, number>();
  for (const s of steps) count.set(s.name, (count.get(s.name) ?? 0) + 1);
  return new Map(
    steps.map((s) => [
      s.id,
      count.get(s.name)! > 1 && s.name !== s.id ? `${s.name} (${s.id})` : s.name,
    ]),
  );
}

/** 값의 자리(`${steps.render.json.files}`)를 말로. 자리 하나로만 된 글이 아니거나 모르는 꼴이면 적힌 그대로. */
export function sayValue(
  text: string,
  steps: ReadonlyMap<string, string>,
  value: FlowStrings["value"],
): string {
  const path = /^\$\{([^{}]+)\}$/.exec(text)?.[1]?.split(".");
  if (!path) return text;
  const [root, id = "", field, ...rest] = path;
  if (root === "item")
    return path.length === 1
      ? value({ kind: "item" })
      : value({ kind: "itemField", field: path.slice(1).join(".") });
  if (root === "inputs" && path.length === 2) return value({ kind: "input", name: id });
  if (root !== "steps" || field === undefined) return text;
  const step = steps.get(id) ?? id;
  if (field === "json" && rest.length > 0)
    return value({ kind: "field", step, field: rest.join(".") });
  if (field === "outputs" && rest.length > 0)
    return value({ kind: "output", step, field: rest.join(".") });
  if (rest.length > 0) return text;
  switch (field) {
    case "rows":
    case "text":
    case "json":
      return value({ kind: field, step });
    case "row_count":
      return value({ kind: "count", step });
    case "affected_rows":
      return value({ kind: "changed", step });
    case "exit_code":
      return value({ kind: "exit", step });
    default:
      return text;
  }
}

/** 조건(`${…} > 0`)의 앞쪽 자리만 말로 바꾼다. */
function sayCondition(
  when: string,
  steps: ReadonlyMap<string, string>,
  value: FlowStrings["value"],
): string {
  const parts = /^(\$\{[^{}]+\})( (?:==|!=|>=|<=|>|<) [\s\S]*)$/.exec(when);
  return parts ? sayValue(parts[1]!, steps, value) + parts[2]! : when;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ui-sm text-ui-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

const ROWS = "grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5";

function Values({ values, testId }: { values: readonly FlowValue[]; testId: string }) {
  const T = useMcpStrings().approval;
  return (
    <ul className="flex flex-col gap-1">
      {values.map((v) => (
        <li key={v.name} className="flex items-baseline gap-2">
          <AgentLine text={v.name} max={WHOLE} T={T} testId={`${testId}-name`} />
          <AgentLine text={v.value} max={WHOLE} T={T} testId={testId} />
        </li>
      ))}
    </ul>
  );
}

/** 명령 하나. 확인 단계의 「명령에 넘길 값」 도 이것으로 보인다. */
export function CommandView({ command: c }: { command: FlowCommandChange }) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  return (
    <div data-testid="flow-plan-command" className="flex flex-col gap-1.5">
      {c.secretLooking && (
        <p role="alert" className="text-ui-warning">
          {F.plan.secret}
        </p>
      )}
      {c.mayDownload && <p className="text-ui-sm">{F.plan.download}</p>}
      <dl className={ROWS}>
        <Row label={F.form.program}>
          <AgentLine text={c.program} max={WHOLE} T={T} testId="flow-plan-program" />
        </Row>
        {c.args.length > 0 && (
          <Row label={F.form.args}>
            {/* 한 칸이 인수 하나다. 이어 붙여 보이면 공백이 든 인수가 둘로 읽힌다. */}
            <ol className="flex flex-col gap-1">
              {c.args.map((arg, i) => (
                <li key={i} className="flex items-baseline gap-2">
                  <span className="flex-none font-mono text-ui-sm text-ui-muted-foreground">
                    {i + 1}
                  </span>
                  <AgentLine text={arg} max={WHOLE} T={T} testId="flow-plan-arg" />
                </li>
              ))}
            </ol>
          </Row>
        )}
        {c.runs !== null && (
          <Row label={F.plan.runs}>
            <AgentBlock text={c.runs} max={WHOLE} T={T} testId="flow-plan-runs" />
          </Row>
        )}
        {c.stdin !== null && (
          <Row label={F.plan.stdin}>
            <AgentBlock text={c.stdin} max={WHOLE} T={T} testId="flow-plan-stdin" />
          </Row>
        )}
        <Row label={F.plan.folder}>
          <AgentLine text={c.folder} max={WHOLE} T={T} testId="flow-plan-folder" />
        </Row>
        {c.profile !== null && (
          <Row label={F.plan.profile}>
            <AgentLine text={c.profile} max={WHOLE} T={T} testId="flow-plan-profile" />
          </Row>
        )}
        {c.env.length > 0 && (
          <Row label={F.plan.env}>
            <Values values={c.env} testId="flow-plan-env" />
          </Row>
        )}
        {c.envFiles.length > 0 && (
          <Row label={F.plan.envFiles}>
            <Values values={c.envFiles} testId="flow-plan-env-file" />
          </Row>
        )}
      </dl>
    </div>
  );
}

/** 원격 호스트에 보내는 명령 하나. `ssh_run` 의 승인 창과 같은 차례와 말이다. */
export function SshView({ ssh: c }: { ssh: FlowSshChange }) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  return (
    <div data-testid="flow-plan-ssh" className="flex flex-col gap-1.5">
      {c.secretLooking && (
        <p role="alert" className="text-ui-warning">
          {F.plan.secret}
        </p>
      )}
      <dl className={ROWS}>
        <Row label={T.ssh.host}>
          <AgentLine text={c.host} T={T} testId="flow-plan-host" />
        </Row>
        <Row label={T.ssh.address}>
          <AgentLine text={c.address} max={WHOLE} T={T} testId="flow-plan-address" />
        </Row>
        <Row label={T.ssh.timeout}>{T.ssh.seconds(c.timeoutSecs)}</Row>
        <Row label={T.ssh.script}>
          <AgentBlock text={c.script} max={WHOLE} T={T} testId="flow-plan-script" />
        </Row>
        {c.args.length > 0 && (
          <Row label={T.ssh.args}>
            <ol className="flex flex-col gap-1">
              {c.args.map((arg, i) => (
                <li key={i} className="flex items-baseline gap-2">
                  <span className="flex-none font-mono text-ui-sm text-ui-muted-foreground">
                    ${i + 1}
                  </span>
                  <AgentLine text={arg} max={WHOLE} T={T} testId="flow-plan-arg" />
                </li>
              ))}
            </ol>
          </Row>
        )}
        {c.env.length > 0 && (
          <Row label={T.ssh.env}>
            <Values values={c.env} testId="flow-plan-env" />
          </Row>
        )}
      </dl>
    </div>
  );
}

export function FlowStepView({
  change: c,
  steps,
  resume,
}: {
  resume?: ResumeView;
  change: FlowStepChange;
  steps: ReadonlyMap<string, string>;
}) {
  const F = useFlowStrings();
  const T = useMcpStrings().approval;
  const place = placeOf(c);
  const at = useMemo(() => stepNumbers(steps.keys()).get(place), [steps, place]);
  const depth = c.inside?.length ?? 0;
  const prefix = depth > 0 ? `${c.inside!.join("/")}/` : "";
  const near = new Map(
    [...(resume?.earlier ?? []), ...steps]
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, v]) => [k.slice(prefix.length), v]),
  );
  const say = (text: string) => sayValue(text, near, F.value);
  const known = resume?.values.get(place) ?? [];
  const { expectRows } = c;
  return (
    <div
      data-testid="flow-plan-step"
      data-step={c.id}
      className={`flex flex-col gap-1.5 ${depth > 0 ? "border-l-2 border-ui-border pl-3" : ""}`}
      style={depth > 1 ? { marginLeft: (depth - 1) * 14 } : undefined}
    >
      <h4 className="flex flex-wrap items-baseline gap-2 font-semibold">
        <span className="flex-none">{at}.</span>
        <AgentLine text={steps.get(place) ?? c.name} T={T} testId="flow-plan-step-name" />
        <span className="flex-none text-ui-sm text-ui-muted-foreground">
          {F.kind(c.stepKind as StepKind)}
        </span>
        {c.writes && <span className="flex-none text-ui-sm text-ui-warning">{F.writes}</span>}
        {c.ssh?.production && (
          <span className="flex-none text-ui-sm text-ui-warning">{F.plan.production}</span>
        )}
        {resume?.changed.has(place) && (
          <span className="flex-none text-ui-sm font-semibold text-ui-warning">
            {F.resume.changedMark}
          </span>
        )}
      </h4>
      {c.flow != null && <p className="text-ui-sm">{F.plan.calls}</p>}
      {c.when !== null && (
        <p className="text-ui-sm" data-testid="flow-plan-when">
          <AgentLine
            text={F.plan.when(sayCondition(c.when, near, F.value))}
            max={WHOLE}
            T={T}
            testId="flow-plan-condition"
          />
        </p>
      )}
      {c.batch !== null && (
        <div data-testid="flow-plan-batch" className={c.writes ? "font-semibold" : ""}>
          <AgentLine
            text={F.plan.batch(say(c.batch))}
            max={WHOLE}
            T={T}
            testId="flow-plan-batch-text"
          />
        </div>
      )}
      {c.writes && (
        <p
          data-testid="flow-plan-expect"
          className={expectRows === null ? "text-ui-warning" : "text-ui-sm"}
        >
          {expectRows === null
            ? F.plan.expectNone
            : c.batch === null
              ? F.plan.expect(expectRows)
              : F.plan.expectEach(expectRows)}
        </p>
      )}
      {c.retry > 0 && <p className="text-ui-sm">{F.plan.retry(c.retry)}</p>}
      {c.params.length > 0 && (
        <dl className={ROWS}>
          <Row label={c.flow != null ? F.plan.values : F.plan.params}>
            <Values
              values={c.params.map((p) => ({
                name: c.flow != null ? p.name : `:${p.name}`,
                value: say(p.value),
              }))}
              testId="flow-plan-param"
            />
          </Row>
        </dl>
      )}
      {c.command && <CommandView command={c.command} />}
      {c.ssh && <SshView ssh={c.ssh} />}
      {known.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h5 className="text-ui-sm font-semibold">{F.resume.values}</h5>
          <ul className="flex flex-col gap-2">
            {known.map((v) => (
              <KnownValue key={v.written} value={v} />
            ))}
          </ul>
        </section>
      )}
      {c.message !== null && (
        <AgentBlock text={c.message} max={WHOLE} T={T} testId="flow-plan-message" />
      )}
      {c.show.length > 0 && (
        <dl className={ROWS}>
          <Row label={F.plan.show}>
            <ul className="flex flex-col gap-1">
              {c.show.map((text, i) => (
                <li key={i}>
                  <AgentLine text={say(text)} max={WHOLE} T={T} testId="flow-plan-show" />
                </li>
              ))}
            </ul>
          </Row>
        </dl>
      )}
    </div>
  );
}

export function FlowInputsView({ values }: { values: readonly FlowValue[] }) {
  const F = useFlowStrings();
  if (values.length === 0) return null;
  return (
    <dl className={ROWS} data-testid="flow-plan-inputs">
      <Row label={F.plan.values}>
        <Values values={values} testId="flow-plan-input" />
      </Row>
    </dl>
  );
}
