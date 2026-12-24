// 브레이크포인트 편집 팝업(거터 우클릭)과 목록(⌘⇧F8 — `debug.viewBreakpoints`), 17-m6-plan M6-18 ①.
//
// - 편집: 그 줄의 켬 · 조건 · 로그 메시지 · hit count 와 지우기. 고친 것은 [닫기] · Enter 로 문서의 브레이크포인트에 넣는다(Esc · 바깥은
//   버림). 그 문서에 미저장이 없으면 곧바로 Host 에, 있으면 저장 때 간다(./breakpoints.ts).
// - 목록: 열린 문서의 것(지금 줄 — 미저장이면 「저장 전」)과 열지 않은 파일의 Host 목록. 줄을 누르면 그 자리로 가고, 지우기는 그
//   자리에서 지운다. 떠 있는 동안 창의 키맵은 쉰다(창 팝업 규칙).

import { Checkbox, CheckboxGroup, Field, TextInput } from "@develma/ui";
import type { Breakpoint } from "@pitwall/rpc-client";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { MONO_TEXT } from "../ui/inputs";
import type { Breakpoints } from "./breakpoints";
import { useDebugStrings } from "./strings";

export interface BreakpointUi {
  editing?: { path: string; line: number };
  listing: boolean;
}

/** 창의 팝업 상태(debug-feature.tsx 가 그린다). */
export const breakpointUi = createStore<BreakpointUi>(() => ({ listing: false }));

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** 편집 팝업. */
export function BreakpointEditor({
  breakpoints,
  path,
  line,
  onClose,
}: {
  breakpoints: Breakpoints;
  path: string;
  line: number;
  onClose(): void;
}) {
  const T = useDebugStrings().breakpoint;
  const now = breakpoints.lines(path).find((b) => b.line === line);
  const [enabled, setEnabled] = useState(now?.enabled ?? true);
  const [condition, setCondition] = useState(now?.condition ?? "");
  const [logMessage, setLogMessage] = useState(now?.logMessage ?? "");
  const [hitCondition, setHitCondition] = useState(now?.hitCondition ?? "");
  const apply = () => {
    breakpoints.edit(path, line, { enabled, condition, logMessage, hitCondition });
    onClose();
  };
  return (
    <Dialog
      size="sm"
      isDismissable
      testId="breakpoint-editor"
      // [닫기] 는 고친 것을 넣고 Esc 는 버린다. 오른쪽 위의 닫기 단추는 같은 이름으로 버리게 되어 두지 않는다.
      showCloseButton={false}
      title={T.title(fileName(path), line)}
      onClose={onClose}
      footer={
        <>
          <Button
            variant="danger"
            size="md"
            className="mr-auto"
            onClick={() => {
              breakpoints.remove(path, line);
              onClose();
            }}
          >
            {T.remove}
          </Button>
          <Button variant="primary" size="md" onClick={apply}>
            {T.done}
          </Button>
        </>
      }
    >
      <div
        className="flex flex-col gap-3"
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            apply();
          }
        }}
      >
        <Checkbox isSelected={enabled} onChange={setEnabled}>
          {T.enabled}
        </Checkbox>
        <Expression
          label={T.condition}
          name="condition"
          value={condition}
          onChange={setCondition}
          autoFocus
        />
        <Expression
          label={T.logMessage}
          name="logMessage"
          value={logMessage}
          onChange={setLogMessage}
        />
        <Expression
          label={T.hitCondition}
          name="hitCondition"
          value={hitCondition}
          onChange={setHitCondition}
        />
      </div>
    </Dialog>
  );
}

function Expression({
  label,
  name,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  name: string;
  value: string;
  onChange(value: string): void;
  autoFocus?: boolean;
}) {
  return (
    <Field label={label}>
      <TextInput
        size="sm"
        data-field={name}
        style={MONO_TEXT}
        value={value}
        autoFocus={autoFocus}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

/** 한 줄의 설명(거터 풍선 도움말 · 목록). */
export function describe(
  T: ReturnType<typeof useDebugStrings>["breakpoint"],
  bp: Breakpoint,
  unverified?: string,
): string {
  const parts: string[] = [];
  if (bp.condition) parts.push(T.describeCondition(bp.condition));
  if (bp.hitCondition) parts.push(T.describeHit(bp.hitCondition));
  if (bp.logMessage) parts.push(T.describeLog(bp.logMessage));
  if (parts.length === 0) parts.push(T.plain);
  if (bp.enabled === false) parts.push(T.disabled);
  if (bp.agent === true)
    parts.push(bp.condition || bp.hitCondition || bp.logMessage ? T.agentExpression : T.agent);
  if (unverified !== undefined) parts.push(T.unverified(unverified));
  return parts.join("\n");
}

interface Row {
  rel: string;
  /** 열린 문서면 그 절대 경로. */
  path?: string;
  bp: Breakpoint;
  unsaved: boolean;
}

/** 목록(⌘⇧F8). */
export function BreakpointList({
  breakpoints,
  dirty,
  onOpen,
  onClose,
}: {
  breakpoints: Breakpoints;
  dirty(path: string): boolean;
  onOpen(row: { rel: string; path?: string; line: number }): void;
  onClose(): void;
}) {
  const S = useDebugStrings();
  const state = useStore(breakpoints.store);
  const rows: Row[] = [];
  const openRels = new Set<string>();
  for (const [path, doc] of Object.entries(state.docs)) {
    openRels.add(doc.rel);
    for (const bp of breakpoints.lines(path))
      rows.push({ rel: doc.rel, path, bp, unsaved: dirty(path) });
  }
  for (const [rel, list] of Object.entries(state.saved))
    if (!openRels.has(rel)) for (const bp of list) rows.push({ rel, bp, unsaved: false });
  rows.sort((a, b) => a.rel.localeCompare(b.rel) || a.bp.line - b.bp.line);
  return (
    <Dialog size="xl" isDismissable testId="breakpoint-list" title={S.list.title} onClose={onClose}>
      <div className="relative flex flex-col gap-2 text-ui-sm">
        {state.problem && <p className="text-ui-danger">{S.list.problem(state.problem)}</p>}
        {rows.length === 0 ? (
          <p className="text-ui-muted-foreground">{S.list.empty}</p>
        ) : (
          <ul className="flex flex-col">
            {rows.map((row) => {
              const { path } = row;
              return (
                <li
                  key={`${row.rel}:${row.bp.line}`}
                  data-breakpoint-row={`${row.rel}:${row.bp.line}`}
                  className="flex items-center gap-2"
                >
                  <CheckboxGroup
                    aria-label={`${row.rel}:${row.bp.line}`}
                    value={row.bp.enabled === false ? [] : ["enabled"]}
                    isDisabled={path === undefined}
                    onChange={(on) =>
                      path !== undefined &&
                      breakpoints.edit(path, row.bp.line, { enabled: on.length > 0 })
                    }
                  >
                    <Checkbox value="enabled">
                      <span className="sr-only">{S.breakpoint.enabled}</span>
                    </Checkbox>
                  </CheckboxGroup>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-baseline gap-2 text-left hover:underline"
                    onClick={() => onOpen({ rel: row.rel, path, line: row.bp.line })}
                  >
                    <span className="flex-none font-mono">
                      {row.rel}:{row.bp.line}
                    </span>
                    <span className="truncate text-ui-muted-foreground">
                      {describe(S.breakpoint, row.bp).replace(/\n/g, " · ")}
                    </span>
                    {row.unsaved && (
                      <span className="flex-none text-ui-muted-foreground">{S.list.unsaved}</span>
                    )}
                  </button>
                  <Button
                    variant="ghost-danger"
                    size="icon"
                    aria-label={S.breakpoint.remove}
                    className="flex-none"
                    onClick={() =>
                      path !== undefined
                        ? breakpoints.remove(path, row.bp.line)
                        : void breakpoints.removeSaved(row.rel, row.bp.line)
                    }
                  >
                    <Trash2 size={13} aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
