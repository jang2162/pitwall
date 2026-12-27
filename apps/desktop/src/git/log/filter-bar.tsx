// Git 로그의 필터 바(F5-2, docs/design/10-ui.md 「주요 툴 윈도우 상세」 의 Git 로그 그림 `⌕ 텍스트/해시 브랜치▾ 작성자▾ 날짜▾ 경로▾`).
// 값은 `LogQuery` 이고 RPC 로 옮기는 것은 log-model.ts 의 `logParams` 다. 글자를 치는 칸은 멈춘 뒤(`DEBOUNCE_MS`) 한 번만 다시
// 부른다. ▾ 는 그 칸 하나를 담은 작은 창이고 바깥을 누르거나 Esc 면 닫힌다. 브랜치 ▾ 는 브랜치 패널과 같은 값(고른 브랜치)을
// 보이고 고친다.

import { Checkbox, Popover, PopoverContent, PopoverTrigger, TextInput } from "@develma/ui";
import type { GitRefs } from "@pitwall/rpc-client";
import { ChevronDown, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { rovingToolbarRef } from "../../ui/toolbar-keys";
import { EMPTY_QUERY, type LogQuery } from "./log-model";
import type { GitLogStrings } from "./strings";
import { Button } from "../../ui/button";

export const DEBOUNCE_MS = 250;

function Dropdown({
  label,
  active,
  children,
}: {
  label: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger>
        <Button variant="ghost">
          <span className={active ? "text-ui-accent-text" : ""}>{label}</span>
          <ChevronDown size={12} aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={label} placement="bottom start">
        <div className="flex max-h-[320px] min-w-[220px] flex-col gap-1.5 overflow-auto">
          {children}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 글자 칸: 치는 동안은 제 값을 들고, 멈추면 `onCommit`. 바깥 값이 바뀌면(지우기) 따라간다. */
function useDebounced(value: string, onCommit: (v: string) => void): [string, (v: string) => void] {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    draft,
    (v) => {
      setDraft(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => commit.current(v), DEBOUNCE_MS);
    },
  ];
}

export interface FilterBarProps {
  query: LogQuery;
  onChange(query: LogQuery): void;
  refs: GitRefs | undefined;
  strings: GitLogStrings["filter"];
  /** 내 메일. 정하지 않았으면 `null`, 아직 모르면 없다. */
  me?: string | null | undefined;
}

/** 고른 브랜치에 `name` 을 넣거나 뺀다. `toggle` 이 아니면 그것 하나만(이미 그것 하나면 풀기). */
export function pickRef(chosen: readonly string[], name: string, toggle: boolean): string[] {
  if (toggle) return chosen.includes(name) ? chosen.filter((n) => n !== name) : [...chosen, name];
  return chosen.length === 1 && chosen[0] === name ? [] : [name];
}

export function FilterBar({ query, onChange, refs, strings, me }: FilterBarProps) {
  const latest = useRef(query);
  latest.current = query;
  const set = (patch: Partial<LogQuery>) => onChange({ ...latest.current, ...patch });
  const [text, setText] = useDebounced(query.text, (v) => set({ text: v }));
  const [author, setAuthor] = useDebounced(query.author, (v) => set({ author: v }));
  const [paths, setPaths] = useDebounced(query.paths, (v) => set({ paths: v }));
  // 값은 ref 전체 이름(브랜치 패널과 같다), 보이는 것은 짧은 이름.
  const names = [...(refs?.branches ?? []), ...(refs?.remoteBranches ?? [])];
  const dirty =
    JSON.stringify({ ...query, refs: [...query.refs] }) !==
    JSON.stringify({ ...EMPTY_QUERY, refs: [] });
  return (
    <div
      // ← / → 로 항목 사이를 옮긴다 — 글 칸에서는 커서가 끝에 닿았을 때만(ui/toolbar-keys.ts).
      ref={rovingToolbarRef}
      role="toolbar"
      aria-label={strings.text}
      className="flex flex-wrap items-center gap-1 border-b border-ui-border px-2 py-1"
    >
      {/* `SearchInput` 은 Esc 로 친 글을 지운다. 지우면 로그를 다시 읽으므로 쓰지 않는다 — 비우는 것은 [지우기] 다. */}
      <TextInput
        size="sm"
        prefix={<Search size={12} aria-hidden />}
        aria-label={strings.text}
        placeholder={strings.text}
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        className="min-w-[160px] flex-1"
      />
      <Button
        variant="ghost"
        size="icon"
        aria-pressed={query.regex}
        aria-label={strings.regex}
        onClick={() => set({ regex: !query.regex })}
      >
        .*
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-pressed={!query.ignoreCase}
        aria-label={strings.matchCase}
        onClick={() => set({ ignoreCase: !query.ignoreCase })}
      >
        Aa
      </Button>
      <Dropdown
        label={query.refs.length > 0 ? strings.branchCount(query.refs.length) : strings.branch}
        active={query.refs.length > 0}
      >
        {names.map(({ name, refName }) => (
          <Checkbox
            key={refName}
            isSelected={query.refs.includes(refName)}
            onChange={() => set({ refs: pickRef(latest.current.refs, refName, true) })}
          >
            {name}
          </Checkbox>
        ))}
      </Dropdown>
      <Dropdown
        label={query.mine ? strings.mineActive : strings.author}
        active={query.mine !== "" || query.author.trim() !== ""}
      >
        <Checkbox
          isSelected={query.mine !== ""}
          isDisabled={!me && query.mine === ""}
          onChange={(on) => set({ mine: on ? (me ?? "") : "" })}
        >
          {strings.mine}
        </Checkbox>
        {me === null && (
          <p className="text-ui-sm text-ui-muted-foreground">{strings.mineUnknown}</p>
        )}
        <TextInput
          size="sm"
          aria-label={strings.author}
          autoFocus
          disabled={query.mine !== ""}
          value={author}
          spellCheck={false}
          onChange={(e) => setAuthor(e.target.value)}
        />
      </Dropdown>
      <Dropdown label={strings.date} active={query.since !== "" || query.until !== ""}>
        <label className="flex items-center justify-between gap-2 text-ui-sm">
          {strings.since}
          <TextInput
            size="sm"
            type="date"
            aria-label={strings.since}
            value={query.since}
            onChange={(e) => set({ since: e.target.value })}
          />
        </label>
        <label className="flex items-center justify-between gap-2 text-ui-sm">
          {strings.until}
          <TextInput
            size="sm"
            type="date"
            aria-label={strings.until}
            value={query.until}
            onChange={(e) => set({ until: e.target.value })}
          />
        </label>
      </Dropdown>
      <Dropdown label={strings.path} active={query.paths.trim() !== ""}>
        <TextInput
          size="sm"
          aria-label={strings.path}
          autoFocus
          value={paths}
          spellCheck={false}
          placeholder={strings.pathHint}
          onChange={(e) => setPaths(e.target.value)}
          className="w-[260px]"
        />
      </Dropdown>
      {dirty && (
        <Button
          variant="ghost"
          size="icon"
          muted
          aria-label={strings.clear}
          onClick={() => onChange(EMPTY_QUERY)}
        >
          <X size={12} aria-hidden />
        </Button>
      )}
    </div>
  );
}
