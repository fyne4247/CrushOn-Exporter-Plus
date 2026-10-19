# Exporter history recovery handoff

Objective: reconstruct surviving exporter history on `main` in this fork.
Owner explicitly authorized work on main and Luna search agents. Do not push,
publish, deploy, or alter source repositories. This was not a phase-plan task.

Baseline: clean tracked main at `baa4fd41a8ed1751b0a6ad0bccfe538ab31b95d1`.
Original upstream history preserved; six recovered script revisions committed
in version order. See HISTORY.md and history/reconstruction.json for exact
snapshot commits, hashes, dates, and limitations. The final documentation/rename
commit contains this handoff; use `git log -1` to identify it.
An unrelated untracked `.DS_Store` appeared during recovery and was left alone.

Three Luna agents searched files, source repository history, and AI sessions.
An independent Luna pass checked source comparisons, syntax, and obvious
hardcoded credential/personal-data patterns. No hardcoded secrets were found.
All seven distinct script versions passed node --check. Parent and independent
Luna review verified baseline ancestry, six committed snapshot hashes/sizes,
and the byte-preserving final rename. No blocking findings. No browser test was run;
source recovery is verified, runtime behavior is not. No functional code edits.

The source card repository has unrelated changes, preserved untouched. Its
exporter is unchanged from tracked v1.9.1. Detailed private path inventory and
original recovered artifacts live locally in `.git/reconstruction-evidence/`.
That evidence survives session exit but is not part of a clone or future push.

Open: two reported v2.1.1 saves, v2.2.0, and historical expanded README remain
missing. User is asking ChatGPT for an output ZIP. Do not fabricate them or treat
the owner's timeline as independently verified. Current reconstruction is a
checkpoint of recovered evidence, not a claim of exhaustive historical recovery.
Everything here is local on main; nothing pushed or deployed.

## NEXT ACTION

Compare any incoming ChatGPT ZIP against the manifest by content hash. Recover
only distinct complete sources with provenance; compare both v2.1.1 saves.
Before inserting older versions into the reconstructed sequence, preserve the
current local history under a backup reference and explain any history rewrite.
Keep upstream commits untouched and never push without an explicit request.
