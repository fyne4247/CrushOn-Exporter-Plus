# Recovered development history

This is a reconstruction made on October 19, 2026, from surviving source files,
Claude Code file-history backups, and a saved Codex attachment. The original fork
history through `baa4fd41a8ed1751b0a6ad0bccfe538ab31b95d1` is unchanged.
Each subsequent recovered version is a new commit made during reconstruction;
its Git date is not a claim about when the code was originally written.
The recovered source bodies have no functional edits. Only the outer Markdown
fence was removed from the v2.3.0 source to make an installable JavaScript file.

## Complete recovered snapshots

The original v1.6.0 script remains in the inherited Git history. Its SHA-256 is
`126ac32cfd56d83452a2834ed493cf944da52af59b9eea404ea84a026539cba2`.
A complete v1.6.0 source listing in the August 18 Claude session matches it.
A separate local v1.6.0 copy omits the final newline; that is a byte difference,
not evidence of a functional revision.

| Version | Reconstruction commit | Code bytes | SHA-256 of recovered code |
| --- | --- | ---: | --- |
| 1.7.0 | `a3738bc114d2` | 54,514 | `80d33f509c1d7f10f1c43f5807df5e33816ad501acb82cbbed622be87d751093` |
| 1.8.0 | `9a659e55738f` | 59,209 | `f8573a33e239ff98f0120764692b9f396cd44e66b6d478efc8cae787a9b52fae` |
| 1.9.0 | `37ae4c9b911f` | 66,246 | `1275d9a93299161720c9dfa67da96aaf563c3bad7109a8e78a74b9d893ede039` |
| 1.9.1 | `5dfaed716f62` | 66,639 | `ad39071a728b4a6d3a674b974f45e3479e040f4d3c7cc710ec02ef71d3de3f77` |
| 1.9.2 | `09e25953c5b2` | 78,786 | `ece3bde8ab5ea17fe8b641d6b190a6efc63934aacc4309dacac78f1f83463016` |
| 2.3.0 | `f6bf332cab2e` | 112,219 | `cb53f8d9ce314cb30aca6dc456afc2c4e6af3295bfb205fbe6856cc0903d2d4f` |

The snapshots use the original `CrushOn Chat Exporter` path in these commits.
A subsequent rename gives the current file its `.user.js` extension without
changing any source bytes. Full commit identifiers and evidence summaries are
in [history/reconstruction.json](history/reconstruction.json).

## Evidence and dates

- **v1.7.0–v1.9.1:** Complete Claude Code backups from the same August 18, 2026
  session. Successful edit records and sequential backup identifiers establish
  their order. Snapshot times in America/New_York are 08:27 (1.7.0), 10:38
  (1.8.0), 10:51 (1.9.0), and 11:57 (1.9.1); these are backup times, not exact
  release times. A second 1.8.0 backup is byte-identical. The original v1.7.0
  creation is recorded earlier that morning at 07:55.
- **v1.9.1:** Also present in the card-creator repository at commit
  `5ab25e7857d3eb88c583b741c2d4bb03e3ec0a24` (September 8, 2026).
  Its working file, three linked working copies, Dropbox copy, Skales copy,
  and Claude backup agree. No uncommitted exporter delta was found there.
- **v1.9.2:** Complete saved Codex attachment. Its original creation time is
  unverified. September 10 at 03:59 is an owner-supplied historical lead.
- **v2.3.0:** Complete `CrushOn_Exporter_v2.3.0.md` download. Its local file
  creation/modification time is October 19 around 13:59 America/New_York.
  October 19 at 13:42 is an owner-supplied edit-time lead. The raw Markdown
  SHA-256 is `74ec5189f923797f6043be87767a9122dc5e1278376111a9f87f2b2b288ebf8f`.

## Gaps and limits

The owner reports v2.1.1 saves on September 11 at 02:05 and September 15 at
20:07, v2.2.0 on October 19 at 13:10, and an expanded README on October 19
at 14:22. Those source artifacts have not been recovered in this search.
The two v2.1.1 saves cannot yet be compared. The direct reconstructed jump
from v1.9.2 to v2.3.0 does not imply there were no intermediate edits.
The README in this repository is newly written documentation, not the missing
historical README. Owner-supplied times have no independently confirmed timezone.

Searches covered local user files, the relevant card repositories and linked
working copies, tracked and uncommitted exporter content, refs/reflogs/stashes,
unreachable Git objects in the two source repositories, Claude sessions and
file-history backups, and Codex sessions/attachments. Some intermediate Claude
file-history entries record revisions without saved backup bytes; they were not
invented as complete source versions. Historical iCloud/Claude Code Projects
paths were absent locally. Offline cloud versions, deleted files, external
volumes, encrypted archives, generic-named backups, and ChatGPT-only artifacts
may still fill gaps. This is the set recovered in the search, not proof that all
historical edits have survived.

## Validation

JavaScript syntax checks (`node --check`) passed for the original v1.6.0 and
all six recovered revisions. SHA-256 checks confirm each committed snapshot
matches its recovered source body. No live CrushOn/browser behavior was tested.
Detailed local source-location reports and original recovered artifacts are
kept under `.git/reconstruction-evidence/`; they are excluded from published
repository files and are not carried by an ordinary Git clone.
