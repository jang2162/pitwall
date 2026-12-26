A flow is one TOML file, `.pitwall/flow/<id>.toml`. Steps run one at a time, in the order of `needs`. Unknown keys are refused.

Top level: `schema = 1`, `name`, `description`, `[inputs.<name>]`, `[[steps]]`, `[outputs]`.
Input: `type` (`string`, `integer`, `number`, `boolean`), `label`, `required`, `default`, `pattern` (a regular expression for the whole text). Inputs are not for secrets.
Every step: `id`, `type`, `name`, `needs`, `when = { value, op, than }` (`==`, `!=`, `>`, `>=`, `<`, `<=`), `timeout` (`"30s"`, `"5m"`), `retry` (0-5; a write or a command also needs `idempotent = true`).

- `query`: `connection`, then `sql` or `query` (id of a saved query, `.pitwall/queries/<id>.sql`). One statement. `access = "write"` for anything that changes data; without it the database runs it read-only. `params` gives every `:name` in the SQL a value. `batch` runs the statement once for each item of a list, all in one transaction. `expect_rows` undoes the step when an item changes another number of rows.
- `command`: `program` and `args` (one element is one argument; no shell), `env`, `cwd`, or `run` (id of a saved run configuration) with `profile`. `stdin`, `output` (`text`, `json`, `none`). A value that starts with `-` is refused in `args` unless `allow_leading_dash = true`.
- `confirm`: `message` and `show` (values). The person answers in Pitwall.

Values: `${inputs.<name>}`, `${steps.<id>.<field>}`, and `${item.<field>}` in the `params` of a step with `batch`. A query gives `rows`, `row_count`, `affected_rows`; a command gives `text` or `json`, and `exit_code`. They can be used in `params`, `batch`, `args`, `env`, `stdin`, `when.value`, `show`, and `[outputs]`. They are refused in `sql`, `program`, `cwd`, `run`, and `connection`: put a value in SQL with `:name` and `params`.

Limits: 10,000 rows or 10 MiB for the result of a step. Over that the step fails; nothing is cut. A failed step stops the flow, and finished steps are not undone, so put one write last.

Order of work: `flow_validate` a draft, `flow_preview` to run only its reads, `flow_upsert` to save it (the person sees the difference), `flow_run` (the person sees what runs). Saving is not permission to run.
