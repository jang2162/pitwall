// 프로젝트 창의 `.http` 배선(19-v1-plan V1-26): 에디터의 ▶ 거터가 쓰는 호스트(editor-host.ts)를 건다. 실행기가 걸린 언어는 이 머신
// Host 의 `http.runners`(확장 레지스트리의 실행기 기여)로 읽고, 보내기는 문서의 머신 연결로 간다(http-host.ts).

import type { HttpRunnerLanguage } from "@pitwall/rpc-client";
import { useEffect, useMemo, useRef, useState } from "react";

import { LOCAL_MACHINE } from "../checkout/checkout";
import { useCheckoutHosts, useLocalHost } from "../checkout/checkout-hosts";
import { useMachineName } from "../checkout/machine-mark";
import { useRunStrings } from "../run/strings";
import { httpEditorHost } from "./editor-host";
import { createEditorHttp, type HttpHosts } from "./http-host";

export function HttpFeature({ projectId }: { projectId: string | undefined }) {
  const strings = useRunStrings().http;
  const hosts = useCheckoutHosts();
  const local = useLocalHost();
  // 이름 함수는 그릴 때마다 새 함수다 — 호스트를 다시 걸지(에디터를 다시 구성하지) 않게 지금 것을 ref 로 읽는다.
  const name = useMachineName();
  const names = useRef(name);
  useEffect(() => {
    names.current = name;
  });
  const [runners, setRunners] = useState<readonly HttpRunnerLanguage[]>([]);

  const client = local.client;
  useEffect(() => {
    if (!client) return;
    let live = true;
    client.call("http.runners", null).then(
      (r) => live && setRunners(r.languages),
      (e: unknown) => console.warn("[http] runners not read", e),
    );
    return () => {
      live = false;
    };
  }, [client]);

  const via: HttpHosts | undefined = useMemo(() => {
    if (hosts) return { client: (machine) => hosts.client(machine) };
    // 체크아웃 공급자 밖(묶음이 아닌 창의 부품 시험 등): 이 머신만.
    if (!client || projectId === undefined) return undefined;
    return {
      client: (machine) =>
        machine === LOCAL_MACHINE
          ? Promise.resolve({ client, projectId })
          : Promise.reject(new Error(`no connection to ${machine}`)),
    };
  }, [hosts, client, projectId]);

  useEffect(() => {
    if (!via || runners.length === 0) return;
    httpEditorHost.setState({
      host: createEditorHttp({
        hosts: via,
        runners,
        machineName: (machine) => names.current(machine),
        strings,
      }),
    });
    return () => httpEditorHost.setState({ host: undefined });
  }, [via, runners, strings]);
  return null;
}
