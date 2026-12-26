# Work on a remote machine

Open a project that lives on another machine and use its files, Git, terminal and runs from your computer. This page is for people who can already reach that machine with `ssh`.

## What you need

- A remote machine with Linux (x86_64 or aarch64) or macOS
- A `Host` entry in `~/.ssh/config`, or a `[[remote_hosts]]` entry in `settings.toml`

Pitwall runs your system `ssh`. Your keys, agent, `ProxyJump` and `known_hosts` apply as usual.

## Add a host in the settings

You can skip this step if the machine is in `~/.ssh/config`.

```toml
# ~/.config/pitwall/settings.toml
[[remote_hosts]]
nickname = "build-server"
host = "build.example.com"
username = "dev"
port = 22
```

## Connect

1. Open a new tab (`⌘⇧T`) and select **Remote Hosts**.
2. Select the host, then select **Connect**.

The connection stays open while you use the other pages of this tab, such as the overview. It ends when you select **Disconnect**, close the tab, or open a project in it, unless another tab uses the machine.

Pitwall copies a small program, Pitwall Relay, to the machine over SSH and starts it. You do not need to install anything there yourself.

> [!NOTE]
> An installed app downloads Relay from the GitHub Release of its own version. A development build (`mise run dev`) has no release of its own, so it uses the Relay that `mise run relay-build` makes. The build steps are in [CONTRIBUTING.md](../../../../CONTRIBUTING.md) (Korean).

## Forward a port

Add the port to the host in `settings.toml`. It opens when the host connects.

```toml
[[remote_hosts.port_forwards]]
local_port = 8080
remote_port = 8080
```

Forwards listen only on this computer (`127.0.0.1` or `::1`).

## If the connection drops

Pitwall reconnects by itself. Unsaved edits stay in their tabs, and the files are read-only until the connection is back.

## Next

- [Troubleshooting](../troubleshooting.md#remote-machines)
- [Configuration](../configuration.md)
