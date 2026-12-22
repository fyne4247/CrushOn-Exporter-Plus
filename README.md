# CrushOn Exporter Plus v3.2.0

A userscript that backs up [CrushOn.AI](https://crushon.ai/) chats, memories, and character cards for offline reading or import into SillyTavern.

## Install

**Upgrading from v2?** Replace the code in your existing userscript entry and save. The display name has changed to CrushOn Exporter Plus v3. If your manager installs it separately, disable the old entry so only one exporter runs. Check your output choices before your first export.

Import [CrushOn-Exporter-Plus.user.js](./CrushOn-Exporter-Plus.user.js) into a userscript manager such as Violentmonkey, then reload CrushOn. To install manually, paste the script into a new userscript. To update, replace the contents of the existing entry and save.

On iPhone or iPad, use a Safari extension such as [Userscripts](https://github.com/quoid/userscripts). Enable it for CrushOn and save the `.user.js` file in the extension's script directory. Browser and download support vary.

## Export chats

Open a character chat, select **TXT**, **JSONL**, and/or **PNG** in the floating toolbar, then press **↓**. A *storyline* is a separate chat with the same character.

Under **⚙ → Options**, click **Character intro** to cycle through **OFF** (default), **HTML**, **Markdown**, and **HTML + Markdown**. The setting persists across reloads. Press **↓** to save the introduction alongside your selected files. For the introduction alone, turn off the toolbar outputs and press **↓**. This skips chat history even in **ALL** mode. Chat ZIPs include introductions once per available character. Introductions stay local and are never sent to SillyTavern.

HTML keeps the original API string verbatim after a short security header that blocks script execution in supporting browsers. Custom CSS and image references are preserved. Remote assets may still contact their hosts, and relative URLs may fail offline. Markdown puts the original source in a single fenced `html` code block for copying, without the browser security header. If only a description is available, the filename says `description`. The chat greeting is never substituted.

For just the character card, turn **Character intro** off, select **PNG** alone and press **↓**. You get one `.png` with the SillyTavern character JSON embedded. Standalone PNGs use `Character Name - CrushOn ID.png`. PNG-only export skips chat history in both **ONE** and **ALL**, even with **Include branches** on. When PNG is your only download and CHAT is enabled, ONE and ALL still send the selected chats to SillyTavern and save the card as a standalone PNG. A character chat address ending in `/chat?from=DETAIL` is enough.

In browsers that support choosing a save folder, open **⚙ → Choose PNG save folder…** to save one card per CrushOn ID. The exporter checks the ID inside existing PNG cards in that folder, including cards saved under older filenames. Pick the same folder again after reloading the tab. Without a selected folder, standalone PNGs use your browser’s normal download behavior.

When you select **TXT**, **JSONL**, or **CHAT**, the chat settings apply.

| Export | Include branches off (default) | Include branches on |
| --- | --- | --- |
| **ONE** | Visible branch of the open storyline | Every branch of the open storyline |
| **ALL** | Newest branch of each storyline for this character | Every branch of each storyline for this character |
| **⚙ → Export selected chats…** | Newest branch of each selected chat | Every branch of each selected chat |
| **⚙ → Master export** | Newest branch of each chat in your Recent list | Every branch of each chat in your Recent list |

To export a batch, open **⚙ → Export selected chats…**. In CrushOn’s chat drawer, check a character for all storylines and uncheck any exceptions. You can also start in a storyline panel and check individual chats. Selections carry across characters. The checkbox covers each portrait, so a click on the picture selects the chat instead of opening it. **Select all** checks every character and storyline shown; **Clear all** unchecks everything. The selection is remembered between visits, and selection mode reopens after a reload until you press **Close**.

Press **Preview ST** to check the selection without writing to SillyTavern, or **Export selected** to run normally. Review the counts and any skipped selections before pressing **Start**. The batch uses your toolbar formats and branch settings. It skips account memories. If a name is unavailable, open the character card in the drawer and try again.

**TXT** saves a readable transcript. **JSONL** saves a SillyTavern chat with original timestamps where available. **PNG** saves a SillyTavern V2 character card with the profile fields available to your account. Bulk ZIPs include one PNG per character when available and a `manifest.json` describing the export. **ALL**, **Export selected chats** and **Master export** add `WARNINGS-AND-ERRORS.txt` when there are problems or the export stops early.

When a bulk export produces no ZIP, the result dialog lists the warnings and errors directly. Scroll the message to see all details.

For a styled, sanitized transcript, use **⚙ → HTML export (this chat)**. Linked images may still require internet access.

## Optional: send straight to SillyTavern

The standard userscript includes the optional connection. If you used the old D2ST edition, disable that entry in your userscript manager and install or update the standard script. You may need to re-enter your address and preferences.

Open **⚙ → SILLYTAVERN**, set the address (default `http://127.0.0.1:8000`), and enable the connection. Once the connection check succeeds, two orange buttons appear beside the download formats. **CHAR** sends the character card. **CHAT** sends the selected storyline or branches. Both start off. Your choices are remembered, and you can retry a failed connection from settings.

Every button works independently. For example, select **TXT + CHAR** to download a transcript and send the character card, or select only **CHAT** to send chat history to a character already in SillyTavern.

- When both sends are selected, the card goes first. SillyTavern reuses an existing card with the same CrushOn ID.
- New chats use SillyTavern’s timestamp naming. Repeat sends use the embedded character, conversation and message IDs, so you can rename a chat in ST.
- Direct sends expand `{{user}}` and `{{char}}` in messages and swipes using your ST persona (fallback: `User`) and card name. Local JSONL keeps the original text.
- Memories are not sent; they stay file-only.

It uses SillyTavern's HTTP API through your userscript manager (tested design: Violentmonkey), so it needs cross-site request permission (`GM_xmlhttpRequest` or `GM.xmlHttpRequest`) and works wherever you can open SillyTavern's address from the same browser. SillyTavern with basic auth or user accounts is not supported yet.

### Sync with CHAT

CHAT works independently of any extension or server plugin. Back up your ST chats and close the affected conversations in **every ST tab** before applying changes. Leave the ST server running.

1. Enable **CHAT** and choose ONE, ALL or Master export as usual.
2. Click **⚙ → Debug → Preview ST changes** to check ONE, ALL or the current selection once. Use **Preview ST master export** for all chats. Local downloads still run. Preview skips both ST card uploads and chat writes, so a new character needs an existing ST card for a full preview.
3. To apply, press **Send these to ST now** in the preview's result window (or **Debug → Send last preview to ST** later). It sends the files the preview already read, so CrushOn is not read again; ST is read again before anything is written, and the CHAR and CHAT switches apply as they are at that moment. The waiting preview is dropped by the next preview or send, a changed ST connection, or a reload. You can also run your normal export instead. **↓ is always a normal export**, not a preview. The first change to an existing chat asks once for the batch. Cancel skips updates to existing chats. New cards and independent new chats can still be added.

| What the exporter finds | Result |
| --- | --- |
| Same messages | Skip the chat |
| Only CrushOn continued | Append to the same file, retaining its original messages, swipes, links, notes and book bindings |
| ST continued, or the active messages differ after a shared message | Create a separate CrushOn chat and link it from the last shared message |
| An existing branch already matches more of the conversation | Use that branch for subsequent updates |
| Incomplete history, unverifiable endpoint or ambiguous match | Report the problem and leave that chat alone |

The new branch starts with the exported CrushOn messages. The exporter leaves the original MemoryBooks and lorebooks in place. It does not copy or roll back books for the child. Installed ST extensions may act when you open the branch. New inactive swipes on already synced messages are not merged. Keep persona names and the Skip “continue” option consistent to avoid apparent differences.

**Partial cards.** When a character's creator hid its definition, the card holds only the description and greeting (no personality, scenario or example dialogue). Preview lists such cards; a real send asks first: **Send anyway**, **Skip these**, or **Cancel send** (nothing is changed in ST). A partial card that ST already has is not asked about. Private characters that belong to someone else are never exported.

**Matching notes.** Blank lines or spaces around a message and Windows vs Mac line endings are not treated as edits; a line break inside a message still is. Chats saved with a different **Skip "continue" messages** setting still match unless "continue" messages actually make them differ, and then the error names the setting to change. A branch whose own path CrushOn returned whole is sent even if CrushOn left out messages elsewhere in that chat. Older exports without message IDs no longer block a character: one whose source URL names a different chat is ignored, and when one may be the same chat, the send asks once whether to create new copies or skip those chats. When several ST chats each hold the whole CrushOn chat and continue in ST only, the new branch links from the first instead of stopping. In a preview, chats for a card that would be added show as created. A message where ST shows a different swipe still matches when CrushOn's text is one of its swipes.

**Long chats over CrushOn's history limit.** When CrushOn returns only the newer part of a chat, the send looks for an ST copy of that chat holding the message the capture starts after. If one exists, the older part comes from that copy and the report says which file it used; nothing past the limit is requested from CrushOn. With no such copy, the chat is not sent. ST copies saved before v3.1.0 match when their own path was whole, and an incomplete older copy that starts partway through a chat is left alone (and named in the report) when a whole copy is there to match.

**One ST card for two CrushOn characters.** To keep another CrushOn character's chats on an existing ST card, add its CrushOn ID to that card's `extensions.crushon.merged_ids` list. The send then files those chats under that card and treats the other character's card as already in ST.

If preview proposes a new branch, check the comparison below it. It lists how many conversation messages matched each ST chat and why matching stopped. A new branch number is a free filename, not the incoming branch ID. “Recorded finished branch link” only marks an existing link as complete; it does not change the conversation.

After `/persona-sync`, preview before applying changes. User names and avatars do not have to match. If the source contains `{{user}}`, an old name can match at those positions only. The rest of the text must match exactly, and repeated slots must use the same name within a message. Ambiguous cases, such as an unknown multi-word name at the very end of a single-slot template, still count as differences. Appends preserve existing text and optional card greetings.

For a text mismatch, preview shows the first differing position, lengths and clues such as whitespace or a matching swipe. **Debug → Inspect text differences (private)** shows short excerpts from up to 20 mismatches. These stay in memory until cleared, the next preview or a reload. Review them before sharing.

Hiding or unhiding a message in ST does not change its author. If the original CrushOn roles and the speaker flags match, sync can still recognize the message. Appending preserves ST's existing visibility settings.

Only complete message-tree captures can be sent. Local downloads remain available for partial captures. Older exports without identifying metadata may be impossible to recognize. A renamed chat with intact IDs can still match. The exporter cannot reconstruct edits or deletions made before it had a record of them.

ST saves a whole chat at a time. The script rereads it before changing it and verifies the saved result. A simultaneous save can still overwrite work. There is no automatic undo. If the child saved but linking failed, retry the same export with the chats closed to repair the link. Once the link is in place, the branch no longer depends on the original chat. If the original was renamed, deleted or edited before the link could be repaired, the export reports a warning, adds no link and still updates the branch.

## Settings and memories

**Include branches** and **Keep regenerations** are independent. Regenerations are off by default. Turn them on to include older alternate replies as SillyTavern swipes in JSONL. An alternate reply can also be a branch if the chat continued from it.

**Skip “continue” messages** and **Restore missing pictures** are on by default. The image fix uses the original image when CrushOn's image proxy fails and the original is still available.

On a memory page, **↓** exports that memory. On your account page, **↓** exports all your memories as a ZIP. You can also use **⚙ → Memories only**. Master export includes memories by default, controlled by **Include memories in Master export**. CrushOn stores up to 100 messages per memory, even when its list shows a higher count.

## Troubleshooting and privacy

Check the export's source and coverage if messages are missing. The exporter uses CrushOn's history when available. **ONE** with branches off can fall back to the messages rendered on the page, which may be partial. Deleted messages and hidden profile fields are only exportable if CrushOn returns them to your session.

If speakers are mislabeled, use **⚙ → Debug → Calibrate speakers**. Debug dumps can contain full conversations or character data. Exports are saved locally and may contain private information.

Master export covers your Recent list and skips group chats. Use a desktop browser for large archives. Bulk exports run requests sequentially, and you can stop and keep what was collected.

## Credits

An unofficial fork of [CookieLoverAnon's CrushOnAI Chat Exporter](https://github.com/CookieLoverAnon/CrushOnAI-Chat-Exporter). Retain the original attribution when redistributing modifications.
