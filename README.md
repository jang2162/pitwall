<p align="center"><b>English</b> | <a href="README.ko.md">한국어</a></p>

<p align="center">
  <img src="docs/manual/images/logo.png" width="120" alt="Pitwall logo">
</p>

<h1 align="center">Pitwall</h1>

<p align="center">A lightweight, project-centric dev hub for the agent era: Git graph, DB browser, run/debug, and LSP indexing in one fast app, with MCP so agents can configure your projects.</p>

<p align="center">
  <img src="https://img.shields.io/github/actions/workflow/status/jang2162/pitwall/ci.yml?branch=main" alt="Build status">
  <img src="https://img.shields.io/github/license/jang2162/pitwall" alt="License">
  <img src="https://img.shields.io/badge/macOS-14%2B-black" alt="macOS 14 or later">
</p>

<p align="center">
  <img src="docs/manual/images/project-window.png" width="800" alt="A project in Pitwall with the file tree, a source file and the Git commit graph">
</p>

## Overview

Coding agents write much of the code now, but you still read it, query data, run it, debug it and manage Git. A full IDE is heavy for that work, and separate tools do not share the project.
Pitwall puts those jobs in one app, with a tab for each project. It also gives agents the same tools over MCP (Model Context Protocol), behind your approval.
It is for developers who work with agents such as Claude Code, Codex or Cursor on macOS.

> [!NOTE]
> macOS is the officially supported platform. Linux and Windows builds are attached to each release, but they are not officially supported yet.

## Features

- Review history in a commit graph, then stage, commit, merge and resolve conflicts.
- Query PostgreSQL, MySQL, SQLite and Redis, with a confirmation before destructive statements.
- Run and debug tasks that Pitwall detects in your project, such as `package.json` scripts and mise tasks, and read the logs of past runs.
- See the approval requests, runs and Git state of every project in one tab.
- Run queries and commands in order as a flow, with the result of each step next to the graph.
- Navigate code with language servers for Rust, TypeScript, JavaScript, Python, Java and Kotlin.
- Send requests from `.http` files and read the responses next to your code.
- Work on a remote Linux or macOS machine over SSH in the same project tab, or send single commands to your servers.
- Decide which tools agents can use, approve their changes and read the log of every call.

## Installation

Requirements: macOS 14 or later, on Apple Silicon or Intel.

1. Download `Pitwall_<version>_universal.dmg` from the [latest release](https://github.com/jang2162/pitwall/releases/latest).
2. Open the disk image and drag **Pitwall** to the Applications folder.
3. Open Pitwall from the Applications folder.

The app is signed and notarized by Apple. It checks for updates when it starts.

### Build from source

Requirements: macOS 14 or later, Xcode Command Line Tools, Git and [mise](https://mise.jdx.dev).
mise installs the pinned versions of Node.js, pnpm and Rust.

```bash
git clone https://github.com/jang2162/pitwall.git
cd pitwall
mise trust && mise install && mise exec -- pnpm install
mise exec -- pnpm --filter @pitwall/desktop tauri build --bundles app
```

The app is in `target/release/bundle/macos/`. Move it to the Applications folder and open it:

```bash
mv target/release/bundle/macos/Pitwall.app /Applications/
open /Applications/Pitwall.app
```

## Quick Start

1. Select **Open Folder…** in the new tab, choose your project and select **Create**.
2. Select **Install Shell Command** in the **Pitwall** menu.
3. Run a tool in the project folder, the way an agent does:

   ```bash
   pitwall tool git_log --limit 1
   ```

   The result is one JSON document:

   ```json
   {
     "commits": [
       {
         "authorEmail": "robin@example.com",
         "authorName": "Robin Park",
         "authorTime": 1794392400,
         "body": null,
         "hash": "4c28819996754dc547406fc5ddc61c79e20551b5",
         "parents": ["2a48e16f81b89a19849aafc5369759a19f70c3f3"],
         "refs": ["main"],
         "subject": "docs: describe the demo"
       }
     ],
     "nextCursor": "4c28819996754dc547406fc5ddc61c79e20551b5"
   }
   ```

To let your agent use these tools, see [Connect an agent](docs/manual/en/how-to/connect-an-agent.md).

## Documentation

- [Getting started](docs/manual/en/getting-started.md)
- [Connect an agent](docs/manual/en/how-to/connect-an-agent.md)
- [Edit in several places at once](docs/manual/en/how-to/edit-in-several-places.md)
- [Work on a remote machine](docs/manual/en/how-to/work-on-a-remote-machine.md)
- [Run queries and commands as a flow](docs/manual/en/how-to/run-a-flow.md)
- [Configuration](docs/manual/en/configuration.md)
- [Command reference](docs/manual/en/reference.md)
- [Troubleshooting](docs/manual/en/troubleshooting.md)

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) describes the setup, the checks and the commit rules. It is written in Korean.

## License

MIT License. See [LICENSE](LICENSE) for details.
Third-party licenses are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), which is also inside the app bundle.
