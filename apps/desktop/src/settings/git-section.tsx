// 설정 창 「Git」(10-ui.md S7, 13-m2-plan.md M2-20): git 실행 파일의 경로 · 찾은 버전 · 쓰기를 끈 이유(`git.executable`,
// crates/pw-git/src/executable.rs). 설정 창은 Host 연결이고 읽기만 한다 — 경로를 바꾸는 칸은 없다(`[git] path` 는 settings.toml).
// 버전은 쓰기가 쓰는 판정 그대로다(같은 캐시). 찾는 PATH 는 로그인 셸의 것이라 그렇게 적는다.

import { DescriptionItem, DescriptionList } from "@develma/ui";
import type { GitExecutable } from "@pitwall/rpc-client";
import type { ReactNode } from "react";

import { type GitDialogStrings, useGitDialogStrings } from "../git/dialogs/strings";
import { useRpcQuery } from "../rpc/host";
import { Button } from "../ui/button";
import { ALERT, Block, NOTE, Section } from "./parts";

function errorText(e: unknown): string {
  if (typeof e === "object" && e !== null && "message" in e) return String(e.message);
  return String(e);
}

/** 쓰기 줄의 글. */
export function writesText(info: GitExecutable, T: GitDialogStrings["settings"]): string {
  const off = info.writesOff;
  if (!off) return T.writesOn;
  switch (off.kind) {
    case "notFound":
      return T.notFound(off.program);
    case "tooOld":
      return T.tooOld(off.version, info.minimum);
    case "unreadable":
      return T.unreadable(off.reason);
  }
}

/** `children` 은 상자의 끝에 잇는 설정 키의 줄이다. */
export function GitSection({ children }: { children?: ReactNode }) {
  const T = useGitDialogStrings().settings;
  const query = useRpcQuery("git.executable", null, { retry: false });
  const info = query.data;
  return (
    <Section
      id="settings-git"
      title={T.title}
      intro={info && (info.shellFailure !== null ? T.processPath(info.shellFailure) : T.shellPath)}
    >
      <Block>
        <div role="status" aria-live="polite">
          {query.isPending && <span className={NOTE}>{T.checking}</span>}
          {query.isError && (
            <span role="alert" className={ALERT}>
              {T.failed(errorText(query.error))}
            </span>
          )}
          {info && (
            <DescriptionList size="sm">
              <DescriptionItem term={T.path}>
                <code data-testid="settings-git-program" className="font-mono select-all">
                  {info.program ?? "-"}
                </code>
                <div className={NOTE}>
                  {info.configured !== null ? T.configured(info.configured) : T.notConfigured}
                </div>
              </DescriptionItem>
              <DescriptionItem term={T.version}>
                <span data-testid="settings-git-version">{info.version ?? "-"}</span>
                {info.writesOff && <div className={NOTE}>{T.minimum(info.minimum)}</div>}
              </DescriptionItem>
              <DescriptionItem term={T.writes}>
                <span
                  data-testid="settings-git-writes"
                  className={info.writesOff ? "text-ui-warning" : undefined}
                >
                  {writesText(info, T)}
                </span>
              </DescriptionItem>
            </DescriptionList>
          )}
        </div>
        <div>
          <Button disabled={query.isFetching} onClick={() => void query.refetch()}>
            {T.recheck}
          </Button>
        </div>
      </Block>
      {children}
    </Section>
  );
}
