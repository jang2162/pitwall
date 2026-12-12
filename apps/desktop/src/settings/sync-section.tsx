// 설정 > 동기화(D89, 19-v1-plan V1-30): 저장소 주소 · 켜기 · 지금 동기화 · 마지막 결과 · 끄기(저장소는 남긴다), 첫 동기화의 세 갈래,
// 충돌 고르기, 받을 때 검토 대기 목록.
//
// - 판정은 Host 가 한다(`crates/pw-sync`): 무엇을 싣는지 · 병합 · 충돌 · 검토 대기 · 비밀(동기화하지 않는 키는 병합에 들지 않아
//   충돌 · 검토 값에 나오지 않는다). 화면은 받은 것을 그대로 보이고 사람이 고른 것을 `sync.*` 로 넘긴다.
// - 값(충돌 · 검토 대기)과 git 의 원문(`error.message`)은 다른 기기 · 저장소가 적은 글이다 — 늘 글(text)로만 그린다. HTML 로
//   해석하지 않는다.
// - 충돌은 키마다 이 기기 · 다른 기기 · 마지막 동기화 때 값 가운데 하나를 고르고, 고른 값과 그때 본 세 값을 `sync.run` 의
//   `resolutions` 로 넘긴다 — Host 는 본 값이 그대로일 때만 고른 값을 쓴다.
// - 첫 켜기에서 이 기기와 저장소가 둘 다 설정을 담고 있으면 Host 가 `firstSyncChoice` 로 멈춘다 — 「이 기기 것으로 덮기 · 저장소
//   것 받기 · 합치기」 를 물어 `first` 로 다시 부른다.
// - 앱 시작 동기화가 도는 중이면(`sync.status` 의 `running`) 표시하고 끝날 때까지 상태를 다시 읽는다.

import type {
  SyncConflict,
  SyncFirstSync,
  SyncPick,
  SyncReport,
  SyncReviewItem,
  SyncReviewResult,
} from "@pitwall/rpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useI18n } from "../i18n/i18n-provider";
import { useHost, useRpcQuery } from "../rpc/host";
import { rpcQueryKey } from "../rpc/queries";
import { useSettingsStrings } from "./strings";

const BUTTON =
  "rounded-sm border border-ui-border bg-ui-panel px-2 py-0.5 hover:bg-ui-hover disabled:opacity-50";
const NOTE = "text-[12px] text-ui-muted-foreground";
const ALERT = "text-[12px] text-ui-accent";
const FIELD = "rounded-sm border border-ui-border bg-ui-background px-1.5 py-0.5";
const VALUE =
  "max-h-40 overflow-auto rounded-sm border border-ui-border p-1 font-mono text-[11px] whitespace-pre-wrap break-all";

type Y = ReturnType<typeof useSettingsStrings>["sync"];

const FIRST: readonly SyncFirstSync[] = ["overwriteRepository", "takeRepository", "merge"];
const PICKS: readonly SyncPick[] = ["local", "remote", "base"];

/** 충돌 하나의 자리(고르기 상태의 열쇠). */
export function conflictId(c: Pick<SyncConflict, "file" | "key">): string {
  return `${c.file}#${c.key}`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function SyncSection() {
  const Y = useSettingsStrings().sync;
  const locale = useI18n().locales[0];
  const { client, key } = useHost();
  const queryClient = useQueryClient();
  const status = useRpcQuery("sync.status", null, { retry: false });
  const review = useRpcQuery("sync.review.list", null, { retry: false });
  const [repo, setRepo] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** 이 창에서 방금 받은 결과(없으면 Host 가 기억한 마지막 결과). */
  const [report, setReport] = useState<SyncReport>();
  const [picks, setPicks] = useState<Record<string, SyncPick>>({});
  const [reviewFailed, setReviewFailed] = useState<string[]>([]);
  /** 방금 받기에서 빠진 이 기기 비밀의 수(값 · 이름은 오지 않는다). */
  const [reviewDropped, setReviewDropped] = useState(0);

  const view = status.data;
  const running = view?.running === true;
  const refetch = status.refetch;
  // 시작 동기화(또는 다른 창의 동기화)가 도는 동안 끝날 때까지 상태를 다시 읽는다.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refetch(), 500);
    return () => clearInterval(timer);
  }, [running, refetch]);

  const time = (at: number) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
      new Date(at),
    );

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "sync.status") });
    await queryClient.invalidateQueries({ queryKey: rpcQueryKey(key, "sync.review.list") });
  };

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(Y.actionFailed(message(e)));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const sync = (params: Parameters<typeof runParams>[0] = {}) =>
    act(async () => {
      if (!client) return;
      const result = await client.call("sync.run", runParams(params));
      // 이미 도는 동기화와 겹쳤으면(`busy`) 결과 대신 오류 줄로만 — 지금 보이는 충돌 · 첫 동기화 질문을 가리지 않는다.
      if (result.outcome === "failed" && result.error?.reason === "busy") {
        setError(Y.actionFailed(Y.reason.busy));
        return;
      }
      setReport(result);
      setPicks({});
      // 받기 뒤의 「비밀이 빠졌다」 알림은 다음 동기화 결과가 오면 지운다(델타 리뷰 R-d).
      setReviewDropped(0);
    });

  const configure = (enabled: boolean, address: string | null) =>
    act(async () => {
      if (!client) return;
      await client.call("sync.configure", { repo: address, enabled, includeProjects: null });
      if (!enabled) {
        setReport(undefined);
        return;
      }
      const result = await client.call("sync.run", runParams({}));
      setReport(result);
      setPicks({});
      // 받기 뒤의 「비밀이 빠졌다」 알림은 다음 동기화 결과가 오면 지운다(델타 리뷰 R-d).
      setReviewDropped(0);
    });

  const decide = (accept: boolean, ids: string[] | null) =>
    act(async () => {
      if (!client) return;
      const result: SyncReviewResult = await client.call(
        accept ? "sync.review.accept" : "sync.review.discard",
        { ids },
      );
      setReviewFailed(result.failed.map((f) => Y.review.itemFailed(f.id, f.message)));
      setReviewDropped(result.secretsDropped);
    });

  if (status.error) {
    return (
      <div data-setting="sync" className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">{Y.title}</h2>
        <span role="alert" className={ALERT}>
          {Y.failed(message(status.error))}
        </span>
      </div>
    );
  }
  if (!view) {
    return (
      <div data-setting="sync" className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">{Y.title}</h2>
        <span className={NOTE}>{Y.loading}</span>
      </div>
    );
  }

  const last = report ?? view.last ?? undefined;
  const address = repo ?? view.repo ?? "";
  const conflicts = last?.outcome === "conflicts" ? (last.conflicts ?? []) : [];
  const asksFirst = last?.outcome === "failed" && last.error?.reason === "firstSyncChoice";
  const items = review.data ?? [];
  const disabled = busy || running;
  return (
    <div data-setting="sync" className="flex flex-col gap-1">
      <h2 className="text-sm font-semibold">{Y.title}</h2>
      <span className={NOTE}>{Y.intro}</span>
      <span className={NOTE}>{Y.twoWays}</span>
      <span className={NOTE}>{Y.network}</span>
      <label className="flex items-center gap-2">
        <span>{Y.repo}</span>
        <input
          data-sync-repo=""
          className={`${FIELD} w-96`}
          value={address}
          disabled={view.enabled || disabled}
          spellCheck={false}
          onChange={(e) => setRepo(e.currentTarget.value)}
        />
      </label>
      <div className="flex items-center gap-2">
        {view.enabled ? (
          <>
            <button
              type="button"
              data-action="run"
              className={BUTTON}
              disabled={disabled}
              onClick={() => void sync()}
            >
              {Y.run}
            </button>
            <button
              type="button"
              data-action="disable"
              className={BUTTON}
              disabled={disabled}
              onClick={() => void configure(false, view.repo)}
            >
              {Y.disable}
            </button>
          </>
        ) : (
          <button
            type="button"
            data-action="enable"
            className={BUTTON}
            disabled={disabled || address.trim() === ""}
            onClick={() => void configure(true, address.trim())}
          >
            {Y.enable}
          </button>
        )}
        {running && (
          <span data-sync-running="" role="status" className={NOTE}>
            {Y.running}
          </span>
        )}
      </div>
      {!view.enabled && view.repo && <span className={NOTE}>{Y.off}</span>}
      {view.device && <span className={NOTE}>{Y.device(view.device)}</span>}
      {error && (
        <span role="alert" className={ALERT}>
          {error}
        </span>
      )}
      <LastResult last={last} time={time} Y={Y} />
      {asksFirst && (
        <div data-sync-first="" className="mt-2 flex flex-col gap-1">
          <span className="font-semibold">{Y.first.title}</span>
          <span className={NOTE}>{Y.first.intro}</span>
          {FIRST.map((first) => (
            <div key={first} className="flex items-center gap-2">
              <button
                type="button"
                data-action={first}
                className={BUTTON}
                disabled={disabled}
                onClick={() => void sync({ first })}
              >
                {Y.first[first]}
              </button>
              <span className={NOTE}>{Y.first[`${first}Note`]}</span>
            </div>
          ))}
        </div>
      )}
      {conflicts.length > 0 && (
        <Conflicts
          conflicts={conflicts}
          picks={picks}
          disabled={disabled}
          onPick={(id, pick) => setPicks((now) => ({ ...now, [id]: pick }))}
          onApply={() => void sync({ conflicts, picks })}
          Y={Y}
        />
      )}
      <Review
        items={items}
        off={!view.enabled}
        failed={reviewFailed}
        dropped={reviewDropped}
        disabled={disabled}
        time={time}
        onDecide={(accept, ids) => void decide(accept, ids)}
        Y={Y}
      />
    </div>
  );
}

/** `sync.run` 의 입력: 첫 동기화 갈래, 또는 충돌마다 고른 쪽과 그때 본 세 값. */
function runParams({
  first,
  conflicts,
  picks,
}: {
  first?: SyncFirstSync;
  conflicts?: readonly SyncConflict[];
  picks?: Record<string, SyncPick>;
}) {
  const resolutions = (conflicts ?? []).flatMap((c) => {
    const pick = picks?.[conflictId(c)];
    return pick
      ? [{ file: c.file, key: c.key, pick, local: c.local, remote: c.remote, base: c.base }]
      : [];
  });
  return { resolutions, first: first ?? null };
}

function LastResult({
  last,
  time,
  Y,
}: {
  last: SyncReport | undefined;
  time(at: number): string;
  Y: Y;
}) {
  if (!last) return <span className={NOTE}>{Y.lastNone}</span>;
  const at = last.at ?? 0;
  const written = last.written ?? [];
  const ignored = last.ignored ?? [];
  return (
    <div data-sync-last={last.outcome} className="flex flex-col gap-0.5">
      {last.outcome === "synced" && (
        <span>
          {Y.lastSynced(time(at), written.length)}
          {last.pushed && ` · ${Y.lastPushed}`}
        </span>
      )}
      {last.outcome === "conflicts" && <span className={ALERT}>{Y.lastConflicts(time(at))}</span>}
      {last.outcome === "failed" && last.error && (
        <>
          <span role="alert" className={ALERT}>
            {Y.lastFailed(time(at), Y.reason[last.error.reason])}
          </span>
          {written.length > 0 && <span className={NOTE}>{Y.lastWritten(written.join(", "))}</span>}
          <span className={NOTE}>
            {Y.message} <span data-sync-message="">{last.error.message}</span>
          </span>
        </>
      )}
      {(last.secretsDropped ?? 0) > 0 && (
        <span data-sync-secrets-dropped="" role="alert" className={ALERT}>
          {Y.secretsDropped(last.secretsDropped ?? 0)}
        </span>
      )}
      {ignored.length > 0 && (
        <span className={NOTE}>
          {Y.ignored(ignored.map((k) => `${k.file}: ${k.key}`).join(", "))}
        </span>
      )}
    </div>
  );
}

/** 값 하나 — 늘 글로. 없으면 「(없음)」. */
function Value({ text, Y, kind }: { text: string | null; Y: Y; kind: string }) {
  return (
    <pre data-value={kind} className={VALUE}>
      {text ?? Y.none}
    </pre>
  );
}

function Conflicts({
  conflicts,
  picks,
  disabled,
  onPick,
  onApply,
  Y,
}: {
  conflicts: readonly SyncConflict[];
  picks: Record<string, SyncPick>;
  disabled: boolean;
  onPick(id: string, pick: SyncPick): void;
  onApply(): void;
  Y: Y;
}) {
  const all = conflicts.every((c) => picks[conflictId(c)] !== undefined);
  return (
    <div data-sync-conflicts="" className="mt-2 flex flex-col gap-1">
      <span className="font-semibold">{Y.conflicts.title}</span>
      <span className={NOTE}>{Y.conflicts.intro}</span>
      {conflicts.map((c) => {
        const id = conflictId(c);
        return (
          <fieldset key={id} data-conflict={id} className="flex flex-col gap-0.5">
            <legend className="font-mono text-[12px]">
              {c.file}: {c.key}
            </legend>
            {PICKS.map((pick) => (
              <label key={pick} className="flex items-start gap-2">
                <input
                  type="radio"
                  name={id}
                  data-pick={pick}
                  checked={picks[id] === pick}
                  disabled={disabled}
                  onChange={() => onPick(id, pick)}
                />
                <span className="w-32 shrink-0">{Y.conflicts[pick]}</span>
                <Value text={c[pick]} Y={Y} kind={pick} />
              </label>
            ))}
          </fieldset>
        );
      })}
      <div>
        <button
          type="button"
          data-action="resolve"
          className={BUTTON}
          disabled={disabled || !all}
          onClick={onApply}
        >
          {Y.conflicts.apply}
        </button>
      </div>
    </div>
  );
}

function Review({
  items,
  off,
  failed,
  dropped,
  disabled,
  time,
  onDecide,
  Y,
}: {
  items: readonly SyncReviewItem[];
  /** 동기화가 꺼져 있다 — 목록 · 단추를 숨기고 남아 있는 수만 알린다(아래). */
  off: boolean;
  failed: readonly string[];
  dropped: number;
  disabled: boolean;
  time(at: number): string;
  onDecide(accept: boolean, ids: string[] | null): void;
  Y: Y;
}) {
  // 끈 동안에는 받기 · 버리기를 보이지 않는다 — 대기 자료(`pending.json`)는 지우지 않고, 다시 켜면 그대로 보인다. 설계는 끈 뒤의
  // 검토 대기를 정하지 않았다(V1 실기 3회차 O-20 — 브리프의 기본값). 말없이 사라져 잃은 것으로 읽히지 않게 수만 한 줄로 둔다.
  if (off) {
    return (
      <div data-sync-review="" data-off="" className="mt-2 flex flex-col gap-1">
        {items.length > 0 && (
          <span data-sync-review-kept="" className={NOTE}>
            {Y.review.kept(items.length)}
          </span>
        )}
      </div>
    );
  }
  return (
    <div data-sync-review="" className="mt-2 flex flex-col gap-1">
      <span className="font-semibold">{Y.review.title(items.length)}</span>
      <span className={NOTE}>{Y.review.intro}</span>
      {items.length === 0 && <span className={NOTE}>{Y.review.none}</span>}
      {items.length > 1 && (
        <div className="flex gap-2">
          <button
            type="button"
            data-action="accept-all"
            className={BUTTON}
            disabled={disabled}
            onClick={() => onDecide(true, null)}
          >
            {Y.review.acceptAll}
          </button>
          <button
            type="button"
            data-action="discard-all"
            className={BUTTON}
            disabled={disabled}
            onClick={() => onDecide(false, null)}
          >
            {Y.review.discardAll}
          </button>
        </div>
      )}
      {items.map((item) => (
        <div key={item.id} data-review={item.id} className="flex flex-col gap-0.5">
          <span className="font-mono text-[12px]">
            {item.file}: {item.key ?? Y.review.wholeFile}
          </span>
          <span className={NOTE}>
            {item.from
              ? Y.review.from(item.from, time(item.at))
              : Y.review.fromUnknown(time(item.at))}
          </span>
          {item.changed && (
            <span data-changed="" className={ALERT}>
              {Y.review.changed}
            </span>
          )}
          {item.reasked && (
            <span data-reasked="" className={ALERT}>
              {Y.review.reasked}
            </span>
          )}
          {(item.secretsDropped ?? 0) > 0 && (
            <span data-secrets-dropped="" className={ALERT}>
              {Y.review.secretsDropped(item.secretsDropped ?? 0)}
            </span>
          )}
          <span className={NOTE}>{Y.review.local}</span>
          <Value text={item.local} Y={Y} kind="local" />
          <span className={NOTE}>{Y.review.remote}</span>
          <Value text={item.remote} Y={Y} kind="remote" />
          <div className="flex gap-2">
            <button
              type="button"
              data-action="accept"
              className={BUTTON}
              disabled={disabled}
              onClick={() => onDecide(true, [item.id])}
            >
              {Y.review.accept}
            </button>
            <button
              type="button"
              data-action="discard"
              className={BUTTON}
              disabled={disabled}
              onClick={() => onDecide(false, [item.id])}
            >
              {Y.review.discard}
            </button>
          </div>
        </div>
      ))}
      {dropped > 0 && (
        <span data-sync-secrets-dropped="" role="alert" className={ALERT}>
          {Y.secretsDropped(dropped)}
        </span>
      )}
      {failed.map((f) => (
        <span key={f} role="alert" className={ALERT}>
          {f}
        </span>
      ))}
    </div>
  );
}
