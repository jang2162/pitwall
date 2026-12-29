# Flows (docs/design/25-flow-plan.md, src/flow): the Flows tool window, editor, run confirmation, run view and saved queries.

## List

flow-flows = Flows
flow-new = New flow
flow-queries = Saved queries
flow-new-query = New query
# $count: number of steps
flow-steps =
    { $count ->
        [one] { $count } step
       *[other] { $count } steps
    }
flow-writes = Writes to DB
flow-untrusted = This project is not trusted. Trust it to see and run its flows.
flow-trust = Trust project…
flow-empty = No saved flows
flow-empty-hint = Chain queries and commands and run them together.
flow-no-queries = No saved queries
flow-list-failed = Could not load the flows
flow-retry = Try again
# $name: name of the flow
flow-run-named = Run “{ $name }”
flow-delete = Delete
flow-delete-title = Delete “{ $name }”?
# $count: number of flows or queries (two or more)
flow-delete-many-title =
    { $kind ->
        [query] Delete { $count } queries?
       *[flow] Delete { $count } flows?
    }
# $count: how many will be deleted (two or more)
flow-delete-count = Delete { $count }
flow-delete-failed = Could not delete
flow-delete-changed = The file was changed or deleted while you were confirming
flow-delete-body = The flow file is deleted. Past runs stay in the history.
flow-delete-query-body = The query file is deleted. Flows that use it can no longer run.
flow-name = Name
flow-file = File name
flow-file-rule = Use only lowercase letters, digits, - and _.
flow-file-taken = A file with this name already exists.
flow-create = Create
flow-cancel = Cancel

## Editor

flow-save = Save
flow-saving = Saving
flow-run = Run…
flow-stop = Stop
flow-arrange = Arrange
flow-undo = Undo
flow-redo = Redo
flow-no-problem = No problems
# $count: number of problems
flow-problems =
    { $count ->
        [one] { $count } problem
       *[other] { $count } problems
    }
# $count: number of suggestions
flow-advice =
    { $count ->
        [one] { $count } suggestion
       *[other] { $count } suggestions
    }
flow-unsaved = Not saved
flow-loading = Loading
flow-load-failed = Could not open the flow
flow-missing = The flow file does not exist
flow-read-only = This flow has something this version does not know, so it cannot be edited. The file may come from a newer version.
flow-disk-changed = The file changed elsewhere. Your unsaved edits were kept.
flow-disk-removed = The file was deleted elsewhere.
flow-take-disk = Use the file’s content
flow-keep-mine = Keep my edits
flow-save-failed = Could not save the flow
flow-move-failed = Could not save where the steps are
flow-add = Add step
flow-resize-steps = Step list width
flow-resize-side = Step settings width
flow-add-hint = Drag or click to add.
flow-configs = Run configurations
flow-settings = Flow settings
flow-graph = Flow graph
flow-list = Step list
# $kind: query, command, confirm
flow-kind =
    { $kind ->
        [query] Query
        [command] Command
        [ssh] SSH command
        [flow] Flow
        [unknown] Unknown step
       *[confirm] Confirm
    }
flow-step-name = Name
flow-description = Description
flow-before = Runs after
flow-before-hint = Steps that must finish first
flow-when = Run condition
flow-when-always = Always
flow-when-value = Value to check
flow-when-op = Comparison
flow-when-than = Compare with
flow-connection = DB connection
flow-choose = Choose
flow-sql = SQL
flow-sql-hint = Write values as :name and choose them below.
flow-sql-from = SQL from
flow-sql-here = Written in this step
flow-access = Write to the database
flow-access-hint = Asks every time it runs.
flow-params = Parameters
flow-choose-value = Choose a value
flow-type-value = Type a value
flow-batch = Run for each item
flow-batch-none = Run once
flow-batch-hint = All items run in one transaction.
flow-expect-each = Rows changed per item
flow-expect = Rows changed
flow-expect-hint = If it differs, all changes of this step are rolled back.
flow-command-from = What to run
flow-command-here = A program typed here
flow-program = Program
flow-args = Arguments
flow-args-hint = One per line
flow-dash = Allow values that start with -
flow-stdin = Standard input
flow-output = Output format
# $kind: text, json, none
flow-output-kind =
    { $kind ->
        [json] JSON
        [none] Not used
       *[text] Text
    }
flow-timeout = Time limit
flow-timeout-hint = Example: 30s, 5m
flow-message = Message
flow-show = Values to show
flow-none = None
flow-remove = Delete step
flow-inputs = Inputs
flow-add-input = Add input
flow-remove-input = Delete input
flow-input-id = Variable name
flow-input-label = Label
flow-input-required = Required
flow-input-default = Default value
flow-type = Type
# $kind: string, integer, number, boolean
flow-type-name =
    { $kind ->
        [integer] Integer
        [number] Number
        [boolean] True/false
       *[string] Text
    }

## Spoken hints of the graph

flow-aria-node = Press Enter to select. Then move it with the arrow keys or delete it with Delete. Connect steps with “Runs after” in the form.
flow-aria-edge = Press Enter to select and Delete to disconnect.
flow-aria-moved = Moved to { $x }, { $y }
flow-aria-controls = Graph view controls
flow-aria-zoom-in = Zoom in
flow-aria-zoom-out = Zoom out
flow-aria-fit = Fit to view
flow-aria-handle = Connection point

## Values

# $name: name of the input
flow-value-input = Input: { $name }
# $step: name of the step
flow-value-rows = { $step }: rows
flow-value-count = { $step }: row count
flow-value-text = { $step }: output
flow-value-changed = { $step }: rows changed
flow-value-exit = { $step }: exit code
flow-value-json = { $step }: whole JSON
# $field: name of the field
flow-value-field = { $step }: { $field } in JSON
flow-value-json-field = { $step }: field in JSON…
flow-value-field-name = Field name
flow-value-item = Whole item
flow-value-item-field = Item: { $field }
flow-value-item-of = Field of the item

## Connecting

# $step: name of the step that receives the value
flow-pick = Values for “{ $step }”
flow-pick-hint = Choose “Connect order only” to set the order only.
flow-pick-order = Connect order only
flow-pick-stdin = As standard input
flow-pick-arg = As an argument
flow-pick-batch = As the list to run for each item
flow-pick-show = As a value to show
flow-pick-param = As parameter { $name }
flow-pick-to = Where it goes
flow-connect = Connect
flow-circle = A step cannot connect back to an earlier step

## Problems and suggestions

# $names: names
flow-problem-notBefore = “{ $names }” does not run before this step, so its value is not available. Connect it again or choose another value.
flow-problem-noStep = There is no step “{ $names }”.
flow-problem-noInput = There is no input “{ $names }”.
flow-problem-noConnection = There is no DB connection “{ $names }”.
flow-problem-missingParam = Choose a value for parameter “{ $names }”.
flow-problem-unusedParam = The SQL has no “{ $names }”.
flow-problem-emptySql = Enter the SQL.
flow-problem-manyStatements = A step can have only one SQL statement. This one has { $names }.
flow-problem-valueInSql = {"${"}…{"}"} cannot be used in SQL. Write :name and choose its value.
flow-problem-noProgram = Enter the program to run.
flow-problem-circle = Steps wait for each other. Remove one of the connections.
flow-problem-secretName = “{ $names }” looks like the name of a secret. Do not write secrets in a flow.
flow-problem-valueInScript = {"${"}…{"}"} cannot be used in a script. Pass the value as an argument, read it as "$1", and write shell variables as $name.
flow-problem-noFlow = There is no flow “{ $names }”.
flow-problem-flowProblem = The flow “{ $names }” has problems. Open it and fix them.
flow-problem-flowCircle = Calling the flow “{ $names }” would make this flow call itself. Choose another flow.
flow-problem-flowTooDeep = Flows can call flows up to { $names } levels deep.
flow-problem-flowTooLarge = A flow and the flows it calls can have up to { $names } steps together.
flow-problem-missingInput = Choose a value for input “{ $names }” of the flow this step calls.
flow-problem-adviseConfirm = This changes the database directly from an earlier result. Consider adding a confirm step in between.
flow-problem-adviseOneWrite = Several steps change a database. If one fails, the changes of earlier steps stay.
flow-problem-adviseWriteLast = Other steps run after this one changes the database. If they fail, the changes stay.
# Why a file cannot be used. $line is a line number or none.
flow-problem-unreadable =
    { $line ->
        [none] The file could not be read. Open it and fix it.
       *[other] Line { $line } could not be read. Open the file and fix it.
    }
flow-problem-unknownPart =
    { $line ->
        [none] The file has something this version does not know. Update Pitwall, or open the file and fix it.
       *[other] Line { $line } has something this version does not know. Update Pitwall, or open the file and fix it.
    }
flow-problem-newerFile = A newer version made this file. Update Pitwall.
flow-has-problems = It has problems to fix. Open the flow to see them.
flow-query-unreadable = The query file could not be read. Open it and fix it.

## Run confirmation

flow-confirm-title = Run “{ $name }”
flow-confirm-writes = This flow changes a database, so it asks every time.
flow-confirm-command = This is new or differs from last time. Check it before running.
flow-confirm-unsaved = The saved flow is what runs. Save it first.
flow-content = What will run
flow-run-now = Run
flow-inputs-changed = The inputs changed. Checking what will run again
flow-input-invalid = Check the inputs
flow-plan-failed = Could not check what will run
flow-plan-changed = The content changed while you were checking it. Check it again.
# $list: where the list comes from
flow-plan-batch = Runs once for each item of { $list }.
flow-plan-once = Runs once.
# $count: number of rows
flow-plan-expect-each =
    { $count ->
        [one] Each item must change { $count } row. If it differs, all changes of this step are rolled back.
       *[other] Each item must change { $count } rows. If it differs, all changes of this step are rolled back.
    }
flow-plan-expect =
    { $count ->
        [one] It must change { $count } row. If it differs, all changes of this step are rolled back.
       *[other] It must change { $count } rows. If it differs, all changes of this step are rolled back.
    }
flow-plan-expect-none = No expected row count is set. Any number of changed rows is saved.
flow-plan-params = Values of the parameters
# $condition: condition
flow-plan-when = Runs only when { $condition }.
# $count: how many times it tries again
flow-plan-retry =
    { $count ->
        [one] Tries again { $count } time if it fails.
       *[other] Tries again up to { $count } times if it fails.
    }
flow-plan-folder = Folder
flow-plan-profile = Profile
flow-plan-env = Environment variables
flow-plan-env-files = Environment files
flow-plan-runs = What it actually runs
flow-plan-stdin = Standard input
flow-plan-show = Values to show
flow-plan-download = It may download packages before it runs.
flow-plan-secret = It contains text that looks like a secret.
flow-plan-values = Inputs

## Run view

# $state: waiting, running, done, skipped, failed, stopped, asking, unknown
flow-state =
    { $state ->
        [running] Running
        [connecting] Connecting
        [done] Done
        [skipped] Skipped
        [failed] Failed
        [stopped] Stopped
        [asking] Needs confirmation
        [unknown] Unknown
       *[waiting] Waiting
    }
flow-result = Result
flow-log = Log
flow-back = Back to editing
flow-show-run = Show run
flow-rows-read =
    { $count ->
        [one] { $count } row
       *[other] { $count } rows
    }
flow-rows-changed =
    { $count ->
        [one] { $count } row changed
       *[other] { $count } rows changed
    }
flow-exit = exit code { $code }
flow-tries = ran { $count } times
flow-db-user = DB user: { $user }
# While a step runs again. $count: which attempt this is
flow-attempt = Attempt { $count }
# An SSH step that waits for its connection. $time: the connection time limit, or the time until the next attempt. $ran: true when an earlier attempt ran the command
flow-phase-connecting =
    { $ran ->
        [true] Connecting again. An earlier attempt ran the command. Pitwall stops if it cannot connect within { $time }.
       *[false] The command has not run yet. Pitwall stops if it cannot connect within { $time }.
    }
flow-phase-prompt = Waiting for your answer in the sign-in window. This time does not count toward the connection time limit.
flow-phase-retryWait =
    { $ran ->
        [true] Couldn’t connect. Trying again in { $time }. An earlier attempt ran the command.
       *[false] Couldn’t connect. Trying again in { $time }. The command has not run yet.
    }
flow-seconds =
    { $count ->
        [one] { $count } second
       *[other] { $count } seconds
    }
flow-minutes =
    { $count ->
        [one] { $count } minute
       *[other] { $count } minutes
    }
flow-change-connect-limit = Change Connection Time Limit…
# $name: name of the remote host
flow-connect-limit-no-host = Couldn’t open the settings of the remote host “{ $name }”
flow-not-undone = Steps that already finished are not rolled back.
flow-reason-timedOut = The time limit passed.
flow-reason-refused = It was stopped at a confirm step.
flow-reason-unanswered = It stopped because nobody answered in time.
flow-reason-changed = It stopped because the flow or a file it uses changed while it ran.
flow-reason-exited =
    { $code ->
        [none] The command was ended by a signal.
       *[other] The command failed (exit code { $code }).
    }
flow-reason-connection = The database could not be reached. Check the connection settings.
flow-reason-server =
    { $ran ->
        [true] The last attempt could not reach the remote host. An earlier attempt ran the command.
       *[false] The remote host could not be reached. The command did not run.
    }
# $time: flow-seconds or flow-minutes
flow-reason-connectTimedOut =
    { $ran ->
        [true] The last attempt couldn’t connect to the remote host within { $time }. An earlier attempt ran the command. Check that the host is on and that your network works. If this host always takes long to connect, raise its connection time limit.
       *[false] Couldn’t connect to the remote host within { $time }. The command did not run. Check that the host is on and that your network works. If this host always takes long to connect, raise its connection time limit.
    }
flow-reason-notStarted = Stopped before connecting. The command did not run.
flow-reason-mayStillRun = The connection was lost while the command ran. It may still be running on the remote host. Check there before you run it again.
flow-reason-commitUnknown = The connection was lost while the changes were being saved. They may have been saved. Check the database before you run it again.
flow-reason-rowsDiffer =
    { $got ->
        [none] The number of changed rows is not known, so this step was rolled back. Expected rows: { $expected }.
       *[other] Expected { $expected } changed rows but got { $got }, so this step was rolled back.
    }
flow-reason-item = Item { $item }:
flow-memory = Results are available only while the app is open.
flow-no-result = Nothing to show
flow-result-cut = Only the beginning is shown.
flow-run-gone = This run can no longer be shown
flow-ended = “{ $name }” finished
flow-unknown = The result of “{ $name }” is not known
flow-failed = “{ $name }” failed

## Confirm steps and values passed to a command

flow-ask-title = Confirm step of “{ $name }”
flow-ask-left = Stops automatically in { $time }
flow-ask-proceed = Continue
flow-ask-stop = Stop here
flow-ask-open = Show content
flow-ask-waiting = “{ $name }” needs confirmation
flow-ask-gone = The flow changed or ended, so the confirmation was closed
flow-filled-title = Check the values passed to the command
flow-filled = An agent started this flow. Commands that use results of earlier steps are confirmed before they run.
flow-allow-once = Allow once
flow-deny = Deny
flow-waiting-open = Open project

## Queries and parameters

flow-save-query = Save as query…
flow-save-query-title = Save query
flow-save-query-hint = Shared by the console and flows.
flow-save-query-failed = Could not save the query
flow-values-title = Parameter values
flow-values-hint = Values are sent separately, not inserted into the SQL text.
flow-value-null = NULL

## Database user for agents

flow-agent-user = Database user for agents
flow-agent-on = Use another user when agents and flows read
flow-agent-hint = A read-only user is recommended. If it cannot connect, reading fails and the connection’s own user is not tried.
flow-agent-user-name = User
flow-agent-password = Password
flow-agent-kept = Saved in keychain
flow-agent-no-password = No saved password
flow-agent-example = Example SQL to create the user
flow-agent-copy = Copy
flow-agent-test = Test as this user
flow-agent-testing = Connecting
flow-agent-ok = Connected. This user cannot write.
flow-agent-unknown = Connected. Its rights could not be read.
# $rights: list of rights
flow-agent-can-write = This user can write: { $rights }
flow-agent-save = Save user
flow-agent-save-failed = Could not save the database user for agents
flow-agent-gone = The file of the database user for agents is gone. Agents read as the connection’s own user now.
flow-agent-off-title = Turn off the database user for agents?
flow-agent-off-body = Agents and flows will read as the connection’s own user “{ $user }” again, which may have more rights.
flow-agent-off = Turn off
flow-agent-after-save = Save the connection first to set this up.

## Approval window

flow-approval-graph = Changes to the flow
flow-mark =
    { $mark ->
        [added] Added
        [removed] Removed
       *[changed] Changed
    }

## Other flows and SSH commands

flow-flow = Flow
flow-other-flows = Other flows
flow-timeout-ssh = For example 30s or 5m. 60 seconds when empty.
flow-host = Remote host
flow-host-production = { $name } (production server)
flow-script = Script
flow-script-hint = Pass values as arguments and read them as "$1" and "$2" in the script.
flow-script-here = Write a script here
flow-call-hint = The steps of this flow are also shown before it runs.
flow-open-flow = Open flow
flow-run-host = Remote host: { $host }
flow-run-inside = Steps of this flow
flow-plan-production = Production server
flow-plan-calls = Runs another flow. Its steps follow below.
flow-value-output = { $step }: { $field }

## Resume

flow-resume = Resume…
flow-restart = Run from the start…
flow-resume-title = Resume “{ $name }”
flow-resume-from = It runs from the step “{ $step }”.
flow-resume-kept = Steps that do not run again
flow-resume-kept-age = Uses the results from { $minutes } minutes ago. Data that changed since then is not included.
flow-resume-kept-step = This is the result of the earlier run. The step did not run again.
flow-resume-changed =
    { $count ->
        [one] { $count } step changed after the earlier run. It is marked “Changed” below.
       *[other] { $count } steps changed after the earlier run. They are marked “Changed” below.
    }
flow-resume-changed-mark = Changed
flow-resume-checked = I checked that the step “{ $step }” did not run
flow-resume-checked-hint = The connection was lost, so the result is not known. If it already ran, it will run twice. Check the remote host or the database first.
flow-resume-blocked = The flow cannot be resumed
flow-resume-done-changed = Finished steps changed: { $steps }. The earlier results cannot be used, so run the flow from the start.
flow-resume-gone = The results of the earlier run are gone. Run the flow from the start.
flow-resume-go = Resume
flow-resume-removed = Steps removed after the earlier run: { $steps }
flow-resume-cannot-run = The flow cannot run as it is now. Fix the problems in the editor and try again.
flow-resume-quoted = “{ $name }”
flow-resume-values = Values from the earlier run
flow-resume-value-hidden = Hidden because it goes into an environment variable with a secret name ({ $length } characters)
flow-resume-value-length = { $length } characters
flow-resume-value-cut = First { $shown } of { $length } characters
flow-resume-value-more = Show all
flow-resume-value-less = Show less

## Long confirmations

flow-below = There is more below. Read to the end before you allow it.
flow-show-below = Show more
flow-pick-input = Input “{ $name }”
