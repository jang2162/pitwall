// 연결 시간 제한에 걸린 단계에서 그 호스트의 제한을 바꾸러 가는 길(docs/design/26-ssh-connect-plan.md 「연결 시간 제한」). 여는 창은 원격 호스트
// 목록의 「명령 권한」 과 같다. 저장은 사람의 창만 한다.

import type { RemoteHostInfo } from "@pitwall/rpc-client";
import { useState } from "react";

import { useLinkHost } from "../checkout/checkout-hosts";
import { agentLine } from "../mcp/agent-text";
import { useNotify } from "../notifications/notifications";
import { Button } from "../ui/button";
import { AccessDialog } from "../welcome/remote-access";
import { errorText } from "./flow-draft";
import { useFlowStrings } from "./strings";

export function ConnectLimit({ server }: { server: string }) {
  const F = useFlowStrings();
  const notify = useNotify();
  const { client } = useLinkHost();
  const [host, setHost] = useState<RemoteHostInfo>();
  const failed = (body?: string) =>
    notify({ level: "error", title: F.run.noHost(agentLine(server)), body });
  const open = () =>
    client?.call("remote.hosts.list", null).then(
      ({ hosts }) => {
        const found = hosts.find((h) => h.name === server && h.source === "settings");
        if (found) setHost(found);
        else failed();
      },
      (e: unknown) => failed(errorText(e)),
    );
  return (
    <>
      <Button className="self-start" disabled={!client} onClick={() => void open()}>
        {F.run.changeLimit}
      </Button>
      {host && <AccessDialog host={host} onClose={() => setHost(undefined)} />}
    </>
  );
}
