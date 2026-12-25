### Conflict resolution (apps/desktop/src/git/merge): the operation banner, the conflicts dialog and the 3-way merge document.

## Actions (shown in Find Action).

git-merge-action-resolve-conflicts = Resolve Conflicts…
git-merge-action-open = Open in Merge Tool
git-merge-action-continue = Continue Git Operation
git-merge-action-skip = Skip This Step of the Git Operation
git-merge-action-abort = Abort Git Operation

# The operation's name. $kind: merge · rebase · cherryPick · revert · bisect · am
git-merge-kind = { $kind ->
        [merge] Merge
        [rebase] Rebase
        [cherryPick] Cherry-pick
        [revert] Revert
        [bisect] Bisect
       *[other] Apply patches (am)
    }

## The operation banner (above the editor area · in the commit tool window).

git-merge-banner-label = Git operation in progress
# $kind: the git-merge-kind text
git-merge-banner-title = { $kind } in progress
# $branch: the branch being rebased, $onto: the target commit (short hash)
git-merge-banner-rebase = { $branch } → { $onto }
# $current · $total: steps
git-merge-banner-step = step { $current }/{ $total }
# $count: steps left after this one
git-merge-banner-remaining = { $count } left
# $count: conflicted files
git-merge-banner-conflicts = { $count ->
        [0] no conflicts
        [one] 1 conflicted file
       *[other] { $count } conflicted files
    }
git-merge-banner-resolve = Resolve Conflicts…
git-merge-banner-continue = Continue
git-merge-banner-skip = Skip
git-merge-banner-abort = Abort

## Abort confirmation (decision M2-D6 ① — aborting an operation).

# $kind: the git-merge-kind text
git-merge-abort-title = Abort the { $kind }?
git-merge-abort-body = HEAD and the work tree go back to where they were before the operation. Conflicts resolved during it are lost.
git-merge-abort-confirm = Abort
# $count: merge tabs whose result was edited but not saved
git-merge-abort-unsaved = { $count ->
        [one] The edited result in 1 unsaved merge tab is lost too.
       *[other] The edited results in { $count } unsaved merge tabs are lost too.
    }

## Result notifications.

# $kind: the git-merge-kind text
git-merge-result-done = { $kind } finished
git-merge-result-stopped = The next step stopped on conflicts. Resolve them and continue.
git-merge-result-skipped = Skipped this step
git-merge-result-aborted = { $kind } aborted
# $action: what was being done (the action name)
git-merge-result-failed = { $action } failed

## The two sides of a conflict. Git's ours and theirs swap in a rebase, so these words are not used (src/git/merge/sides.tsx).

# $side: mine (your change) · other (the other change) · current (HEAD, when Pitwall cannot tell whose it is) · incoming (what was being applied, such as a stash)
git-merge-side = { $side ->
        [mine] Yours
        [other] Theirs
        [current] Current
       *[incoming] Incoming
    }
# $role: head · onto · commit · revert · patch · unknown, $name: whichever of "branch · short hash subject" is known
git-merge-side-name = { $role ->
        [revert] Undoing { $name }
        [patch] Patch { $name }
       *[other] { $name }
    }
# $label: git-merge-side, $name: git-merge-side-name
git-merge-side-titled = { $label }: { $name }
# Git kept no record of what was applied
git-merge-side-unknown = Changes from a stash, a squash or similar

## Conflicts dialog.

git-merge-conflicts-title = Conflicted Files
git-merge-conflicts-loading = Reading conflicts…
git-merge-conflicts-empty = No conflicts
# $message: the error text
git-merge-conflicts-failed = Could not read the conflicts: { $message }
git-merge-conflicts-merge = Merge…
git-merge-conflicts-close = Close
git-merge-conflicts-changed = The file changed in the meantime and was left alone. The list was read again.
# The conflict's kind (index stages). $kind: bothModified · bothAdded · addedByUs · addedByThem · deletedByUs · deletedByThem · bothDeleted
git-merge-conflict-kind = { $kind ->
        [bothModified] both modified
        [bothAdded] both added
        [addedByUs] added by you
        [addedByThem] added by them
        [deletedByUs] deleted by you
        [deletedByThem] deleted by them
       *[other] both deleted
    }
# The same kinds when Pitwall cannot tell whose side is whose. $kind: as above
git-merge-conflict-kind-unknown = { $kind ->
        [bothModified] both modified
        [bothAdded] both added
        [addedByUs] added in current
        [addedByThem] added in incoming
        [deletedByUs] deleted in current
        [deletedByThem] deleted in incoming
       *[other] both deleted
    }
# Why Merge… is off. $reason: binary · large · deleted · submodule · symlink · other
git-merge-pick-only = { $reason ->
        [binary] Binary file. Pick one side.
        [large] Larger than 5 MiB. Pick one side.
        [deleted] Deleted on one side. Pick one side (picking the deleted side deletes it).
        [submodule] Submodule. Pick one side.
        [symlink] Symbolic link. Pick one side.
       *[other] No automatic merge. Pick one side.
    }

## The 3-way merge document (an editor tab).

# $name: the file name
git-merge-title = { $name } (Merge)
git-merge-loading = Reading the conflict…
# $message: the error text
git-merge-failed = Could not read the conflict: { $message }
git-merge-gone = This file is no longer in conflict
git-merge-pane-result = Result
# $count: conflicts not picked yet
git-merge-unresolved = { $count ->
        [0] All conflicts picked
        [one] 1 conflict left
       *[other] { $count } conflicts left
    }
git-merge-clean = No conflict regions to pick. Look over the three sides and save to resolve.
git-merge-apply-non-conflicting = Apply All Non-Conflicting Changes
git-merge-compare-base = Compare with Base
git-merge-previous = Previous Conflict
git-merge-next = Next Conflict
git-merge-save = Save and Resolve
git-merge-apply-left = Apply to result (≫)
git-merge-apply-right = Apply to result (≪)
git-merge-ignore = Ignore (✕)
# $side: as in git-merge-side
git-merge-pick = { $side ->
        [mine] Resolve with Yours
        [other] Resolve with Theirs
        [current] Resolve with Current
       *[incoming] Resolve with Incoming
    }
git-merge-side-missing = This side has no file (picking it deletes the file)
# $count: conflicts not picked yet
git-merge-save-unresolved-title = { $count ->
        [one] 1 conflict is not picked yet
       *[other] { $count } conflicts are not picked yet
    }
git-merge-save-unresolved-body = Those places are saved as the result shows them now (empty if empty) and marked resolved.
git-merge-save-unresolved-confirm = Save Anyway
# $path: the path in the repository
git-merge-saved = Resolved the conflicts in { $path }
git-merge-save-conflict = The file changed in the meantime and was not saved. It was read again. The result is kept; saving again overwrites the file.
git-merge-all-resolved = All conflicts are resolved. The operation can continue.
