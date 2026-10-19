# Exporter recovery handoff

Objective: reconstruct surviving exporter history on main. Owner authorizes
Luna searches and local commits; never push, publish, deploy, or edit source repos.
No phase-plan workflow applies. This is evidence recovery, not code development.

Original fork baseline baa4fd41a8ed1751b0a6ad0bccfe538ab31b95d1 is unchanged.
First five recovery commits through 09e25953c5b26bab5810010b0540294a45c02575
are retained. Pre-kit history is preserved on recovery/pre-history-kit-20261019
at 582ba71fe61d650d1c201be67e1d6bf1260ac369. The unpushed tail was replaced
to insert supplied kit sources before v2.3.0. Final state is on main, local only.
Use git log -1 for the final documentation/rename checkpoint.

HISTORY.md and history/reconstruction.json contain exact source hashes, version
commits, recovered README commit, provenance, timestamp confidence, and limits.
Kit includes complete 1.9.2, 2.1.1, 2.2.0, 2.3.0 and historical README.
Two distinct 1.9.2 representations are preserved; feature parity was found but
original chronology unknown. Kit 2.3.0 differs from the current original-download
body only by omitting final newline. Current source keeps original body bytes.
Kit says the second 2.1.1 save is identical but does not supply that second file;
record this as supplied provenance. Kit rebuild script was never executed.
The README was recovered exactly in its own commit, then its install link was
corrected and a recovery note added. No functional userscript edits were made.

Local-only detailed sources/reports, original kit, and exporter tool-event records
are in .git/reconstruction-evidence/; not carried by a clone or future push.
Source card repository unrelated changes are untouched. Untracked .DS_Store
is unrelated and preserved. No pending named version gaps remain; undocumented
intermediate edits may still exist elsewhere. No live browser test was run.
All script snapshots pass node --check. Parent and independent Luna verification
passed all nine manifest source bodies, version headers, hashes and lengths,
baseline ancestry, backup reference, historical README, and final source identity.
Separate Luna comparison found no material feature/behavior delta between the
two 1.9.2 representations; see history/v1.9.2-variants.md. No blocking findings.

## NEXT ACTION

Recovery checkpoint is complete with the supplied kit. If new sources arrive,
compare hashes first and preserve existing history before any further rewrite.
Keep provenance distinctions and never push without an explicit owner request.
