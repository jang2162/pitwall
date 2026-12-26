// 원격 호스트 장면의 가짜 답: 붙은 호스트와 끊긴 호스트, 짝지은 기기, 옛 판 Relay. 모두 지어낸 것이다. `overrides` 로 준다.

import { NOW } from "./data.mjs";

const host = (name, over) => ({
  name,
  host: `${name}.example.test`,
  user: "demo",
  port: null,
  source: "sshConfig",
  machine: `SHA256:${name}`,
  status: { state: "disconnected", byUser: false, error: null },
  lastLink: null,
  via: null,
  agentSessions: 0,
  otherWindows: 0,
  directPort: null,
  ssh: true,
  access: { production: false, agent: false, agentApproval: "ask" },
  ...over,
});

export const remoteAnswers = () => [
  {
    method: "remote.hosts.list",
    result: {
      hosts: [
        host("mini", { status: { state: "connected", machine: "SHA256:mini" }, via: "ssh" }),
        host("build-server"),
        host("staging", {
          source: "settings",
          access: { production: false, agent: true, agentApproval: "saved" },
        }),
        host("db-prod", {
          source: "settings",
          access: { production: true, agent: false, agentApproval: "ask" },
        }),
      ],
      warnings: [],
    },
  },
  {
    method: "remote.relays",
    result: {
      machine: "SHA256:mini",
      old: [
        {
          file: "pitwall-relay-0.8.0",
          version: "0.8.0",
          runs: 1,
          terminals: 2,
          links: 0,
        },
      ],
      silent: [],
      command: "linked",
      removed: [],
    },
  },
  { method: "remote.residentStatus", result: { resident: true } },
  {
    method: "remote.devices",
    result: {
      devices: [
        {
          device: "d1",
          key: "SHA256:demo",
          name: "MacBook",
          role: "owner",
          pairedAtMs: NOW - 86_400_000,
          lastSeenMs: NOW,
          you: true,
        },
        {
          device: "d2",
          key: "SHA256:phone",
          name: "Phone",
          role: "mobile",
          pairedAtMs: NOW - 3_600_000,
          lastSeenMs: null,
          you: false,
        },
      ],
      listen: null,
    },
  },
];
