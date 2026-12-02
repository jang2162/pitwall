// 머신마다의 상태 표(18-m7-plan M7-31): 표는 자기 머신의 문서만 맡는다. 길이 없는 머신(묶음 멤버가 아님)의 문서는 창의 이 머신
// `services` 를 쥐지만(lsp-sessions.ts — 그 문서는 열지 않는다) 이 머신의 것이 아니다 — 이 머신 표가 같은 언어로 이 머신 설치를
// 내밀면 [설치] 가 이 머신에 깔린다.

import { describe, expect, it } from "vitest";

import { bundledTranslator } from "../i18n/testing";
import { toolsStrings } from "../tools/strings";
import { bannerFor } from "./install-banner";
import type { LspDocument, LspServices } from "./lsp-sessions";
import { createStatusWindow } from "./status-window";

const settle = () => new Promise((r) => setTimeout(r, 0));

function services(): LspServices {
  return {
    call: (async (method: string) => {
      switch (method) {
        case "lsp.status.document":
          return {
            language: "rust",
            servers: ["rust-analyzer"],
            instances: [
              {
                server: "rust-analyzer",
                root: "/work/demo",
                state: { kind: "notInstalled", mason: "rust-analyzer" },
                progress: null,
              },
            ],
          };
        case "lsp.servers.list":
          return {
            servers: [{ id: "rust-analyzer", mason: "rust-analyzer", installPrompt: true }],
            trusted: true,
            problem: null,
            warnings: [],
          };
        default:
          throw new Error(`no ${method}`);
      }
    }) as LspServices["call"],
    subscribe: () => () => {},
  };
}

function doc(machine: string | undefined, s: LspServices): LspDocument {
  return {
    projectId: "p1",
    path: "/work/demo/src/main.rs",
    language: "Rust",
    machine,
    services: s,
  } as unknown as LspDocument;
}

describe("a status window per machine", () => {
  it("offers this machine's install only for this machine's documents", async () => {
    const s = services();
    const win = createStatusWindow({
      services: s,
      projectId: "p1",
      strings: () => toolsStrings(bundledTranslator("ko")),
      notify: () => {},
      trust: () => {},
      openSettings: () => {},
    });
    const other = doc("SHA256:other/x", s);
    const mine = doc("local", s);
    win.track(other);
    win.track(mine);
    await settle();
    await settle();
    expect(win.machine).toBe("local");
    expect(bannerFor(win, mine)?.kind).toBe("notInstalled");
    expect(bannerFor(win, other)).toBeUndefined();
    win.dispose();
  });
});
