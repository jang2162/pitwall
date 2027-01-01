# Troubleshooting

Find the message or behaviour you see, then follow the fix. This page is for anyone who is stuck.

## Agents

### The agent does not see a tool

**Cause:** The preset, a group or a single setting turns the tool off.

**Fix:** Run `pitwall tool list` to see the exposed tools. Then change the preset or the tool in **Settings…** under **Permissions and tools**.

### "needs the Pitwall app" or "need approval in the Pitwall app"

**Cause:** Pitwall is not running, or no tab is open. Without the app, only the tools that read projects and settings work.

**Fix:** Start Pitwall and open a tab. Then run the call again.

### The agent cannot find `pitwall`

**Cause:** The `pitwall` command is not on the `PATH`.

**Fix:** Select **Install Shell Command** in the **Pitwall** menu.

## Remote machines

### "The remote platform is not supported"

**Cause:** Relay runs on Linux (x86_64, aarch64) and macOS only.

**Fix:** Use one of those systems as the remote machine.

### macOS blocked the local network

**Cause:** macOS can stop an app from reaching machines on your network. An update of the app can turn the permission off again.

**Fix:** Open **System Settings → Privacy & Security → Local Network** and turn on Pitwall. Then select **Retry**.

### "The host key changed and ssh refused"

**Cause:** The machine answers with another SSH key than before.

**Fix:** Check that it is the right machine. Then correct `known_hosts` yourself.

## Project environment

### "Runtime environment not applied (trust required)"

**Cause:** The project is not trusted, so Pitwall uses only the login shell environment.

**Fix:** Select the message in the status bar and choose **Trust**.

## Databases

### "The server certificate is not trusted"

**Cause:** The connection uses `sslmode` `verify-full`, the default for a remote host. The CA that signed the server certificate is not in this computer's trust list. Servers that make their own certificates, such as a fresh MySQL, do this.

**Fix:** Select **Edit Connection** and set the CA file in **CA Certificate** on the **SSL** tab. If you accept an unverified server, select **Don't Verify…** instead and read the confirmation. The connection stays encrypted, but a server that pretends to be yours goes unnoticed. The confirmation names the file it changes. If that is the shared file, committing it turns the check off for your team too.

### "The server certificate is not meant for a server"

**Cause:** The server uses a CA certificate as its own certificate, or the certificate does not allow server authentication. A certificate made with `openssl req -x509` and no other options is like this. Setting it in **CA Certificate** does not help.

**Fix:** Reissue the certificate for a server. For a self-signed one, replace `db.example.com` with your host name (OpenSSL 3 or later):

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -subj "/CN=db.example.com" \
  -addext "subjectAltName=DNS:db.example.com" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout server.key -out server.crt
```

Install both files on the server, then set `server.crt` in **CA Certificate** on the **SSL** tab.

### "The server certificate is valid for longer than this computer allows"

**Cause:** macOS refuses a server certificate that is valid for more than 825 days, even when you set its CA.

**Fix:** Reissue the server certificate with a shorter validity.

### "The server certificate has been revoked"

**Cause:** The certificate's issuer withdrew it. Its key may have leaked.

**Fix:** Ask the server's administrator for a new certificate before you connect. Pitwall does not offer to skip the check here.

## Updates

### Pitwall says it runs from a place that cannot be changed

**Cause:** The app runs from a disk image or another read-only place.

**Fix:** Move Pitwall to the Applications folder and open it from there.

### "There is no update information for this version"

**Cause:** No release with update information is published for your channel.

**Fix:** Download the latest version from the [Pitwall releases page](https://github.com/jang2162/pitwall/releases) and install it.

## Report a problem

1. Select **Copy Diagnostic Info** in the **Help** menu.
2. Read the copied text and remove anything private.
3. Open an issue in the [Pitwall issue tracker](https://github.com/jang2162/pitwall/issues) and paste it.

Logs are in `~/.local/state/pitwall/logs/`.

## Next

- [Configuration](configuration.md)
- [Command reference](reference.md)
