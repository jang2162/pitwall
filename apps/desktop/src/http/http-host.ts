// 에디터의 `.http` 호스트(19-v1-plan V1-26). ▶ 은 **그 문서의 머신 연결로** `http.send` 를 부른다 — 원격 체크아웃의 문서면 그 머신의
// Host 가 받아 그 머신에서 보낸다(실행 구성과 같다 — 원격 dev 서버의 localhost 에 닿는다). 창 안의 경로(머신 접두)를 그 머신의
// 경로로 풀어 넘긴다(checkout/checkout.ts `unqualify`).

import type {
  HttpEnvironments,
  HttpResolved,
  HttpResponse,
  HttpRunnerLanguage,
  RpcClient,
} from "@pitwall/rpc-client";

import { checkoutOfKey, unqualify } from "../checkout/checkout";
import type { EditorHttp, HttpSendRequest, HttpStrings } from "./http-runner";

/** 머신 → 그 머신의 클라이언트 · 프로젝트 id(`CheckoutHosts.client` 의 꼴). */
export interface HttpHosts {
  client(machine: string): Promise<{ client: RpcClient; projectId: string }>;
}

/** 창 안의 (경로, 워크트리 열쇠) → (머신, 그 머신의 경로, 그 머신의 워크트리). */
export function hostPlace(
  path: string,
  worktree: string | undefined,
): { machine: string; path: string; worktree: string | undefined } {
  const doc = unqualify(path);
  const tree = worktree === undefined ? undefined : checkoutOfKey(worktree);
  return {
    machine: doc.machine,
    path: doc.path,
    worktree: tree && tree.machine === doc.machine ? tree.worktree : undefined,
  };
}

export function createEditorHttp(deps: {
  hosts: HttpHosts;
  runners: readonly HttpRunnerLanguage[];
  machineName: (machine: string) => string;
  strings: HttpStrings;
}): EditorHttp {
  const { hosts, runners, machineName, strings } = deps;
  return {
    strings,
    runnerFor: (linguist) =>
      linguist === null
        ? undefined
        : runners.find((r) => r.linguist.toLowerCase() === linguist.toLowerCase())?.id,
    machine: (path, worktree) => machineName(hostPlace(path, worktree).machine),
    async environments(path, worktree): Promise<HttpEnvironments> {
      const place = hostPlace(path, worktree);
      const { client, projectId } = await hosts.client(place.machine);
      return client.call("http.environments", {
        projectId,
        path: place.path,
        worktree: place.worktree ?? null,
      });
    },
    async resolve(request: HttpSendRequest): Promise<HttpResolved> {
      const place = hostPlace(request.path, request.worktree);
      const { client, projectId } = await hosts.client(place.machine);
      return client.call("http.resolve", params(projectId, place, request));
    },
    async send(request: HttpSendRequest): Promise<HttpResponse> {
      const place = hostPlace(request.path, request.worktree);
      const { client, projectId } = await hosts.client(place.machine);
      return client.call("http.send", params(projectId, place, request));
    },
  };
}

function params(projectId: string, place: ReturnType<typeof hostPlace>, request: HttpSendRequest) {
  return {
    projectId,
    worktree: place.worktree ?? null,
    path: place.path,
    language: request.language,
    text: request.text,
    line: request.line,
    environment: request.environment ?? null,
    insecure: request.insecure,
    timeoutSecs: null,
  };
}
