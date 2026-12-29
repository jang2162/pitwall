# Run queries and commands as a flow

A flow passes the result of one step to the next: read rows, make files from them, check the result, then update the database. This page is for people who already have a DB connection in the project.

## What you need

- A trusted project
- A DB connection (PostgreSQL, MySQL, MariaDB or SQLite)

## Make a flow

1. Select **Flows** in the left bar, then select **New flow**.
2. Enter a name. The file name is filled in from it. If it stays empty, enter one with lowercase letters, digits, `-` and `_`.
3. Add steps from the list on the left. Selecting a kind adds it after the selected step. Dragging puts it where you drop it.
4. Select a step and fill in the form on the right.
5. Select **Save**.

To open a saved flow, double-click it in **Flows**, or select it and press `Enter`. To delete several flows, select them with `⌘`-click or `⇧`-click and press `⌫` (`Delete` on Windows and Linux).

| Step | What it does |
| --- | --- |
| Query | Runs one SQL statement. It cannot change the database unless **Write to the database** is on |
| Command | Runs a program without a shell. Each line of **Arguments** is one argument |
| SSH command | Runs a script on a saved remote host |
| Flow | Runs another flow of the project. Choose it under **Other flows** |
| Confirm | Shows values and waits for you |

The flow is saved in `.pitwall/flow/<name>.toml`. Moving a step changes only `<name>.layout.toml`.

## Pass values

Draw a line between two steps, or tick the step under **Runs after**. Then choose the value where you need it.

In SQL, write `:name` and choose its value under **Parameters**. Values are sent apart from the SQL text, so quotes in a value cannot change the statement.

To run a step for every item of a list, choose the list in **Run for each item**. Set **Rows changed per item** so that an unexpected change is rolled back.

## Run a command on a remote host

Add an **SSH command** step, then choose the **Remote host** and write the **Script**. Save the host first: see [Send a command to a remote host](../configuration.md#send-a-command-to-a-remote-host).

Put values in **Arguments**, one per line, and read them in the script as `"$1"` and `"$2"`. A value cannot be written into the script itself, so write shell variables as `$name`, not `${name}`. The time limit is 60 seconds unless you set another one.

## Use a flow inside another flow

Select a flow under **Other flows** and fill in its inputs. Steps after it can use the values the flow gives in `[outputs]`:

```toml
[outputs]
count = "${steps.failed.row_count}"
```

A flow cannot call itself, also not through other flows. Calls can go three levels deep.

## Run it

1. Select **Run…**.
2. Enter the inputs. The window shows what each step will run, what goes into it and how many rows should change.
3. Select **Run**. The button is locked for a moment after the content appears.

The steps of flows it calls are listed too, numbered under the step that calls them. In a long window, scroll to the end to unlock **Run**.

Flows that write to a database ask every time. So do flows that send a command to a production server. If something the flow uses changes while it runs, the flow stops.

A step that fails undoes its own changes. **Steps that already finished are not rolled back**, so keep the write in one step at the end.

Results stay in memory until the app closes. They are not saved in the run history.

## Resume after a failure

When a flow fails or stops, select **Resume…** above the results. Finished steps do not run again; their earlier results are used.

The window shows how old those results are, what will run, and the actual values that go in. Steps you changed since then are marked **Changed**.

You cannot resume, and have to select **Run from the start…**, when:

- a finished step changed, or its connection or remote host did
- you closed the app or the project, or ran the flow again

If the connection was lost during an SSH command, or while the database saved a change, the step ends as **Unknown**. It may have run. Check the remote host or the database first, then tick the box that says it did not run. Pitwall never runs such a step again on its own.

You need to tick the same box when you run the flow from the start.

While an SSH step says **Connecting**, its command has not run yet. If you stop it then, or it cannot connect within 60 seconds, the command does not run, and resuming connects again. If a host always takes long to connect, select **Change Connection Time Limit…** on the failed step and raise the limit.

## Save a query

In the SQL console, select **Save as query…**. The query appears under **Saved queries** in **Flows**, and steps can use it. Running a query with `:name` in the console asks for the values first.

## Use another DB user for agents

Agents and flows read with the connection's own user in a read-only transaction. That stops writes to tables, but not everything a database can do. A user with fewer rights is safer.

1. Open the connection and go to its options.
2. Turn on **Use another user when agents and flows read**, and enter the user and password. **Example SQL to create the user** shows how to make one.
3. Select **Save user**, then **Test as this user**. It warns if the user can write.

If that user cannot connect, reading fails. Pitwall does not try the connection's own user instead.

> [!NOTE]
> Pitwall 0.2.0 and 0.3.0 do not know this setting. Agents that connect to those versions read as the connection's own user.

## Let an agent use flows

The flow tools are off in every preset. Turn them on in `settings.toml`:

```toml
[mcp.groups]
flow = true
```

You see the changes before an agent saves a flow, and what will run before it runs one that writes or runs commands. When a command uses the result of an earlier step, Pitwall shows the actual values and asks once more.

SSH steps follow the command access you set for the remote host. An agent cannot use a host that is closed to agents, or a production server. Only you can resume a flow.

## Next

- [Connect an agent](connect-an-agent.md)
- [Configuration](../configuration.md)
