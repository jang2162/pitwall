// 원격 명령 시험(live_ssh_command_*)의 sshd 를 띄우고 시험을 돌린 뒤 지운다(docs/design/24-ssh-commands-plan.md SC-02).
//
//   node scripts/ssh-live.mjs [--ci]
//
// - 로그인 셸이 BusyBox ash · dash · bash · zsh · fish · tcsh(csh) 인 여섯 사용자를 한 컨테이너에 둔다. bash 와 zsh 의 시작 파일은 일부러 글을 찍는다.
// - 키 · known_hosts · ssh 설정은 실행마다 임시 폴더에 새로 만든다. **사람의 ~/.ssh 와 ssh 에이전트는 쓰지 않는다** — 설정은 `-F` 로
//   주고 `IdentityAgent none` 이며 SSH_AUTH_SOCK 을 비운다.
// - 도커가 없으면 건너뛴다(종료 코드 3 — 통과로 세지 않는다). `--ci` 면 실패다. 고른 시험이 하한([`FLOOR`])보다 적어도 실패다.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { IMAGE } from "./db-ssh.mjs";

/** 돌아야 하는 시험 수. 내리면 리뷰에서 거절한다. */
export const FLOOR = 11;
/** 화면에서 진짜 sshd 까지 가는 시험(mcp_tests/flow_screen.rs)의 수. CI 의 이 잡은 앱을 짓는 라이브러리와 pnpm 의존성이 없어 돌리지 않는다. */
const SCREEN = 1;
const SHELLS = ["ash", "dash", "bash", "zsh", "fish", "tcsh"];

/** nextest 의 요약 줄에서 돈 시험 수. CI 는 `CARGO_TERM_COLOR=always` 라 수와 글 사이에 색 코드가 낀다. */
export function testsRun(output) {
  return Number(/(\d+) tests? run/.exec(stripVTControlCharacters(output))?.[1] ?? 0);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed:\n${result.stderr}`);
  return result.stdout;
}

const entry = [
  "set -e",
  "apk add --no-cache openssh-server dash bash zsh fish tcsh procps-ng >/dev/null",
  // slow 는 시작 파일에서 쉬는 zsh 다.
  `for s in ${SHELLS.join(" ")} slow; do p=$(command -v $s || command -v zsh); grep -qx $p /etc/shells || echo $p >> /etc/shells; adduser -D -s $p u$s; passwd -u u$s >/dev/null 2>&1 || true; install -d -o u$s -m 700 /home/u$s/.ssh; echo "$PUB" > /home/u$s/.ssh/authorized_keys; chown u$s /home/u$s/.ssh/authorized_keys; done`,
  "echo 'echo noise-from-bashrc' > /home/ubash/.bashrc",
  "echo 'echo noise-from-zshenv' > /home/uzsh/.zshenv",
  "echo 'echo noise-from-tcshrc' > /home/utcsh/.tcshrc",
  "echo ': > /tmp/starting; sleep 3' > /home/uslow/.zshenv",
  "echo $HOSTKEY | base64 -d > /etc/ssh/hk; chmod 600 /etc/ssh/hk",
  "exec /usr/sbin/sshd -D -e -h /etc/ssh/hk -o PasswordAuthentication=no -o PerSourcePenalties=no -o MaxStartups=100",
].join("\n");

/** ssh 설정 글. */
export function sshConfig(dir, port) {
  const common = `  HostName 127.0.0.1
  IdentitiesOnly yes
  IdentityAgent none
  GlobalKnownHostsFile /dev/null
  StrictHostKeyChecking yes
`;
  const host = (name, user, over = {}) => `Host ${name}
  User ${user}
  Port ${over.port ?? port}
  IdentityFile ${join(dir, over.key ?? "client")}
  UserKnownHostsFile ${join(dir, over.known ?? "known_hosts")}
${common}`;
  return [
    ...[...SHELLS, "slow"].map((s) => host(`box-${s}`, `u${s}`)),
    host("box-nokey", "uash", { key: "other" }),
    host("box-closed", "uash", { port: 1 }),
    host("box-otherkey", "uash", { known: "known_other" }),
  ].join("\n");
}

function main(argv) {
  const ci = argv.includes("--ci");
  if (spawnSync("docker", ["info"], { encoding: "utf8" }).status !== 0) {
    console.error("ssh-live: docker is not available; skipped");
    return ci ? 1 : 3;
  }
  // 도커에 마운트하지 않으므로 어느 임시 폴더든 된다.
  const dir = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "pw-ssh-live-")));
  const name = `pitwall-ssh-live-${process.pid}`;
  try {
    for (const key of ["client", "other", "host", "host_other"])
      run("ssh-keygen", [
        "-q",
        "-t",
        "ed25519",
        "-N",
        "",
        "-C",
        "pitwall-test",
        "-f",
        join(dir, key),
      ]);
    const read = (file) => readFileSync(join(dir, file), "utf8");
    run(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "--memory",
        "200m",
        "--memory-swap",
        "200m",
        "-p",
        "127.0.0.1::22",
        "-e",
        "PUB",
        "-e",
        "HOSTKEY",
        IMAGE,
        "sh",
        "-c",
        entry,
      ],
      {
        env: {
          ...process.env,
          PUB: read("client.pub").trim(),
          HOSTKEY: Buffer.from(read("host")).toString("base64"),
        },
      },
    );
    const port = Number(
      run("docker", ["port", name, "22/tcp"]).trim().split("\n")[0].split(":").at(-1),
    );
    const known = (key) => `[127.0.0.1]:${port} ${read(key).split(" ").slice(0, 2).join(" ")}\n`;
    writeFileSync(join(dir, "known_hosts"), known("host.pub"));
    writeFileSync(join(dir, "known_other"), known("host_other.pub"));
    writeFileSync(join(dir, "config"), sshConfig(dir, port));
    for (let i = 0; ; i++) {
      const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
      if (`${logs.stdout}${logs.stderr}`.includes("Server listening")) break;
      if (i > 240) throw new Error(`sshd did not start:\n${logs.stderr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    const env = { ...process.env, PW_TEST_SSH_SHELLS: dir };
    delete env.SSH_AUTH_SOCK;
    delete env.SSH_ASKPASS;
    const tests = spawnSync(
      "cargo",
      [
        "nextest",
        "run",
        "-p",
        "pw-link",
        "-p",
        "pw-remote",
        ...(ci ? [] : ["-p", "pitwall-desktop"]),
        "--all-features",
        "--no-tests=fail",
        "--run-ignored",
        "only",
        "-E",
        "test(live_ssh_command)",
      ],
      { env, encoding: "utf8", stdio: ["ignore", "inherit", "pipe"] },
    );
    process.stderr.write(tests.stderr);
    const ran = testsRun(tests.stderr);
    if (tests.status !== 0) return 1;
    const floor = ci ? FLOOR : FLOOR + SCREEN;
    if (ran < floor) {
      console.error(`ssh-live: ${ran} tests ran, expected at least ${floor}`);
      return 1;
    }
    return 0;
  } finally {
    spawnSync("docker", ["rm", "-f", name]);
    if (dir !== homedir()) rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
