# Recovered development history

Reconstructed on October 19, 2026 from local source files, Claude Code backups,
a saved Codex attachment, and an owner-supplied ChatGPT history kit.
Original fork history through `baa4fd41a8ed1751b0a6ad0bccfe538ab31b95d1`
is preserved unchanged. All reconstruction commits were made now; they are not
backdated original development commits. Archived save times below are evidence
about snapshots, not verified feature implementation dates.

## Complete recovered snapshots

The inherited v1.6.0 has SHA-256
`126ac32cfd56d83452a2834ed493cf944da52af59b9eea404ea84a026539cba2`.
A complete August 18 Claude source listing matches it. A local v1.6.0 copy differs
only by its absent final newline and was not invented as a functional revision.

| Version / representation | Reconstruction commit | Code bytes | SHA-256 |
| --- | --- | ---: | --- |
| 1.7.0 | `a3738bc114d2` | 54,514 | `80d33f509c1d7f10f1c43f5807df5e33816ad501acb82cbbed622be87d751093` |
| 1.8.0 | `9a659e55738f` | 59,209 | `f8573a33e239ff98f0120764692b9f396cd44e66b6d478efc8cae787a9b52fae` |
| 1.9.0 | `37ae4c9b911f` | 66,246 | `1275d9a93299161720c9dfa67da96aaf563c3bad7109a8e78a74b9d893ede039` |
| 1.9.1 | `5dfaed716f62` | 66,639 | `ad39071a728b4a6d3a674b974f45e3479e040f4d3c7cc710ec02ef71d3de3f77` |
| 1.9.2 (attachment) | `09e25953c5b2` | 78,786 | `ece3bde8ab5ea17fe8b641d6b190a6efc63934aacc4309dacac78f1f83463016` |
| 1.9.2 (kit) | `b82e8cea0a1d` | 68,601 | `fb21d5b97ab13d11b3120f14ffc27a0c9439657f609478ff909140c3b3dbb116` |
| 2.1.1 | `33f00d9ab5f0` | 91,791 | `23783adcd8d1b075e4bf17495bf8f0a07879f5e92ebb3c28b9a8fffbf4c72ec0` |
| 2.2.0 | `0a29731d625f` | 96,598 | `8bf0aba42cdd1f68a85729695dfee8a471ef15f447648856dd453568ad55638e` |
| 2.3.0 | `bdf94358ef4c` | 112,219 | `cb53f8d9ce314cb30aca6dc456afc2c4e6af3295bfb205fbe6856cc0903d2d4f` |

Each snapshot uses the inherited `CrushOn Chat Exporter` path. The final pure
rename makes it `CrushOn-Exporter-Plus.user.js`. Recovered code bodies are
unchanged. Only the outer Markdown fence was removed from the original v2.3.0
download. Full hashes, commits, evidence summaries, and kit variants are recorded
in [history/reconstruction.json](history/reconstruction.json).

## Provenance and chronology

- **v1.7.0–v1.9.1:** Complete sequential Claude Code backups from August 18,
  2026. Backup times in America/New_York are 08:27, 10:38, 10:51, and 11:57.
  A second v1.8.0 backup is byte-identical. v1.7.0 creation is recorded earlier
  that morning at 07:55. These are local session/backup records, not release dates.
- **v1.9.1:** Also present in card-creator commit
  `5ab25e7857d3eb88c583b741c2d4bb03e3ec0a24` (September 8).
  The working file, three linked working copies, Dropbox and Skales copies,
  and Claude backup match. No uncommitted exporter change was found there.
- **v1.9.2 attachment:** Complete saved attachment, original save time unverified.
  More expanded formatting and the name “CrushOn Exporter+.”
- **v1.9.2 kit:** Complete source with compact formatting, more explanatory
  comments, and the name “CrushOn Exporter PLUS (card export).” Same named
  functions and feature set as the attachment; small equivalent error-handler
  and callback rewrites were observed. Both representations are preserved.
  Their order in this reconstruction is not evidence of original edit order.
  See [the v1.9.2 comparison](history/v1.9.2-variants.md) for the checked differences.
- **v2.1.1 and v2.2.0:** Complete sources recovered from the supplied history kit.
  The kit's `.md` and `.user.js` copies of each version are byte-identical.
- **v2.3.0:** The kit code matches the original Downloads Markdown body except
  the kit omits the final newline. The current source preserves the original
  Downloads body's bytes. Its local file creation time is October 19 around
  13:59 America/New_York; that is distinct from the kit's reported archived save.
- **Historical README:** Recovered byte-for-byte in commit `72f841ff92ce`.
  Its SHA-256 is `0e76b5062a438d6e5a3892759aaa10cb765d6a112436da0e025dd7c1d43ddb35`.
  The final README corrects its install link to this repository's filename and
  adds a recovery/validation note; its historical snapshot remains in Git.

The history kit reports these archived creation/upload timestamps. We can verify
the supplied content hashes, but have not independently inspected the original
ChatGPT upload metadata or the absent second v2.1.1 file.

| Kit-reported saved time (UTC, 2026) | Artifact |
| --- | --- |
| September 10 07:59:20 | v1.9.2 kit copy |
| September 11 06:05:21 | v2.1.1 |
| September 16 00:07:40 | Second v2.1.1 save, reported identical by kit |
| October 19 17:10:54 | v2.2.0 |
| October 19 17:42:31 | v2.3.0 |
| October 19 18:22:37 | Historical README |

The second v2.1.1 save is reported to have SHA-256
`23783adcd8d1b075e4bf17495bf8f0a07879f5e92ebb3c28b9a8fffbf4c72ec0`,
which matches the provided v2.1.1. It was not included as a separate original
artifact, so its claimed identity is supplied provenance, not a second direct
comparison. No extra code revision was invented for it.

## Search limits and verification

Local searches covered user files, card repositories and linked working copies,
tracked/uncommitted exporter content, refs/reflogs/stashes, unreachable Git
objects in the two source repositories, Claude sessions/file-history, and Codex
sessions/attachments. Some Claude revision records lack saved backup bytes.
Historical iCloud/Claude Code Projects paths were absent locally. Offline cloud
versions, deleted files, external volumes, encrypted archives, generic-named
backups, and other ChatGPT-only files may still contain undocumented edits.
All named missing kit versions and the README are now recovered; exhaustive
recovery of every individual edit is not established.

Original v1.6.0 and every recovered snapshot passed JavaScript syntax checks.
Committed source bytes were checked against the manifest and independent Luna
review checked reconstruction integrity. No live browser behavior was tested.
The kit's rebuild shell script was inspected as data and was not executed.

Before inserting the kit snapshots, the complete previous local reconstruction
was preserved at branch `recovery/pre-history-kit-20261019`
(`582ba71fe61d650d1c201be67e1d6bf1260ac369`). Only the unpushed local
reconstruction tail was replaced; the upstream history and first five recovery
commits stayed intact. Nothing was pushed or deployed.

Detailed source locations, the original kit, reports, exporter edit-event
records, and recovered artifacts remain locally under `.git/reconstruction-evidence/`.
That directory is not published and is not included by an ordinary Git clone.
