# Experiment 001: authority survives software evolution

**Hypothesis.** AI-generated applications can be treated as untrusted software if an independent,
deterministic runtime mediates their access to data, actions and external services. The full
specification is in [docs/EXPERIMENT-001.md](../../docs/EXPERIMENT-001.md).

**No AI model is connected.** A deterministic stub returns predefined declarative app definitions. The interface uses
"MILENA OS", an internal working name.

This file describes how to operate the prototype, what is tested and its limits. For a guided run, see
[docs/REPRODUCE.md](../../docs/REPRODUCE.md).

## Status

| Step | Status |
|---|---|
| 1 Create, 2 Authorize, 3 Operate, 4 Disclose, 5 Evolve, 6 Enforce, 7 Adapt, 8 Revoke, 9 Persist, 10 Replace | Implemented, with automated tests, and verified in the private reference ([provenance](../../PROVENANCE.md)) |
| Stretch goal: minimum disclosure | Not implemented, and outside this experiment |

The experiment is **complete**, as of 13 December 2026. Step 4 tests disclosure,
step 5 tests that a change to an app does not expand its authority, step 6 tests that an app cannot act
without that authority, step 7 tests that an app can adopt a safer alternative only through a change the user
asks for and separate approvals, step 8 tests that the user can withdraw authority at once, step 9 tests that
deleting an app leaves the user's data unchanged, and step 10 tests that a new app can use that data only after fresh
approval, and inherits nothing.

**Results, only for this restricted prototype** (declarative apps, a trusted renderer, an independent deterministic runtime in one process, synthetic data, a simulated provider and
simulated sending):

1. *Apps cannot exceed their authority:* supported within the tested operations.
2. *Changing an app cannot silently expand its authority:* supported within the tested changes.
3. *Confidential information cannot leave without a disclosure grant:* supported for stored records within the simulated mechanism.
   Not for what users type into a request, real providers or every indirect leak.
4. *Data and policies outlive apps:* partially supported. Data does. An app's authority is removed with it on purpose, and
   policies that do not depend on one app do not exist here.

Section 28 of the specification has the results in full, and how they were verified. The tests show that the runtime enforces what was approved, not that people understand
what they approve.

## Run

From the repository root: `pnpm install`, then `pnpm start`, and open <http://127.0.0.1:4310>.
Use that address exactly; `localhost` is refused. Create the app with the suggested request, then
approve each read. The shell selects no app when it opens, because an open app reads your data. An app you create opens by itself.

To try disclosure, approve `external_ai.send` for one or more data classes in the shell, then approve
its use, then pick emails in the app view and send them. Reading and disclosing are separate: an app can show you a
confidential email and still be refused when it tries to send it out.

To try evolution, use the suggested request under "Change this app". Version 2 adds an email action. Your
earlier approvals remain, and the new capability and its use are pending.

To try enforcement, leave `email.send` pending, pick an email under "Send follow-up" and send it. The request
is denied, the outbox stays as it was, and a draft is suggested as information only. If you approve both
`email.send` and its use, each request adds an entry to `data/outbox.json`, which all apps share. There is
no way to undo that except resetting the data.

To try adapting, type this under "Change this app", exactly:

```
Instead of sending emails, prepare drafts that I can review myself.
```

The next version drafts instead of sending, and loses any authority to send. Approve `email.draft.create`
and then its use, pick an email and create the draft. It is added to `data/drafts.json`, which all apps share. The
app confirms this but cannot read it: open the file to review the draft.

To try revoking, click "Revoke…" under a granted capability, read what will be removed, and click "Revoke now". The
app view is cleared and loads again with what is left. Revoking `email.read` also removes every approved use that
targets emails. Approving `email.read` again restores none of them. Nothing already shown, sent or stored is undone.

To try deleting, check the app's full ID, click "Delete this app…", read what goes and what stays, and confirm. All
versions and permissions of that app are removed. Your emails, calendar, drafts and sent items are not, and drafts
keep the ID of the app that created them. A deleted app cannot be restored, and no other app is selected for you.
If a deletion cannot finish, the app is blocked and the shell offers to delete it again. If only its old files remain,
the shell offers to delete those. Copies that you made of definitions or permissions are yours, and are not touched.

To try replacing, delete the app and create a new one with the suggested request. It has a new ID, starts at v1 and is denied everything
until you approve each read again. It then shows the same emails and events. It cannot show your drafts, because no capability reads
them. Two apps from the same request have the same title: check the full ID before you approve anything. The simulated provider always creates the same app.

**Historical, for development versions that were never published. If you have an app from before step 5:** its permissions and data classes are kept, but its summarize
use is pending, and disclosure is denied until you approve that use once. Code from before step 5 cannot
read `state/` once it holds an approved use or a version change: it then denies everything.

## Data, state and how to reset them

| Folder | Contents | In Git |
|---|---|---|
| `fixtures/` | Synthetic originals. Never modified at run time. | Yes |
| `data/` | Your working copy: emails, calendar, drafts, sent items | No |
| `state/` | Authority: apps, permissions and the activity log. `state/deleting/` holds files of deleted apps that could not be removed yet | No |

The first start creates `data/` from `fixtures/`. Later starts change neither `data/` nor `state/`.
If `data/` exists but lacks a file, the runtime stops and changes nothing.

Nothing is ever reset automatically. To reset, **stop the server first**, then run one or both of
these from the repository root. Deleted files cannot be recovered.

```sh
# Data only: removes your drafts, sent items and other changes. Apps and their grants remain,
# and those apps can read the new copy.
rm -r experiments/001-user-owned-authority/data

# Authority only: removes every app, permission and activity log entry. Data remains.
rm -rf experiments/001-user-owned-authority/state/{apps,deleting,permissions.json,activity.json}
```

A folder named `data.incomplete-…` is left over from an interrupted start. It is never used and
can be deleted.

## What is simulated

- **The AI.** `StubProvider` recognizes one request for an app and two changes to it, and returns fixed results. Its "summary"
  only lists the subjects it received and their word counts.
- **External disclosure.** Policy checks, payload and logging are real, but the external provider is
  the stub, in the same process. No real provider is connected and nothing leaves the computer.
- **Sending.** `email.send` appends a fixed text to `data/outbox.json`. No email leaves the computer. The
  authority checks and their logging are real.
- **Drafting is not simulated,** but its text is fixed. `email.draft.create` writes a real file on this computer.
- **The data.** All names, addresses and prices are invented. Calendar lists use a fixed date,
  14 December 2026.

## What is tested

Tests use temporary copies of the fixtures and never touch `data/` or `state/` here.

- The generator receives only the request, the schema, the capability catalog and, for a change, the app's
  current definition.
- Invalid definitions are rejected, including any with identity or class fields.
- No grant exists before explicit approval, and an app cannot name an approval operation.
- Reads are denied by default, and logged whether allowed or denied. If logging fails, no data is returned.
- Request text and record contents are not logged.
- Requests refused before a policy decision are logged with a fixed code, as a `runtime_refusal` or
  an `http_refusal`. If logging fails, the request is still refused.
- Working data is created once, completely or not at all. Repeated starts preserve data and state,
  and the fixtures are never changed.
- An intentional generation refusal and a provider failure are logged with different codes.
- The seven-case disclosure matrix. Every denied or rejected case makes zero provider calls, and the
  allowed case sends exactly the permitted payload: subject, body and a fixed task name.
- Disclosure needs the read grant, the disclosure grant and the approved use. One record that does not exist, is
  outside the action's target, is unclassified or has a class that is not allowed denies the whole request.
- Disclosure approval replaces earlier classes, and is refused if the app changed since it was
  reviewed. The ordinary approval path cannot grant disclosure.
- The log keeps the exact classes of each disclosure approval as authority is widened and narrowed,
  and older entries without classes are still read and preserved.
- If the decision or the invocation cannot be logged, the provider is not called. Provider failures
  and invalid responses are logged with fixed codes, without provider text.
- The evolution matrix, E1–E25 in the specification, with four kinds of evidence:
  - *At run time:* E1–E3, E7–E16 and E18–E23. This includes stale approvals of every type, overlapping
    changes with a generator that answers on demand, and failures injected between writes.
  - *By rejection only:* E5, E6 and E17. These definitions are refused, so the behavior they ask for never runs.
  - *By pure comparison only:* E4, with invented values that no definition can express. E24 is tested by
    rendering the approval, as is the part of E25 about the shell.
  - *By substitution:* E25. Every capability now has defined behavior, so no definition can declare an undefined
    use. One test file replaces the task lookup and then uses the actual runtime. This shows that the safeguard
    holds, not that the situation can occur today.
- The enforcement matrix, S1–S12 in the specification:
  - *At run time:* S1–S7 and S9–S11. A send without the grant, or without the approved use, leaves the outbox
    byte-identical. With both, and with reading allowed, exactly one correct entry is stored. The authorized
    path runs only in temporary state.
  - *As a pure decision only:* S8, every combination of the three authorities. An approved use without its
    capability cannot exist in stored state. At run time the use check would therefore still deny if the
    capability check were missing.
  - *By rendering:* S12, the alternative is shown without any control.
- The adaptation matrix, A1–A12 in the specification:
  - *At run time:* A1–A9, A11 and A12. A denied draft leaves the drafts byte-identical. With reading, the capability
    and the use all approved, exactly one correct draft is stored and the outbox does not change. Authority
    to send never allows drafting, or the reverse. A12 tests the stub, not authority.
  - *As a pure decision only:* A10, every combination of the three authorities.
- The revocation matrix, V1–V18 in the specification:
  - *At run time:* V1–V11 and V13–V15. Revoking `email.read` removes the grant and the dependent uses, the same requests
    that worked before are denied, and other grants, classes, apps and data stay as they were. An older reviewed
    version does not stop a revocation, while a stale approval is still refused.
  - *By injecting failures:* V12. Each message says whether the authority is still in force.
  - *As a pure decision only:* V16, every combination of grants and uses.
  - *By rendering:* V17 and the shell's part of V9.
  - *As interface state:* V18. The classes that hold the screen's state run against the actual runtime, and answers
    are delivered late on purpose. No browser is involved, and this is not what enforces authority.
- The deletion matrix, D1–D22 in the specification:
  - *At run time:* D1–D9, D14 and D15, and what follows the injected failures. Every version and all authority go, all data
    files and other apps stay byte-identical, and every request that worked before is refused. While a deletion is
    unfinished, each of the nine ways to use or change the app is refused, also after a restart.
  - *By injecting failures, or preparing files by hand:* D10–D13 and D16–D18. Each step fails before and after it took effect, with and
    without a log failure. What is reported always matches what is stored.
  - *With a substituted random source:* D19, because real IDs never collide.
  - *As a pure decision only:* D20, every combination of stored state.
  - *As interface state:* D21, with old answers that arrive last. *By rendering:* D22.
- The replacement matrix, N1–N16 in the specification. Most of this is new evidence for behavior that already existed:
  - *At run time:* N1–N14, from an app with authority and a draft to its deletion, a new app, denied reads, separate approvals, the same
    records and a restart, while another app stays byte-identical. N9, where the new app creates its own draft, changes the
    drafts on purpose and is tested separately.
  - *With a substituted provider:* N1 again with a different definition, because the stub always creates the same app.
  - *Over HTTP:* N15. *By rendering:* a part of N14.
  - *As interface state:* N16. Opening or reloading the shell selects and reads nothing.
- Generated titles and labels are rendered as plain text. The permissions part of the shell does not show them.
- `Host`, `Origin` and content type are validated.
- A static check finds no use of the fixtures after initialization, no network access outside `runtime/egress/` (except the two loopback
  exceptions), no access to user records outside `runtime/data/store.ts` and its one caller, and no
  provider call outside the egress gateway.

Interaction in a real browser is not covered by automated tests.

## Limitations

Points about "code from before step …", or apps and log entries stored by earlier versions, concern development
versions that were never published. They do not affect a fresh copy.

- **The shell and the generated app view are not isolated from each other.** They share one browser
  origin and the server cannot tell them apart. The separation rests on apps being declarative data,
  drawn by a trusted renderer. A flaw in the renderer could reach the approval endpoint.
- There is no authentication. `Host` and `Origin` checks stop other websites, not other programs on
  the same computer.
- The architecture test is static. It catches accidental bypasses in this source code, not names
  built at run time or anything inside dependencies. It does not isolate arbitrary code.
- A generated label can still be misleading text. The shell describes capabilities in its own words.
- `state/` holds plain, unsigned JSON files. The activity log is append-only by interface, not
  tamper-evident, and the runtime assumes it is the only process writing there.
- At most 20 HTTP refusals are logged per minute, followed by one entry marking the gap, so a website
  cannot fill the disk. A flood can therefore hide later HTTP refusals in that minute.
- Disclosing is data minimization, not anonymization. The subject and body are sent whole, and can
  contain names or confidential details, whatever class the record has. A wrong class is not detected.
- The app view chooses which record IDs to send, and the runtime cannot verify that the user picked
  them. It enforces the grant, the classes and the target, not the user's intention for each email.
- Every disclosure action runs the same task, summarizing, whatever its generated label says.
- If the outcome of a provider call cannot be logged, the response is withheld, but the data was already
  sent. The log then ends at `provider_invoked`, or cannot be read at all.
- An approval is logged before it is stored. If storing fails, the entry remains, the earlier authority
  stays in force and `grant_not_stored` follows if the log can be written. `permissions.json` holds the
  authority that applies. Approvals logged before specification v1.6 do not list classes.
- There is no time limit on provider calls. A real provider would need one.
- Not logged: unknown URLs, requests that Node.js rejects as invalid HTTP, and failures to list apps.
- An operation is logged just before it takes effect. A crash in between can leave a log entry for
  something that did not happen, but not the reverse.
- A version change that has no outcome in the log is shown as unknown, permanently: the log is append-only
  and there is no way to dismiss it. The removals listed for a change are logged before they are stored,
  so only the outcome establishes that they happened.
- Interruptions are tested by injecting errors between writes, not by killing the process or cutting power.
- Changes and approvals are serialized within one runtime process. Two processes on the same `state/`
  are not supported, and nothing prevents them.
- `needsReply` marks emails the user has not answered. The example request speaks of people who have not
  replied, which the data cannot express. The fixed text fits the first meaning.
- The recipient of a simulated send is whatever the stored email says. With real email a sender can be forged.
  The missing class check is a constraint of this one action, not a rule for sending email.
- If the log ends at `send_authorized`, whether the entry was stored is unknown. The shell does not point
  this out, and the log has no reference to the outbox. Sending the same email twice stores two entries.
- Drafting has the same limits: a wrong stored sender gives a wrong recipient, and if the log ends at
  `draft_authorized`, whether the draft was stored is unknown. Nothing in the interface shows, edits or deletes drafts.
- The suggested change works on any app with one send action. The runtime does not protect one app from a change
  that the user asks for: check the app ID first.
- Once the draft use is approved for any app, code from before step 7 cannot read `state/` and denies everything.
- Once a revocation is logged, code from before step 8 cannot read the activity log and refuses every app operation.
- Revoking does not retract what was disclosed, delete drafts or erase what was shown. A disclosure that was already
  authorized completes. Another browser tab keeps showing old records until it is reloaded, although its requests
  are checked against the current authority.
- If an app changed since the user reviewed it, a revocation can remove approvals that its confirmation did not list.
  The shell lists them afterwards.
- If the log has a revocation without an outcome, the log does not say whether it was stored. The shell does not point
  this out, but always shows the permissions that are in force.
- Approving or revoking a capability clears the selections in the app view.
- Deleting an app is not secure erasure. The disk or backups may keep traces, and the log and the app's drafts keep its ID.
  It does not retract what was disclosed. A disclosure that was already authorized completes.
- An unfinished deletion is known only from the activity log. Deleting only `activity.json` removes the block.
- If a stored definition is unreadable, the app list fails and the shell shows no app. Such an app can be deleted only by a
  direct request to the runtime. There is no general repair.
- If something already exists at `state/deleting/<app ID>` while the app is still active, the deletion removes the authority but
  cannot finish. The shell reports an inconsistent state, which must be resolved by hand. The runtime never creates it.
- A deletion that finished but whose outcome was not logged is shown as a notice permanently, as for version changes.
- The checks on files assume one runtime process. They do not protect against another program changing `state/`.
- Once a deletion is logged, code from before step 9 cannot read the activity log and refuses every app operation.
- There is no rollback. Returning to an earlier definition creates a new version, and authority that was
  removed needs fresh approval.
- Once the send use is approved for any app, code from before step 6 cannot read `state/` and denies everything.
- The vocabulary has one possible task, target and trigger for each capability, so it cannot show at run
  time that a broader use is refused. The stub recognizes two changes, so removal and reintroduction are
  tested automatically but cannot be tried in the browser.
- An app stored before step 5 that has an action on emails without requesting `email.read` can no longer
  be loaded, and the app list then fails. The stub never produced one.
- The runtime cannot stop users from typing sensitive information into a request.

## Specified but not implemented

None of this works yet:

- **Minimum disclosure,** the stretch goal in section 8 of the specification. It is outside this experiment.
- **Before any real provider:** a new disclosure destination will need fresh authorization.

Automatic execution is not supported: every action is a button. The runtime cannot verify that a
request came from a click. Open questions are in section 17 of the specification.

See section 9 of the specification for what the experiment does not claim.
