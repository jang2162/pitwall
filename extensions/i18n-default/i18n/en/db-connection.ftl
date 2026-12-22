### DB connection dialog (apps/desktop/src/db/connection, 14-m3-plan.md M3-14): General · SSH Tunnel · SSL · Options tabs, the
### save location, [Test Connection].

## Actions (names in Find Action).

action-db-connection-add = Add DB Connection
action-db-connection-edit = Edit DB Connection

## Title · loading.

db-conn-title-new = New DB Connection
db-conn-title-edit = Edit Connection: { $name }
db-conn-loading = Loading…
db-conn-load-failed = Could not read the connection settings: { $message }
db-conn-not-found = There is no connection “{ $id }” — its settings file was removed or belongs to another worktree
db-conn-invalid = The settings file is invalid and cannot be edited here — fix the file directly: { $message }
db-conn-config-problem = Could not read the project settings: { $problem }

## Tabs.

db-conn-tab-general = General
db-conn-tab-ssh = SSH Tunnel
db-conn-tab-ssl = SSL
db-conn-tab-options = Options

## General tab.

db-conn-field-id = Connection ID
db-conn-field-id-hint = The settings file name (.pitwall/db/<id>.toml). It cannot change after saving
db-conn-field-name = Name
db-conn-field-driver = Driver
db-conn-driver = { $driver ->
    [postgres] PostgreSQL
    [mysql] MySQL / MariaDB
    [sqlite] SQLite
    [redis] Redis
   *[other] { $driver }
}
db-conn-field-host = Host
db-conn-field-host-tunnel = With a tunnel, this is the name as seen from the bastion
db-conn-field-port = Port
db-conn-field-port-default = Default { $port }
db-conn-field-database = Database
db-conn-field-database-redis = DB Number
db-conn-field-user = User
db-conn-field-path = File
db-conn-field-path-hint = A relative path is resolved from the project root
db-conn-required = Fill in “{ $field }”

## Password — the value goes only to the keychain (`db.secret.set`), never to the settings file or the screen state.

db-conn-password = Password
db-conn-password-source-none = None
db-conn-password-source-keychain = Keychain
db-conn-password-source-env = Environment Variable
db-conn-password-stored = Saved — type a new one to replace it
db-conn-password-missing = No saved password
db-conn-password-target-changed = The saved password was for another target (host · port · user · tunnel · TLS), so it is not used — type it again
db-conn-password-unavailable = The keychain is unavailable (locked, etc.)
db-conn-password-after-approval = Something must be confirmed before connecting; the saved password is checked after that
db-conn-password-untrusted = Trust the project to save a password and test the connection
db-conn-password-hint = Saved only in the keychain — never written to the settings file
db-conn-env-variable = Variable Name
db-conn-env-hint = Read from this project's runtime environment when connecting. You are asked to confirm on first use and when the target changes
db-conn-state-problem = The approvals record could not be read, so every confirmation is asked again — “password needed” may come from this. Fix or delete the record file: { $problem }

## SSH Tunnel tab.

db-conn-ssh-use = Connect through an SSH tunnel
db-conn-ssh-host = Destination
db-conn-ssh-pick = Host from ~/.ssh/config
db-conn-ssh-direct = Enter directly
db-conn-ssh-direct-placeholder = ssh://[user@]host[:port]
db-conn-ssh-no-hosts = No host to pick in ~/.ssh/config — enter one directly
db-conn-ssh-untrusted = Trust the project to read the host list of ~/.ssh/config
db-conn-ssh-hint = The system ssh uses your ~/.ssh/config · agent · ProxyJump · known_hosts as they are. The destination is confirmed on the first connection

## SSL tab.

db-conn-ssl-mode = sslmode
db-conn-ssl-auto = Chosen from the host (disable for loopback, otherwise verify-full)
db-conn-ssl-unverified = Does not verify the server certificate
db-conn-ssl-plaintext = Connects without TLS (plaintext)
db-conn-ssl-unsupported = The { $driver } driver does not take { $mode }
db-conn-ssl-unsupported-mysql-verify-ca = The driver cannot skip only the name check — use verify-full or match the certificate name
db-conn-ssl-unsupported-chosen = This driver does not take the chosen sslmode — pick another value
db-conn-ssl-followed = sslmode follows the host: { $from } → { $to }
db-conn-ssl-rootcert = CA Certificate
db-conn-ssl-cert = Client Certificate
db-conn-ssl-key = Client Key
db-conn-ssl-path-hint = A relative path is resolved from the project root. The files are confirmed on the first connection

## Options tab.

db-conn-read-only = Read-only
db-conn-read-only-hint = Only queries run — enforced by the classifier and a read-only transaction in the DB
db-conn-production = Production
db-conn-production-hint = Shown in red whatever the color, and every statement that is not a query asks for confirmation
db-conn-color = Color
db-conn-color-none = None
db-conn-color-tag = { $tag ->
    [red] Red
    [orange] Orange
    [yellow] Yellow
    [green] Green
    [blue] Blue
    [purple] Purple
    [gray] Gray
   *[other] { $tag }
}
db-conn-connect-timeout = Connect Timeout (seconds)
db-conn-connect-timeout-hint = 1 to 600 seconds; 10 seconds when empty

## Save location.

db-conn-location = Save To
db-conn-location-shared = Shared — .pitwall/db/{ $id }.toml (committed)
db-conn-location-local = Personal — .pitwall/db/{ $id }.local.toml (not committed)
db-conn-location-local-hint = The personal file overlays the shared one — keys only in the shared file stay

## Buttons · results.

db-conn-test = Test Connection
db-conn-testing = Testing…
db-conn-save = Save
db-conn-saving = Saving…
db-conn-cancel = Cancel
db-conn-test-ok = Connected — server { $version }
db-conn-test-ok-no-version = Connected
db-conn-test-tls = { $tls ->
    [verified] TLS — the server certificate was verified
    [unverified] TLS — the server certificate was not verified
    [plaintext] Plaintext — connected without TLS
   *[other] File DB — no TLS
}
db-conn-test-draft = Tests the unsaved draft — a typed password is used only for this test
db-conn-test-failed = Could not connect: { $message }
db-conn-test-secret = A password is needed — type it in the password field and test again
db-conn-test-approval = Something must be confirmed before connecting ({ $kind ->
    [env] environment variable
    [file] file outside the project
    [tunnel] SSH tunnel destination
   *[other] certificate files
}) — you are asked when connecting after saving

## Server certificate refused (10-ui.md §2.5) — the explorer's connection row and the test result.

# $problem: why the driver refused the certificate. The macOS and Windows verifiers say "expired" for "not valid yet" too.
db-conn-tls-problem = { $problem ->
    [unknownIssuer] The server certificate is not trusted — the CA that issued it is not in this computer's trust list
    [nameMismatch] The server certificate does not match the host name
    [expired] The server certificate has expired or is not valid yet
    [notYetValid] The server certificate is not valid yet
    [revoked] The server certificate has been revoked
    [validityTooLong] The server certificate is valid for longer than this computer allows
    [wrongPurpose] The server certificate is not meant for a server
   *[other] The server certificate was refused
}
# $problem: why the driver refused the certificate
db-conn-tls-problem-hint = { $problem ->
    [unknownIssuer] Set that CA certificate in the SSL tab (CA Certificate), or encrypt without verifying the certificate (require)
    [nameMismatch] Connect with the host name the certificate was issued for, or encrypt without verifying the certificate (require)
    [expired] Check this computer's clock and have the certificate renewed, or encrypt without verifying the certificate (require)
    [notYetValid] Check this computer's clock and the certificate's start date, or encrypt without verifying the certificate (require)
    [revoked] Its key may have leaked. Ask the server's administrator for a new certificate before you connect
    [validityTooLong] Have the certificate reissued with a shorter validity (macOS allows up to 825 days) — setting the CA does not help. Or encrypt without verifying the certificate (require)
    [wrongPurpose] Have it reissued without the CA flag and with the server authentication usage (serverAuth) — setting this certificate as the CA does not help. Or encrypt without verifying the certificate (require)
   *[other] Have the server certificate fixed, or encrypt without verifying the certificate (require)
}
db-conn-tls-details = Details
db-conn-tls-edit = Edit Connection
db-conn-tls-open-ssl = Open the SSL Tab
db-conn-tls-use-require = Encrypt Without Verifying (require)
# The same in the explorer's narrow row (260 px wide by default) — the confirmation spells it out.
db-conn-tls-use-require-short = Don't Verify…
db-conn-tls-require-note = require still encrypts but no longer checks the server certificate — a server pretending to be this one goes unnoticed.
db-conn-tls-require-mismatch = The certificate carries another name, so the server answering now may not be the one you mean.
# $name: connection name
db-conn-tls-require-title = Encrypt “{ $name }” without verifying the certificate?
db-conn-tls-require-body = Saves sslmode require for this connection and connects again. The connection stays encrypted, but the server certificate is no longer checked — a server pretending to be this one goes unnoticed. To verify it again, choose verify-full in Edit Connection.
# $place: which settings file; $file: its name
db-conn-tls-require-file = { $place ->
    [local] File: .pitwall/db/{ $file } (personal, not committed)
    [personalProject] File: db/{ $file } in this project's personal settings folder (outside the repository)
   *[shared] File: .pitwall/db/{ $file } (shared)
}
# Name of the danger icon in the confirmation.
db-conn-tls-require-danger = This lowers the connection's security
db-conn-tls-require-shared = This is the shared file — once you commit it, the certificate is no longer checked for your team either.
db-conn-tls-require-confirm = Save and Connect
# $name: connection name
db-conn-tls-require-changed = Not saved — the settings of “{ $name }” changed in the meantime
db-conn-tls-require-changed-body = Check the connection's settings and try again.
# $message: error text
db-conn-tls-require-failed = Could not save sslmode require: { $message }

db-conn-save-failed = Could not save: { $message }
db-conn-secret-failed = The settings were saved but the password was not: { $message }
db-conn-saved = Saved the connection “{ $name }”

## Agent mark memory (16-m5-plan decision M5-D37 — M5-17b). A target that was once production or read-only stays so across app runs.

db-conn-marks-title = Agent mark memory
db-conn-marks-remembered = { $marks ->
    [both] Pitwall remembers this connection's target as production and read-only for agents — even after the mark leaves the settings or the app restarts
    [readOnly] Pitwall remembers this connection's target as read-only for agents — even after the mark leaves the settings or the app restarts
   *[production] Pitwall remembers this connection's target as production for agents — even after the mark leaves the settings or the app restarts
}
db-conn-marks-configured = The saved connection settings still mark this target, so forgetting it is undone right away — turn the mark off in Options and save first
db-conn-marks-forget = Forget the remembered mark…
db-conn-marks-confirm-title = Forget the remembered mark of “{ $name }”'s target?
db-conn-marks-confirm-body = The memory is kept for all projects, so this forgets it for every project. Agents will then treat this target (and any other connection to the same server, in any project) only as the connection settings say — without a mark in the settings, one “Open this connection” approval can open it. Only forget it when the target is no longer production or read-only.
db-conn-marks-confirm = Forget
db-conn-marks-forgotten = Forgot the remembered mark — agents now follow only the marks in the connection settings
db-conn-marks-forgotten-again = Forgot the remembered mark, but the saved settings still mark the target, so it is remembered again
db-conn-marks-failed = Could not forget the remembered mark: { $message }
