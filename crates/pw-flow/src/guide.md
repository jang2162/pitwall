A flow is one TOML file, `.pitwall/flow/<id>.toml`. Steps run one at a time, in the order of `needs`. Unknown keys are refused.

Top level: `schema = 1`, `name`, `description`, `[inputs.<name>]`, `[[steps]]`, `[outputs]`.
Input: `type` (`string`, `integer`, `number`, `boolean`), `label`, `required`, `default`, `pattern` (a regular expression for the whole text). Inputs are not for secrets.
Every step: `id`, `type`, `name`, `needs`, `when = { value, op, than }` (`==`, `!=`, `>`, `>=`, `<`, `<=`), `timeout` (`"30s"`, `"5m"`), `retry` (0-5; a write, a command or an `ssh` step also needs `idempotent = true`).

- `query`: `connection`, then `sql` or `query` (id of a saved query, `.pitwall/queries/<id>.sql`). One statement. `access = "write"` for anything that changes data; without it the database runs it read-only. `params` gives every `:name` in the SQL a value. `batch` runs the statement once for each item of a list, all in one transaction. `expect_rows` undoes the step when an item changes another number of rows.
- `command`: `program` and `args` (one element is one argument; no shell), `env`, `cwd`, or `run` (id of a saved run configuration) with `profile`. `stdin`, `output` (`text`, `json`, `none`). A value that starts with `-` is refused in `args` unless `allow_leading_dash = true`.
- `ssh`: `host` (name of a saved server, see `ssh_host_list`) and `script` (POSIX `sh`), or `run` (id of a saved `ssh` run configuration) with `profile`. `args` arrive as `"$1"`, `"$2"`, and `env` as variables. `output` and `allow_leading_dash` as for `command`. There is no input. `timeout` is `60s` when left out, at most `1h`. The person opens each server to agents and chooses when it asks.
- `flow`: `flow` (id of another flow) and `inputs` for its `[inputs]`. It gives `outputs`. No `timeout` and no `retry`. Flows can call flows up to 3 deep, with 200 steps together, and never themselves.
- `confirm`: `message` and `show` (values). The person answers in Pitwall.

Values: `${inputs.<name>}`, `${steps.<id>.<field>}`, and `${item.<field>}` in the `params` of a step with `batch`. A query gives `rows`, `row_count`, `affected_rows`; a command and an `ssh` step give `text` or `json`, and `exit_code`; a flow gives `outputs.<name>`. They can be used in `params`, `inputs` of a `flow` step, `batch`, `args`, `env`, `stdin`, `when.value`, `show`, and `[outputs]`. They are refused in `sql`, `program`, `script`, `host`, `flow`, `cwd`, `run`, and `connection`: put a value in SQL with `:name` and `params`, and in a script with `args`.

Limits: 10,000 rows or 10 MiB for the result of a step. Over that the step fails; nothing is cut. A failed step stops the flow, and finished steps are not undone, so put one write last. A step can also end as `unknown`: the connection was lost while it ran, and it may have happened. It is never tried again by itself.

Order of work: `flow_validate` a draft, `flow_preview` to run only its reads, `flow_upsert` to save it (the person sees the difference), `flow_run` (the person sees what runs). Saving is not permission to run.
