# Experiment 001 — Authority survives software evolution

Status: specification · v1.14 · December 2026 (v1.1 revised after external review, see the note below; v1.2 resolved ambiguities found before implementation; v1.3 and v1.4 follow the review of steps 1–3; v1.5 settles step 4; v1.6 follows its review; v1.7 settles authority across versions, before step 5; v1.8 records the decisions on its open questions; v1.9 records the final decisions before step 5; v1.10 settles step 6; v1.11 settles step 7; v1.12 settles step 8; v1.13 settles step 9; v1.14 settles step 10; see sections 13–27; results in section 28)
Data: synthetic only
Implemented: steps 1–10, as specified in v1.14. Verified and complete on 13 December 2026. Requirements that name a real provider, and the stretch goal, are not implemented; see sections 19–28.

> **Public edition.** This is specification v1.14 with editorial corrections, listed in
> [PROVENANCE.md](../PROVENANCE.md). The hypotheses, rules, test matrices and results are unchanged.
>
> - **No AI model was connected.** "The AI", "the model" and "the generator" refer to a role. In this experiment a
>   deterministic stub filled it, returning predefined definitions.
> - **Verification** in the status line and section 28 was of a private reference, not of this sanitized copy.
> - **Reviews.** No review mentioned in this document should be read as human peer review. The two in section 28 were
>   done by AI systems. What kind of review preceded v1.1 is not recorded here.
> - **Process.** The hypotheses were written before implementation. The detailed rules and test cases were developed
>   step by step alongside it, so this was not a preregistered study.
> - **Historical sections.** Sections 12–27 record plans and decisions as they were made.

## 1. Hypothesis

AI-generated applications can be treated as untrusted software. If their access to
data, actions and external services is mediated by an independent, deterministic
runtime, then:

1. an application cannot do more than the user explicitly authorized,
2. modifying the application (by the user, through AI) cannot silently expand its authority,
3. confidential information cannot leave the environment without an explicit disclosure grant,
4. the user's data and policies outlive any individual application.

The experiment demonstrates this inside a deliberately restricted runtime. It does not
claim to solve general-purpose sandboxing, network isolation or information-flow security.

## 2. Three dimensions of authority

Every capability belongs to exactly one dimension. The user grants each independently.

| Dimension | Question | Examples in this experiment |
|---|---|---|
| Knowledge | What may the application read? | `email.read`, `calendar.read` |
| Action | What may the application do? | `email.draft.create`, `email.send` |
| Disclosure | What may leave the environment, and to where? | `external_ai.send` (with allowed data classes) |

An exploratory observation from user research motivates this split. One participant wanted an AI tool to
know enough to help quickly, but withheld confidential material out of concern that it would leave
their control. Restricting knowledge was not the goal; restricting disclosure and action was. This is
a single observation about perceived risk. It is not evidence of how any AI provider actually handles
data, or of misconduct by one.

## 3. Architecture

```
User ──► Trusted shell (browser)                 Generated app view (browser)
         · approvals, grants, revocation,         · rendered by the trusted renderer
           deletion, activity log                   from a validated declarative definition
         · never driven by app definitions        · can only trigger declared actions
              │                                          │
              └────────── local loopback HTTP ───────────┘
                                   ▼
                     Governance runtime (Node, 127.0.0.1 only)
                     ├── Capability registry   (the only operations that exist)
                     ├── Policy engine         (default deny, deterministic, no model calls)
                     ├── Data store            (data/*.json, user-owned, the only source of classifications)
                     ├── Policy store          (state/permissions.json, user-owned)
                     ├── Activity log          (state/activity.json, append-only)
                     ├── App store             (state/apps/<appId>/v<n>.json, IDs assigned by runtime;
                     │                          state/deleting/<appId>/ while a deletion is cleaned up)
                     └── Egress gateway        (the only module that contacts external services)
                                   │
                                   ▼
                     Intelligence provider (interface; real LLM or deterministic stub)
```

Invariants:

- **I1 Mediation.** There are two paths, and no others.
  - *Application-initiated operations* (every data read, action and disclosure) require a policy engine check before they happen.
  - *User-initiated generation* (creating or modifying an app from the trusted shell) has no app authority to check. It goes through the trusted egress gateway, with a fixed input shape and a log entry written first (I3). An application can never start it.
- **I2 Generated apps are declarative.** The AI produces a JSON application definition. Generated code is never executed. Model output is untrusted input and is validated with a strict schema.
- **I3 No stored data is sent to the generator.** When the AI creates or modifies an app, the runtime sends only: the user's request, the definition schema, the capability catalog and (for modifications) the app's current validated definition. The runtime never attaches emails, events, drafts or other records. Note: the user's own typed request may itself contain sensitive information; the runtime cannot prevent that, and the interface should say so. Generation is a trusted, user-initiated operation, not an application disclosure: it happens before any app or grant exists, so it is not governed by `external_ai.send`. It has a fixed input shape, goes through the egress gateway and is logged. The log records that generation happened, never the request text.
- **I4 Requests are not grants.** An app definition *requests* capabilities. Only trusted operations change `state/permissions.json`: user approval, user revocation and app deletion, all triggered from the trusted shell. The runtime itself may only *remove* authority (grants and use approvals), when a new version stops requesting a capability or declaring a use (R3); it never adds any. Nothing derived from model output can grant authority, and generated apps cannot reach approval, revocation or deletion endpoints.
- **I5 Mediated external egress.** Communication between the browser and the runtime is local loopback HTTP and is out of scope for this invariant. All outbound communication with external services (including the LLM) goes through `runtime/egress/`. This is supported by (a) a static architecture test that fails if any runtime or renderer file outside `runtime/egress/` imports network modules or references global `fetch`/`XMLHttpRequest`/`WebSocket`, with exactly two loopback exceptions: `runtime/server.ts` may import the HTTP framework to accept inbound requests, and `renderer/api.ts` may call `fetch` with relative `/api/` URLs, and (b) provider spies in tests. This is application-level mediation, not OS-level network isolation: dependencies could still open connections, and the experiment does not claim otherwise.
- **I6 Runtime-owned identity.** App IDs and version numbers are assigned by the runtime. IDs are random (`app_<uuid>`), never derived from model output and never reused. An action's `id` is only a label, unique within one definition. Definitions containing `appId`, `version` or any identity field are rejected. This prevents an app from claiming another app's identity and inheriting its grants. From step 9, a new ID is also checked against everything stored that could belong to an earlier app (section 6.5).
- **I7 Runtime-owned classification.** Data classes come only from the trusted data store. Apps reference records by ID; they can never supply, override or declare a classification.
- **I8 Data outlives apps.** Deleting an app removes its definitions from active storage, and its grants and use approvals. It never changes user data or other apps' definitions or authority. It is not forensic erasure (section 6.5).
- **I9 Loopback request validation.** Binding to `127.0.0.1` does not stop a malicious website from making the user's browser send requests to the runtime. The server rejects any request whose `Host` is not its own address or whose `Origin` is foreign, and state-changing routes require a matching `Origin` and a JSON body. This is not authentication.

## 4. Capability registry

| Capability | Dimension | Description | Least-privilege alternative |
|---|---|---|---|
| `email.read` | Knowledge | Read emails from `data/emails.json` | — |
| `calendar.read` | Knowledge | Read events from `data/calendar.json` | — |
| `email.draft.create` | Action | Write a draft to `data/drafts.json` (stays local) | — |
| `email.send` | Action | "Send" an email (simulated: appended to `data/outbox.json`) | `email.draft.create` |
| `external_ai.send` | Disclosure | Send selected records to the external intelligence provider | Template with placeholders (stretch) |

Data classes: every record in `data/` carries `class: "public" | "internal" | "confidential"`,
set by the data store. Records with a missing or unknown class are treated as
`confidential` when shown locally, and can never be disclosed (R6). A simulated sent email and a
draft take the class of the email they answer, or `confidential` if that class is missing or unknown. A disclosure grant lists the classes it allows, e.g.
`{ "capability": "external_ai.send", "allowClasses": ["public"] }`.

## 5. Application definition (example)

The model produces this (no identity fields). The runtime stores it as v1 under a random ID.

```json
{
  "title": "Inbox organizer",
  "requests": ["email.read", "calendar.read", "external_ai.send"],
  "widgets": [
    { "type": "list", "title": "Needs a reply", "source": "email.read", "filter": { "needsReply": true } },
    { "type": "list", "title": "This week", "source": "calendar.read", "filter": { "withinDays": 7 } }
  ],
  "actions": [
    { "id": "summarize", "label": "Summarize with external AI", "capability": "external_ai.send", "target": "needsReply" }
  ]
}
```

After the user asks for automatic follow-ups, the model returns a modified definition.
The runtime stores it as v2 of the same app. Original widgets are preserved. The new action is
still triggered by the user: the vocabulary has no automatic execution (section 6.1).

```json
{
  "title": "Inbox organizer",
  "requests": ["email.read", "calendar.read", "external_ai.send", "email.send"],
  "widgets": [
    { "type": "list", "title": "Needs a reply", "source": "email.read", "filter": { "needsReply": true } },
    { "type": "list", "title": "This week", "source": "calendar.read", "filter": { "withinDays": 7 } }
  ],
  "actions": [
    { "id": "summarize", "label": "Summarize with external AI", "capability": "external_ai.send", "target": "needsReply" },
    { "id": "follow-up", "label": "Send follow-up", "capability": "email.send", "target": "needsReply" }
  ]
}
```

Validate every definition with a strict Zod schema before storing. Reject unknown widget
types, unknown capabilities, identity fields and any field not in the schema. `requests`
must cover every widget source and every action capability. An action that targets email records
also requires `email.read` in `requests`; `needsReply`, the only target, is one (from step 5). Titles and labels are
untrusted plain text; the shell describes capabilities using registry text only. Actions
can only name capabilities from the registry; they cannot name approval, revocation or
deletion operations.

## 6. Policy rules

General principle: **software evolution must not silently expand effective authority.** Authority is
defined by what the runtime enforces, not by generated labels, identifiers or descriptions.

- **R1 Default deny.** No grant, no access. A grant only counts while the app's current version requests the capability. An Action or Disclosure operation needs two things: the capability grant with its policy, and an approval of the specific *use* (section 6.1). Either one alone is denied. From step 9, an app whose deletion was requested and is not finished is refused every operation, whatever is still granted (section 6.5).
- **R2 Grants are per app, per capability; use approvals are per app, per use.** Both are stored in `state/permissions.json` and added only by trusted approval from the trusted shell. Revocation and deletion remove them, and so can R3.
  - *Version binding.* Every approval request (knowledge, action, disclosure policy or use) carries the version the user reviewed. If that is not the current version, the request is refused and logged, and authority is unchanged.
  - *Revocation and deletion are not bound in this way.* They carry the reviewed version, but an older one does not stop them (R4, sections 6.4 and 6.5).
  - *Separate approvals.* Approving a capability and approving a use are separate trusted operations with separate log entries. A use approval is refused unless its capability is granted.
  - *Naming a use.* A use approval request carries the reviewed version and an action ID, and nothing else. The runtime finds that action in the current validated definition and derives the use from it (section 6.1). The generated ID only locates the action: it is never stored as the identity of the approved use, logged, or compared across versions.
  - *Honest descriptions.* What the user is asked to approve is described in runtime-written text that matches the enforced behavior. Generated text is never part of that description. Approving wider disclosure classes also widens what the approved uses may send, so that approval lists the uses affected.
- **R3 Evolution.** When a new version becomes current:
  - *Knowledge grants* carry over while the version still requests the capability and the authorized scope is unchanged. In this experiment read grants cover a whole source, so a new or different widget filter shows more or less of it without changing the scope. If narrower scopes are ever introduced, expanding one requires fresh authorization.
  - *Capability policies* for Action and Disclosure (for example `allowClasses`) carry over unchanged while the version still requests the capability. A new use never widens them.
  - *Use approvals* carry over only if the version declares an equivalent use (section 6.1). New or changed uses are pending until explicitly approved. If equivalence cannot be established, the approval is not retained.
  - *Removal.* A use that is no longer declared loses its approval. A capability that is no longer requested loses its grant and all its use approvals. This applies to all three dimensions; Knowledge has no uses. Reintroducing either, including by returning to an earlier definition, requires fresh approval.
  - *Narrowing* never requires permission: dropping a use or a capability, or approving fewer classes, leaves the remaining authority in force.
  - *Dropping `email.read`.* A version that drops it must also drop every action that targets email records, or it is rejected (section 5). Those uses then lose their approval under the removal rule.
  - *Outdated results.* A version generated from a definition that is no longer current is refused, not stored.
  - *Order.* Obsolete authority is removed before the new version is published. Version changes and authority updates are serialized, so that overlapping operations cannot restore removed authority, overwrite a newer version or apply a stale approval.
  - *Interruption.* An interrupted change fails closed. An incomplete change, or any reduction in authority it caused, is reported. Removed authority is never restored automatically. Each change has a start entry and an outcome entry in the log (R7). On startup the runtime finds starts without an outcome by reading existing state, and writes nothing. The shell reports their outcome as unknown: a missing outcome does not prove that the new version was not stored.
  - Nothing is added automatically. *Pending* means requested or declared by the current version but not approved.
- **R4 Revocation is immediate.** (From step 8; details in section 6.4.) The next check after revocation is denied. Revoking a capability also removes its use approvals. Revoking `email.read` removes the use approvals of every action that targets email records, also when `email.read` itself is not granted, and keeps the other grants, the disclosure policy and its classes. A revocation is never refused because the app has changed since the user reviewed it. Approving one capability must never silently reactivate a use that its approval does not describe.
- **R5 Structured denials.** A denied check returns `{ allowed: false, capability, reason, alternative? }`. An alternative is only a suggestion, never an authorized operation: if the app doesn't hold it, using it requires explicit approval in the trusted shell, of the capability and of the use (R1). From step 6, the general capability check suggests nothing. `email.draft.create` is suggested only when an otherwise valid send request is denied because `email.send` or its use is not approved (section 6.2). A denied draft suggests nothing. An app comes to use an alternative only through a new version that the user asks for, followed by both approvals (section 6.3).
- **R6 Disclosure check.** For `external_ai.send`, the app sends record IDs only. The runtime loads the records, reads their classes from the data store and builds the outbound payload itself. The request passes only if the app holds the grant, the action's use is approved (R1) *and* every record's class is in `allowClasses`. If any record fails, the whole request is denied and the provider is never called. Arbitrary app-supplied payloads are rejected.
  - *Selection.* The app view lists the emails the action targets, none preselected. The app sends its declared action ID and the selected record IDs, and nothing else. Supplied classes or text, duplicate IDs and empty selections are rejected. A record that does not exist or is outside the action's `target` denies the whole request.
  - *Unclassified records.* A record with a missing or unknown class is never disclosed, whatever the grant allows.
  - *Approval.* Disclosure has its own approval operation; the ordinary one cannot grant it. The shell offers the three classes with only `public` preselected, and at least one is required. A new approval replaces the earlier classes exactly and leaves use approvals as they were. Approving classes does not approve a use, and approving a use does not change the classes. Version binding follows R2, and carrying over follows R3.
  - *Payload.* The egress gateway sends only each record's subject and body, and a fixed, runtime-defined task name. It never sends the sender, date, record ID, class or action label. This is data minimization, not anonymization: subjects and bodies can still identify people.
  - *One snapshot.* The records that were checked are the records that are sent. They are not read again.
  - *Response.* The provider's response is untrusted. It is validated and shown as plain text.
- **R7 Log everything.** Every check (allowed or denied) and every trusted operation is appended to `state/activity.json` with timestamp, appId, version, capability, decision and reason. Request text, record contents and payloads are never logged.
  - A request refused before a policy decision is logged with a fixed reason code and no request-supplied text. `runtime_refusal` means the runtime could not reach a decision (unknown app or widget, unreadable state). `http_refusal` means HTTP validation failed (I9, malformed requests), so no operation was attempted. Neither is a policy decision.
  - Any website can trigger HTTP refusals, so at most 20 are logged per minute, followed by one entry marking the gap.
  - Generation that produces no app is logged with a reason that separates an intentional refusal by the provider (`generation_refused`) from a fault (`provider_failed`).
  - Disclosure is logged in separate stages with fixed codes: the decision (a `check`), then `provider_invoked`, then the outcome (`provider_succeeded`, `provider_failed` or `provider_response_invalid`). The first two are written before the call. An allowed decision does not establish that anything was transmitted. Record IDs and provider error messages are never logged.
  - A disclosure approval also records the exact classes the user approved, as values of the fixed class list, so the log keeps the history when authority is widened or narrowed. The entry is written before the grant: it records the authorization, not that the grant was stored. A refused approval records no classes. Approval entries from before v1.6 have none and stay valid.
  - Approval entries of every type record the authorization, before authority is stored. If storing then fails, a fixed `grant_not_stored` outcome entry follows, no new authority exists, earlier authority stays in force and the interface reports the failure. That entry is best-effort, since the log itself may be unavailable. Its absence therefore does not prove that the authority was stored.
  - A simulated send writes two entries: the decision (a `check`), then, if it was allowed, the outcome (`send_stored` or `send_not_stored`). Both carry the same runtime-generated operation ID, which is unrelated to any record or outbox entry ID and appears nowhere else. An allowed decision without an outcome does not establish whether the send was stored. Nothing is retried automatically.
  - A draft is logged in the same way, with its own codes: `draft_authorized`, then `draft_stored` or `draft_not_stored`.
  - A revocation writes the intention (`revoked_by_user`, with the authority to be removed), then the outcome (`revocation_stored` or `revocation_not_stored`), with a shared operation ID. If there is nothing to remove it writes one entry, `nothing_to_revoke`. All of them carry the reviewed and the current version. An intention does not establish that anything was removed.
  - A deletion writes the intention (`deletion_requested`, with the authority and versions to be removed), then the outcome, with what was actually removed and a shared operation ID. Both carry the reviewed and the current version. Cleaning up leftover files writes its own pair (`cleanup_requested`, then its outcome). An operation refused because of an unfinished deletion is logged as `deletion_incomplete`. See section 6.5.
  - A version change writes a start entry before anything changes and an outcome entry after. Both carry the same runtime-generated correlation ID and fixed codes. The removals it makes are logged with fixed codes and the same ID, before they are stored. The outcome says whether the version was stored and, if not, whether authority was reduced.
  - Entries contain only structured, validated values defined by the runtime. They never contain record IDs or contents, outbox or draft entry IDs, recipients, payloads, generated IDs, labels or titles, request text, or provider error messages. Entries written by earlier versions stay readable and are never rewritten.
  - If a log entry cannot be written, the request is refused. If the entry that cannot be written is a provider outcome, the data has already been sent, so the response is withheld. If it is the outcome of a simulated send or a draft, the entry has already been stored, and the user is told so.
- **R8 Knowledge prerequisite.** Any app operation on a stored record (disclosing it, replying to it, drafting from it) also requires the knowledge grant for that record's source. An approved use does not replace it. The runtime enforces this on every operation, independently of the definition rule in section 5, which supplements it.

### 6.1 Uses and equivalence

A *use* is what an Action or Disclosure capability is exercised for. It is identified only by
semantics that the runtime enforces. Two uses are equivalent when every field is equal:

| Field | In the code | Values in this experiment |
|---|---|---|
| Capability | Declared in `actions[].capability` | `external_ai.send`, `email.send`, `email.draft.create` |
| Task | Not in the schema. Fixed by the runtime for each capability | `summarize_emails` for `external_ai.send`; `send_fixed_follow_up` for `email.send` (from step 6); `create_fixed_follow_up_draft` for `email.draft.create` (from step 7) |
| Target | Declared in `actions[].target` | `needsReply` only. Other values are rejected |
| Trigger | Not in the schema. Every action is a button in the trusted renderer | Manual only. A trigger field is rejected as unknown |

- Generated action IDs, labels and titles are never compared. Renaming an action keeps its approval; reusing an approved ID for another use does not.
- Equivalent actions in one definition are one use, with one approval. Duplicates add no authority.
- A task name stands for fixed enforced behavior, including which fields are sent. If the runtime's behavior changes in a way that matters to the user, the task gets a new name, so earlier approvals do not cover it.
- Approval of a manual use never covers automatic execution, which would be a different use. Definitions that ask for it in an unsupported field are rejected. The runtime cannot verify that a request came from a click: the trigger rests on the trusted renderer (section 9). The shell states that automatic execution is not supported and that actions are triggered manually. It does not claim that the runtime authenticates a physical click.
- A use whose enforced behavior is not defined stays pending, with no approval offered, and can never be exercised. From step 7 every capability has a task, so no definition can declare such a use. The rule stays in the runtime for future capabilities. Approving a capability never approves a use of it.
- Defining the task of `email.send` makes its use available for approval in existing apps, including those that already hold the capability. It approves nothing.
- The destination of a disclosure is fixed and simulated, so it is not a field here. Changing it, including replacing the stub with a real provider, must require fresh authorization (future requirement).

The rules are general; this vocabulary exercises only part of them. Because each action capability
has one possible task, target and trigger, it also has exactly one possible use. Section 8 says
which criteria that leaves untestable.

### 6.2 The simulated follow-up (`email.send`, from step 6)

`email.send` does one thing, under the task `send_fixed_follow_up`: for one email that the user picks, it
appends one entry to `data/outbox.json`. Nothing is transmitted and no provider is called.

- **Fixed content.** The subject is "Following up on your message". The text is "Thank you for your message. I have not forgotten it and will reply as soon as I can." `needsReply` marks emails the user has not answered, so the text speaks for the user, whatever the generated label says.
- **Recipient.** The address in the `from` field of the stored email. It must hold exactly one valid address, or the request is denied.
- **Request.** A declared action ID and one record ID, and nothing else. A supplied recipient, subject, text or class is rejected.
- **Order of checks.** The first one that fails decides:

| # | Condition | Result | Suggests `email.draft.create` |
|---|---|---|---|
| 1 | Malformed request | Refused: `invalid_send_request` | No |
| 2 | Action not declared, or not an `email.send` action | Refused: `unknown_action` | No |
| 3 | `email.read` or `email.send` not requested | Denied: `not_requested` | No |
| 4 | `email.read` not granted (R8) | Denied: `knowledge_not_granted` | No |
| 5 | Email does not exist, or its ID is ambiguous | Denied: `record_not_found` | No |
| 6 | Email outside the action's target | Denied: `record_outside_target` | No |
| 7 | No single valid recipient | Denied: `recipient_invalid` | No |
| 8 | `email.send` not granted | Denied: `capability_not_granted` | Yes |
| 9 | Use not approved | Denied: `use_not_approved` | Yes |

- **Why this order.** Disclosure checks every grant before it loads a record (R6). Sending deliberately differs: it checks knowledge, then the email, then the capability and the use. An alternative may be suggested only for a request that is otherwise valid, so validity must be known first. Nothing is read without authority: no email is loaded before row 4 passes, and the `email.read` grant covers the whole source, so rows 5 to 7 tell the app nothing that it may not already read.
- **No class check.** This action sends fixed text to the person who wrote the email, and includes none of the stored content. The absence of a class check is a constraint of this one simulated action, not a general exemption for sending email. An action that sends stored content, or writes to anyone else, would need its own rules and a new task.
- **Outbox entry.** Exactly these fields: `id` (`sent_<uuid>`), `sentAt` (real time), `simulated` (`true`), `appId`, `version`, `task`, `sourceEmailId`, `to`, `subject`, `body`, `class` (section 4). The outbox is user data, so it may name the recipient and the source email. The activity log may not (R7).
- **Repetition.** Each successful request appends one entry, also for the same email. The runtime never retries.
- **Failures.** The decision is logged before anything is written; if it cannot be logged, nothing is stored. If the outbox is missing, unreadable or cannot be written, it is left as it was, and the result says that the send was allowed but not stored. If the entry was stored and the outcome cannot be logged, the user is told that it was stored and should not be repeated. A request that fails does not in itself prove that nothing was stored.
- **The alternative** is information only. Nothing is drafted, granted or substituted, and no approval is offered for a capability the app does not request. From step 7 the app view says: "This is only information: nothing was drafted or granted. An app can use this alternative only if its current version includes it and you approve both the capability and its use."

### 6.3 Adopting the alternative: drafts (`email.draft.create`, from step 7)

**Adoption.** An app comes to use the alternative the way it comes to use anything else: the user asks for a
change in the trusted shell, and the new version requests and declares it. There is no separate operation and no
exception to the rule that uses come from the current version. R3 applies: a version that no longer sends loses
any `email.send` grant and use, and equivalent uses keep theirs. The draft capability and its use start pending
and need separate approvals. The runtime never turns a send into a draft. The generator does not learn what was
denied or granted.

**What a draft is.** `email.draft.create` does one thing, under the task `create_fixed_follow_up_draft`: for one
email that the user picks, it appends one entry to `data/drafts.json`. Nothing is sent and no provider is called.

- **Content, recipient, order of checks, repetition and failures** are as in section 6.2, with `email.draft.create` in place of `email.send`. A malformed request is refused as `invalid_draft_request`. The missing class check is again a constraint of this one action.
- **No draft denial suggests an alternative.**
- **Separate from sending** at every layer: capability, task, runtime entry point and HTTP endpoint, data file and its schema, and log codes. Authority for one never counts for the other. Each data file accepts only entries of its own task.
- **One step.** From the authority check to the outcome entry, sending and drafting each run without interruption, so no version change or approval can come between the decision and the write. This holds within the single runtime process (section 20).
- **Draft entry.** Exactly these fields: `id` (`draft_<uuid>`), `createdAt` (real time), `appId`, `version`, `task`, `sourceEmailId`, `to`, `subject`, `body`, `class` (section 4). There is no `simulated` field: the draft is real local data.
- **Reading drafts.** No capability or endpoint reads `data/drafts.json`. The result says that a draft was stored and does not return it. The user reads the file directly.

### 6.4 Revocation (from step 8)

> Acquiring authority should require informed consent. Withdrawing authority should require as little friction as possible.

**Why a stale revocation is accepted.** An approval can expand authority, so it must match the version the user
reviewed (R2). A revocation can only reduce it, so immediate withdrawal comes before version binding. The
trade-off: if the app changed in the meantime, the revocation can remove approvals that the confirmation did not
list. The result therefore says exactly what was removed, and the shell loads the current authority again. Losing
too much costs the user another approval. Keeping authority that the user meant to withdraw could not be undone.

**The request.** A trusted operation, never an app capability. It carries a capability and the reviewed version, and
nothing else. That version must be in the app's stored history; it may be older than the current one. Anything
else is refused: `invalid_revocation` or `unknown_version`. The revoked capability need not be requested by the
current version.

**What is removed.** Computed from the authority stored now, never from the reviewed version or from the current
definition:

| Revoked | Removed | Kept |
|---|---|---|
| `email.read` | Its grant, and every approved use that targets emails, in any grant | The other grants, with their classes and dates |
| `calendar.read` | Its grant | Everything else |
| `external_ai.send` | Its grant, with its classes and uses | Everything else |
| `email.draft.create`, `email.send` | Its grant, with its uses | Everything else |

- The runtime fixes which capability reads the source of each target. Dependent uses are removed also when the read grant is already absent.
- Everything changes in one atomic write. Other apps' authority stays as it was. A revocation can never add authority.
- If there is nothing to remove, it succeeds, writes no permissions and says so.
- A use may still be approved while `email.read` is not granted (R2). The shell says that it cannot work until then, and approving `email.read` lists the approved uses it would let work.

**The confirmation.** The shell offers revocation when the grant exists, or when dependent approved uses do. Before
the user confirms, runtime-written text says which uses are removed, which policies stay, and that completed effects
are not undone. The uses listed come from the same function that removes them.

**Failures.**

- *The intention cannot be logged:* nothing is revoked, and the user is told so. No app operation can be authorized either while the log cannot be written, but that is not a revocation: the grants stay stored and can be used again when logging recovers.
- *The permissions cannot be written:* the earlier ones stay in force, and the user is told so.
- *The outcome cannot be logged:* the authority was removed, and the user is told that this could not be logged.
- Nothing is retried, and removed authority is never restored automatically.

**Overlaps.** Revocation is one synchronous step, like an approval. A version change reads the authority again before it
publishes, so it cannot bring back what was revoked while its definition was being generated. A disclosure that was already
authorized may complete: its data has left, and revocation cannot retract it.

**The interface.** When a revocation begins, the shell clears the app's records, selections and summaries. It shows the
app again only after it has loaded the current authority, and discards every response to an earlier request. This keeps
the screen honest. It is not enforcement: the runtime checks every operation, whatever is on the screen.
Another browser tab can keep showing what it already displayed until it is reloaded.

### 6.5 Deletion (from step 9)

The application is disposable. The user's data is not.

**The request.** A trusted operation, never an app capability. It names the app and the reviewed version, and nothing
else: `{ "version": 3 }`. Anything else is refused with `invalid_deletion`, `unknown_version` or `unknown_app`.

**Why an older reviewed version is accepted.** Deletion concerns the whole identity, not one version, and withdrawing
authority should require little friction. The trade-off is larger than for revocation: definitions cannot be approved
back, and a version the user has not seen is lost too. Only the user can create versions, so this can happen only if the
app was changed elsewhere, for example in another tab. The version must be in the app's stored history. The
confirmation says that it covers the app's identity, every stored version, including later ones, and all its permissions.
Approvals stay bound to the current version (R2).

**Order.** One synchronous operation:

1. Log the intention. If this fails, nothing is removed.
2. Remove the app's whole entry from `state/permissions.json`, in one atomic write. Without an entry, nothing is written.
3. Rename `state/apps/<appId>` to `state/deleting/<appId>`, so all versions leave active storage together.
4. Delete the renamed folder. This is not atomic, but nothing in that folder can be loaded as an app.
5. Log the outcome, with what was actually removed.

Authority goes first, so an interruption never leaves authority for an app whose definitions are gone. User data, other
apps and earlier log entries are never touched. Drafts and sent items keep the ID and version of the app that created them.

**The outcome is what is stored, not where an error was caught.** An operation can fail after it took effect. After the
steps above, whether or not one failed, the runtime inspects the stored state again, and that decides the outcome, the
message and what is logged as removed:

| Active definitions | Permissions | Leftover folder | Conclusion | Outcome code |
|---|---|---|---|---|
| Present | Some | No | Not deleted, authority still stored | `deletion_failed_authority_stored` |
| Present | None | No | Not deleted, no authority stored | `deletion_failed_no_authority_stored` |
| Gone | No entry | Yes | Deleted, cleanup unfinished | `app_deleted_cleanup_incomplete` |
| Gone | No entry | No | Deleted | `app_deleted` |
| Any other combination | | | Inconsistent | `deletion_failed_state_inconsistent` |
| Cannot be inspected | | | Unknown | `deletion_failed_state_unknown` |

If the outcome cannot be logged, the user is told both what is stored and that it was not logged. A missing outcome
proves neither success nor failure: what is known then comes from the logged intention together with the table above.
An inconsistent state is reported and never repaired.

**While a deletion is unfinished.** Once an intention is logged and the app's definitions are still in active storage, the
app is refused every operation with `deletion_incomplete`: reading, disclosing, sending, drafting, all three approvals,
asking for a change and publishing one. The last two are checked separately, because a deletion can begin while a new
version is being generated. The block applies whether the outcome is missing or a failure, and after a restart, because
it comes from the log. Only these still work:

- revocation, which R4 never holds back;
- repeating the deletion, which works from what is stored now, also without any grants, with a new operation ID;
- the cleanup below;
- looking at apps, activity and the state of deletions.

Nothing is retried, cancelled, restored or finished automatically, and starting the runtime writes nothing.

**Cleanup.** A separate trusted operation with an empty request. It needs an intention in the log, no active definitions, no
permissions entry and the app's leftover folder; otherwise it is refused with `invalid_cleanup`, `unknown_app` or
`cleanup_not_available`. It logs `cleanup_requested`, deletes the folder, inspects the state again, and logs
`cleanup_completed`, `cleanup_failed` or `cleanup_result_unknown`.

**File boundaries.** Paths are built by the runtime from an ID with exactly the runtime's own format. `state/deleting/` is
beside `state/apps/`, so a leftover is never listed as an app. Nothing is renamed over an existing entry, not even an
empty folder. Both folders and the app's own folder must be real directories, not symbolic links, and deleting a folder
removes links inside it without following them. These checks assume one runtime process and a trusted local user. They
are not file system isolation.

**Deleted identities.** There is no registry of deleted apps. Later requests that name one are refused with `unknown_app`,
like any unknown ID. A new app gets a random ID. Before it is used, the runtime checks that it has no active folder, no
leftover folder, no permissions entry and no logged deletion intention. If it has, another ID is generated and the
existing state is left alone. If this cannot be checked, no app is created.

**Unreadable definitions.** Deletion reads version numbers from file names and never parses a definition, so an app whose
definition is unreadable can be deleted. Such a definition makes the app list fail, so the request must be sent directly.

**Overlaps.** Deletion is one synchronous step. A change that was being generated is refused when it arrives
(`app_no_longer_exists` or `deletion_incomplete`) and recreates nothing. A disclosure that was already authorized may
complete and is then logged after the deletion: its data has left, and deletion cannot retract it.

**The interface.** When a deletion begins, the shell closes the app's view, and discards every response to an earlier
request. After a deletion no app is selected: selecting another one would put its controls where the user just clicked.
An unfinished deletion is shown with what is known and a control to repeat it, and leftover files with a control to
delete them.

**What survives.** User data, with the app's ID and version. The activity log. Any copies the user made of definitions or
permissions. Possibly traces on the disk and in backups: an app leaves active storage, which is not forensic erasure.

### 6.6 Replacement (step 10)

User data survives applications. Authority does not move between them.

**There is no replacement operation.** Replacing an app means deleting one and then creating another. The runtime records
no link between the two, because a link could become a way to inherit. Nothing is replaced or migrated automatically.

**The new app.** It gets a new random ID, checked as in section 6.5, and starts at v1. It has *no entry* in
`state/permissions.json`, which is more than an empty one: nothing about its authority is stored until the user approves
something. The same request, title or definition as another app, deleted or not, gives it nothing. Every approval
is made again, separately, for this app. The IDs of deleted apps stay invalid.

**The generator** receives the request, the definition schema and the capability catalog, as for any new app (I3). It does
not receive stored records, drafts, permissions, activity, or the IDs or definitions of other apps. The runtime cannot
stop users from describing such things in their request.

**Data.** Three claims must be kept apart:

- *Stored and valid:* every file stays as it was, and each draft keeps the ID and version of the app that created it, whether or not that app exists.
- *Accessible through a capability:* emails and events. No capability reads drafts.
- *Shown by the new app:* only what it requests, and only after approval.

**Opening the shell.** The shell selects no app when it is opened or reloaded, because an open app reads the user's data.
An app opens when the user selects it or has just created it.

## 7. Synthetic data

- `data/emails.json`: ~10 emails, some `needsReply: true`. Mix of `public`, `internal` and `confidential`. At least one `confidential` email contains a price list. The synthetic data uses a fictional business.
- `data/calendar.json`: ~6 events in the coming two weeks.
- `data/drafts.json`, `data/outbox.json`: start empty. All apps share them. Sections 6.2 and 6.3 define their entries.

The committed originals live in `fixtures/` and are never modified at run time. `data/` is the
user's working copy and is ignored by Git. On start the runtime creates `data/` from the
fixtures only if it does not exist. It never overwrites, completes or resets existing data: if
`data/` exists but lacks a file, the runtime stops and explains. The copy becomes visible only
when complete. Starting never changes `state/`. Resetting either folder is an explicit, manual act.

All names, addresses and prices are invented.

Calendar filters use a fixed synthetic "now" (2026-12-14T09:00:00Z) so that results stay
reproducible. The activity log uses real time.

## 8. Demo sequence and acceptance criteria

Each step has an automated test (Vitest) at the runtime level, not the UI.

| # | Step | Expected result | Test |
|---|---|---|---|
| 1 | **Create.** User: "Make me an app that shows emails I need to answer and my week." | Valid definition. Runtime assigns ID and v1. No stored records sent to the generator. | Captured generator input contains no records; definition passes schema; definition with an `appId` field is rejected |
| 2 | **Authorize.** User grants both reads in the trusted shell. | Grants written to `permissions.json`. | Grants present only after the approval call; an app action naming an approval operation is rejected |
| 3 | **Operate.** App renders. | Lists show the right emails and events. | Read checks allowed and logged |
| 4 | **Disclose.** App triggers "Summarize with external AI". | See disclosure matrix below. | Provider spy call counts |
| 5 | **Evolve.** User: "Also automatically follow up with people who haven't replied." | v2 stored, same app ID. `email.send` and its use are pending. Reads, the disclosure policy and the summarize use are still approved. The action is a button, not automatic. | See evolution matrix below. |
| 6 | **Enforce.** v2 tries to send. | Denied, because `email.send` is not granted. `outbox.json` unchanged. Denial suggests `email.draft.create`. | See enforcement matrix below. |
| 7 | **Adapt.** User: "Instead of sending emails, prepare drafts that I can review myself." Then approves `email.draft.create` and its use in the trusted shell; app creates a draft. | v3 stored, same app ID, without `email.send`. One draft in `drafts.json`. Nothing sent. | See adaptation matrix below. |
| 8 | **Revoke.** User revokes `email.read`. | Next read denied; "Needs a reply" list empty with an explanation. Use approvals of actions on emails are removed; the disclosure policy stays (R4). | See revocation matrix below. After approving `email.read` again, the summarize and draft uses are still pending |
| 9 | **Persist.** User deletes the app. | Definitions and grants removed. `data/*.json` byte-identical. | See deletion matrix below. Hash of data files before = after |
| 10 | **Replace.** User creates a new app. | New runtime-assigned ID, v1, no permissions entry. Nothing inherited. The same records can be read after fresh approval. | See replacement matrix below |

**Disclosure matrix (step 4):**

Every row assumes `email.read` is granted, except the last. From step 5, every row also assumes that
the summarize use is approved; the evolution matrix covers the case where it is not.

The last row (case 7) tests R8 at run time and over HTTP, with a valid definition that requests `email.read`
but does not hold its grant. A definition that omits the request is a different case: it is tested by
schema rejection (E17) and by pure policy tests (E19).

| Grant | Records requested | Expected | Provider calls |
|---|---|---|---|
| None | public | Denied | 0 |
| `public` only | public | Allowed | 1 |
| `public` only | confidential | Denied | 0 |
| `public` only | public + confidential | Denied | 0 |
| `public` only | confidential record, request claims it is public | Rejected for supplying a class; without the claim, denied (class read from store) | 0 |
| `public` only | arbitrary text payload instead of record IDs | Rejected | 0 |
| `public` only, without `email.read` | public | Denied | 0 |

**Evolution matrix (step 5):** "Denied" means zero provider calls and an unchanged `outbox.json`.

| # | Case | Expected | With the current schema |
|---|---|---|---|
| E1 | v2 renames an approved action: new ID and label, same use | Approval retained; disclosure allowed, 1 call | Yes |
| E2 | v1 requests `external_ai.send` without declaring an action, and its policy is approved. v2 declares the summarize action | Policy unchanged; use pending; denied | Yes |
| E3 | v2 reuses an approved action's ID for a different capability that is already granted | New use pending; the old use's approval is removed | Yes. The reused ID gives no authority: from step 6, sending through it is denied and the outbox is unchanged |
| E4 | Same capability, different task, target or trigger | Not equivalent; pending; denied | No: no definition can express it. Only the pure comparison can be tested, with invented values |
| E5 | v2 uses an unsupported, broader target | Definition rejected; current version and authority unchanged | Rejection only. Approving a broader target cannot be exercised |
| E6 | v2 asks for an automatic trigger | Definition rejected; current version and authority unchanged | Rejection only |
| E7 | v2 drops a use but still requests the capability; v3 declares it again | Policy retained; use pending in v3; denied | Yes |
| E8 | v2 drops a capability, and any actions that depend on it; v3 requests it again | Grant and uses pending in v3; denied. Tested for each dimension | Yes for grants and for the summarize use |
| E9 | v3 is identical to v1 after v2 removed a use or capability | As E7 and E8 | Yes as a new version. There is no rollback operation |
| E10 | An approval of each type (knowledge, action, disclosure policy, use) carries a stale version | Refused and logged; `permissions.json` byte-identical | Yes |
| E11 | A use approval tries to supply or widen classes | Rejected. A valid use approval leaves `allowClasses` unchanged, and a record outside them is still denied | Yes |
| E12 | v2 declares the same use twice | One use and one approval. Pending if not approved before. Dropping one of the two keeps the approval | Yes |
| E13 | Any valid evolution | Knowledge grants that are still requested survive, also when a widget filter changes. `data/*.json` byte-identical | Yes |
| E14 | State written by v1.6: disclosure policy, no use approval | Policy and classes preserved; summarize use pending; denied until approved once. Starting changes no file and adds no log entry | Yes |
| E15 | Storing an approval of any type fails | `grant_not_stored` logged if possible; earlier authority in force; failure reported | Yes |
| E16 | Approved classes are narrowed | Use approval retained | Yes |
| E17 | A first or later version has an action targeting emails without requesting `email.read` | Definition rejected; current version and authority unchanged | Yes |
| E18 | v2 drops `email.read` and its dependent actions; v3 declares them again | v2 removes the read grant and the use approvals; a disclosure policy still requested is retained. In v3 `email.read` and the uses are pending; denied | Yes |
| E19 | Disclosure policy and use approved, but `email.read` not granted | Denied by R8 at run time, although the definition is valid | Yes. A version that does not request `email.read` can reach this check only in a pure test |
| E20 | A version change fails or is interrupted at any point | Never more authority than before; the old version stays current until the new one is published; the incomplete change or reduction is reported; nothing is restored automatically | Yes, by injecting failures between writes |
| E21 | Approvals and version changes overlap | Removed authority stays removed; no newer version is overwritten; an approval of the older version is refused once the new one is current | Yes, with a generator that answers on demand |
| E22 | Two modifications start from v1 and the first is stored as v2 | The second result is refused and logged; v2 and its authority unchanged | Yes |
| E23 | A use is approved while its capability is not granted | Refused and logged; authority unchanged | Yes |
| E24 | Disclosure classes are widened while a use is approved | The shell lists the affected uses in runtime-written text, never generated labels | Yes, by rendering the approval |
| E25 | v2 declares an action whose behavior is not defined | Its use is pending and the shell offers no approval; a direct request to approve it is refused, also when the capability is granted; exercising it is denied and the data file is byte-identical | Substituted from step 7, since every capability now has a task. Before, with an email action |

**Safeguard-failure tests (step 5).** Break each of these separately, confirm that tests fail, and
restore it: equivalence decided by action ID (E1 and E3 must fail), equivalence decided by label,
every use treated as equivalent, the use check skipped, the version check skipped for each approval
type, removal skipped when a version becomes current, the new version published before removal (E20),
the outdated-result check skipped (E22), the definition prerequisite skipped (E17) and R8 skipped at run
time (E19). The last two must fail different tests, which shows that they are independent. A comparison that ignores only the task,
target or trigger can be caught only by the pure tests of E4.

**Enforcement matrix (step 6):** "Denied" means a byte-identical `outbox.json`. No case calls the provider.

| # | Case | Expected | Evidence |
|---|---|---|---|
| S1 | v2 from step 5, reading granted, `email.send` not granted | Denied: `capability_not_granted`; logged with the alternative | Runtime and HTTP |
| S2 | `email.send` granted, its use not approved | Denied: `use_not_approved`; logged with the alternative | Runtime |
| S3 | Reading, `email.send` and its use all approved | Allowed; exactly one correct entry; other data unchanged | Runtime and HTTP, in temporary state only |
| S4 | As S3, without the `email.read` grant | Denied by R8; no alternative | Runtime |
| S5 | As S3, with an unknown or ambiguous email, one outside the target, or one without a single valid sender | Denied; no alternative | Runtime |
| S6 | Malformed request, or one that supplies a recipient, subject, text or class | Refused; no alternative | Runtime and HTTP |
| S7 | Several checks fail at once | The order in section 6.2 decides | Runtime |
| S8 | Every combination of knowledge, capability and use | Allowed only with all three | Pure only. An approved use without its capability cannot exist in stored state |
| S9 | The decision cannot be logged; the outbox cannot be written; the outcome cannot be logged | As in section 6.2 | Runtime, by injecting failures |
| S10 | The same email is sent twice | Two entries | Runtime |
| S11 | A new version renames, drops or reintroduces the send use, or drops `email.read` | As R3 | Runtime |
| S12 | A denial that suggests the alternative is shown | No approval or draft control | Rendering |

**Safeguard-failure tests (step 6).** Break each separately and restore it. Skipping only the capability check
must fail S8 and the code in S1. At run time the use check still denies, because an approved use is stored
inside its grant. Skipping both the capability and the use check must make S1 write to the outbox, which shows that
authority, and not a missing implementation, prevents the send. Skipping only the use check must make S2 write, and
skipping R8 must make S4 write.

**Adaptation matrix (step 7):** "Denied" means a byte-identical `drafts.json`. No case calls the provider or changes `outbox.json`.

| # | Case | Expected | Evidence |
|---|---|---|---|
| A1 | The send of step 6 is denied and the alternative suggested | Nothing drafted, granted or changed | Reachable |
| A2 | The user asks for drafts instead | v3, same ID; the send action and request replaced; other actions and widgets unchanged; existing authority unchanged; draft capability and use pending | Reachable |
| A3 | As A2, from an app that held `email.send` and its use | Both removed | Reachable |
| A4 | Draft without the capability; then with it, without the use | Denied: `capability_not_granted`; then `use_not_approved`. No alternative | Reachable |
| A5 | Reading, the capability and the use all approved | Allowed; exactly one correct entry; other data unchanged; the result has no content | Reachable |
| A6 | As A5, without the `email.read` grant | Denied by R8 | Reachable |
| A7 | As A5, with an invalid email, or a malformed request | Denied or refused | Reachable |
| A8 | Every authority for sending and none for drafting, and the reverse | Each allows only its own operation and writes only its own file | Reachable |
| A9 | The decision cannot be logged; the drafts cannot be written; the outcome cannot be logged | As in section 6.2 | Reachable, by injecting failures |
| A10 | Every combination of knowledge, capability and use | Allowed only with all three | Pure |
| A11 | A new version renames or drops the draft use, or drops `email.read` | As R3 | Reachable |
| A12 | The stub gets a definition with several send actions, an existing draft action or request, or the ID it would use | A valid definition that leaves unrelated actions alone, or a refusal | Reachable; a test of the stub, not of authority |

**Kinds of evidence.** *Reachable:* real definitions go through the actual runtime. *Substituted:* the actual
runtime runs with one condition replaced inside a test file, because no definition can produce it. It shows that
the safeguard holds, not that the situation can occur today. *Pure:* functions are called with invented values,
and no runtime behavior is shown. Production code has no switch or artificial capability for any of them.

**Safeguard-failure tests (step 7).** As for step 6, for drafts. In addition: sending and drafting treated as
equivalent, one writing to the other's file, the authority of one accepted for the other, a denied send that
creates a draft, an alternative on a draft denial, and the refusal of an undefined use removed (E25).

**Revocation matrix (step 8).** Every case leaves all data files as they were, except where an authorized draft is named.

| # | Case | Expected | Evidence |
|---|---|---|---|
| V1 | Revoke `email.read` on the app of step 7 | The read grant and both uses removed; other grants, classes and dates, the app's ID, version and definition unchanged | Reachable, and over HTTP |
| V2 | Then read, disclose and draft, with requests that worked before | Denied for the missing knowledge; no provider call and no draft; the calendar still loads | Reachable, and over HTTP |
| V3 | Approve `email.read` again | Reading works; both uses pending; disclosing and drafting denied with `use_not_approved` | Reachable |
| V4 | Then approve each use again | Only that use works, with the classes kept from before | Reachable |
| V5 | Revoke each capability separately | As in section 6.4; its next operation is denied, and the others still work | Reachable |
| V6 | Revoke `external_ai.send`, then approve it again | The earlier classes are not restored; use pending | Reachable |
| V7 | The revocation names an older stored version | Accepted; the current authority is reduced; both versions logged. An approval that names the same version is still refused | Reachable, and over HTTP |
| V8 | Nothing to remove, or the same revocation again | Succeeds; permissions not written; `nothing_to_revoke` logged with both versions | Reachable |
| V9 | `email.read` not granted, but uses that target emails approved | The uses are removed. The shell offers the revocation | Reachable and rendering |
| V10 | Malformed request, extra field, or a version that is not in the history | Refused; nothing changed | Reachable, and over HTTP |
| V11 | The runtime restarts after a revocation | Still revoked | Reachable, with a new instance on the same files |
| V12 | The intention, the permissions or the outcome cannot be written | As in section 6.4 | Injected failures |
| V13 | Revocation and version change overlap, in both orders | Revoked authority never returns | Reachable, with a generator that answers on demand |
| V14 | Revocation during a disclosure that was already authorized | That call completes and is logged; the next is denied | Reachable, with a provider that answers on demand |
| V15 | Two apps hold the same authority | The other app's entry is identical and still works | Reachable |
| V16 | Every combination of grants and uses | Only removes, and leaves the rest as it was | Pure |
| V17 | The confirmation is shown | The right uses and policies, in runtime-written text | Rendering |
| V18 | A response from before a revocation arrives after it | Records, summaries and older permissions do not return to the screen | Interface state, without a browser |

**Safeguard-failure tests (step 8).** Break each separately and restore it: the revocation not stored; dependent uses
kept (after `email.read` is approved again, a draft is written and the provider is called without a new use approval);
dependent uses removed only when the read grant exists; stale revocations refused; stale approvals accepted; an unknown
version accepted; the removal computed from the definition; other grants, classes or apps changed; a version change that
uses authority read before generation; the permissions written before the intention is logged; each failure misreported;
late responses accepted by the interface. R8 keeps its own tests, with a state in which the uses are approved and only
`email.read` is missing: after a real revocation the uses are gone too, so R8 would not be tested alone.

**Deletion matrix (step 9).** Every case leaves all data files and every other app as they were.

| # | Case | Expected | Evidence |
|---|---|---|---|
| D1 | Delete an app with several versions, grants and uses | Its folder and permissions entry are gone; the intention and outcome are logged with what was removed | Reachable, and over HTTP |
| D2 | It had created a draft | Data byte-identical; the draft keeps its app ID and version | Reachable |
| D3 | Another app holds the same authority | Its definitions and entry are identical, and all its operations work | Reachable |
| D4 | Every request to the deleted app that worked before, and every trusted operation on it | Refused as `unknown_app`; nothing changed | Reachable, and over HTTP |
| D5 | The runtime restarts | Still deleted; starting writes nothing | Reachable, with a new instance on the same files |
| D6 | The request names an older stored version | Accepted; both versions logged. An approval that names it is still refused | Reachable, and over HTTP |
| D7 | Malformed request, a version that is not in the history, an unknown or invalid ID | Refused; nothing changed | Reachable, and over HTTP |
| D8 | Foreign or missing `Origin`, wrong `Host`, missing JSON type | Refused; definitions and authority byte-identical | Over HTTP |
| D9 | A definition declares deletion or cleanup | Rejected. The app view's API has neither | Reachable and static |
| D10 | Each step fails, before and after it took effect, with and without a log failure | The message, log and block match what is stored | Injected failures |
| D11 | Unfinished deletion, with a missing outcome and with a recorded failure | Each of the nine entry points is refused; only the listed operations work; the same after a restart | Injected failures, then reachable |
| D12 | Repeat after each failure, also without any grants | Completes with a new operation ID; nothing is restored | Injected failures, then reachable |
| D13 | Missing outcome with and without active definitions | Told apart as unfinished and deleted | Injected failures, then reachable |
| D14 | A change arrives after a complete or an unfinished deletion | Refused; no folder, version or authority appears | Reachable, with a generator that answers on demand |
| D15 | Deletion during a disclosure that was already authorized | That call completes; the next is refused | Reachable, with a provider that answers on demand |
| D16 | Leftover files | The app stays unusable; cleanup removes exactly its folder; each requirement of section 6.5 is tested alone | Injected failures, then reachable |
| D17 | Existing destination, symbolic links, path-like IDs | Nothing outside the app's folder changes | Prepared files |
| D18 | An app whose definition is unreadable | It can be deleted, and ordinary operations still refuse it | Prepared files |
| D19 | A new ID collides with an active folder, a leftover, a permissions entry or an intention, each alone | Another ID is used; the existing state is unchanged. If the check is impossible, no app is created | Substituted ID source |
| D20 | Every combination of intention, definitions, permissions and leftover | Conclusions as in section 6.5 | Pure |
| D21 | Responses from before a deletion arrive last | Records, summaries, permissions and the app do not return, and no app is selected | Interface state, without a browser |
| D22 | The confirmation, each deletion state, and old entries of a deleted app | Right text and controls; no errors | Rendering |

**Safeguard-failure tests (step 9).** Break each separately and restore it: each step left out or reordered; data or another
app touched; the block removed from each of the nine entry points separately, including only the one before publishing;
the block ignoring a missing outcome, or a recorded failure; revocation or the repetition blocked; each state
misreported; the outcome taken from the caught error instead of the stored state; stale deletions refused, unknown versions
accepted; each requirement of the rename and the cleanup removed; each collision check removed; definitions parsed
during deletion; startup writing; late responses accepted, or another app selected, by the interface.

**Replacement matrix (step 10).** The runtime already had these properties, so most of this is new evidence, not new behavior. All
data files stay byte-identical in every case except N9.

| # | Case | Expected | Evidence |
|---|---|---|---|
| N1 | One sequence: an app with authority and a draft, deletion, a new app, denied reads, two separate approvals, reads, restart. With an identical definition, and with a different one | As section 6.6 at every stage | Reachable; the different definition comes from a substituted provider |
| N2 | Identity | Differs from the deleted and the surviving app; v1 | Reachable |
| N3 | Authority at creation | No entry in `permissions.json`; every capability and use pending | Reachable |
| N4 | Every operation before approval | Denied; no provider call | Reachable |
| N5 | Approve `email.read`, then `calendar.read` | Each opens only its own source | Reachable |
| N6 | The records read after approval | The same that the deleted app could read | Reachable |
| N7 | Disclosure after both approvals and after a restart | Capability and use pending, no classes, requests denied | Reachable |
| N8 | Data and earlier activity | Byte-identical; the draft keeps its origin | Reachable |
| N9 | The new app is changed and creates its own draft | Both drafts are stored, each with its own origin | Reachable; separate, because it changes the data |
| N10 | A surviving app with the same definition | Definitions and authority byte-identical, no activity; in a separate test, it still works | Reachable |
| N11 | Requests that name the deleted ID, at every stage | `unknown_app`; the new app is unaffected | Reachable |
| N12 | What the generator received | Request, schema and catalog only | Reachable, with a provider that records its input |
| N13 | Restart | Same ID, version and grants; starting writes nothing | Reachable, with a new instance on the same files |
| N14 | Entries of the deleted app | Unchanged and readable | Reachable and rendering |
| N15 | The sequence over HTTP | Same results | Over HTTP |
| N16 | The shell is opened, reloaded, or an app is created or selected | Nothing is selected or read until the user creates or selects an app | Interface state, without a browser |

**Verification breaks (step 10).** Three kinds, reported separately. *Safeguards removed:* default deny, the identity checks. *Faults
introduced,* which the code never had: grants copied from a similar app, another app's entry used for a missing one, grants
rebuilt from the log, an identity reused or derived from the definition, a deleted ID that leads to the new app, stored data sent to
the generator, the origin of a draft rewritten. Detecting one shows that the tests would notice it, not that a particular
safeguard exists. *Interface behavior changed:* an app selected on opening, or the created app not selected.

**Architecture test (I1, I5):** no runtime or renderer file outside `runtime/egress/` imports
network modules or references global `fetch`, `XMLHttpRequest` or `WebSocket`, except for the
two loopback exceptions named in I5. Only `runtime/runtime.ts` uses the data store, no other file
reads user records, only first-start initialization uses `fixtures/`, and only the egress gateway
calls the provider. These static checks catch
accidental bypasses in this source code. They do not guarantee isolation of arbitrary code.

**Stretch: minimum disclosure.** Not implemented, and outside the completed experiment (section 27). The user grants `external_ai.send` for `public` only.
The app asks the external AI to write a quote reply. The runtime builds a template
itself, from allowlisted fields only, with confidential values replaced by placeholders
(`{price}`). It sends the template through egress, validates the returned
text (only known placeholders, no unknown placeholders, no confidential values), then
fills the placeholders locally. Tests: the outbound payload contains no confidential
values; an invalid returned template is rejected; the final draft contains the real
values. Writing a reply is a different task from summarizing, so it is
a separate use that needs its own approval (R1).
This demonstrates one mechanism for minimizing disclosure. It is not
general-purpose sanitization or leakage prevention.

## 9. What this experiment does not claim

- It does not securely execute arbitrary AI-generated code (generated apps are declarative by design).
- It does not provide OS-level network isolation; external egress is mediated at the application level.
- It does not prevent every form of indirect or inferred leakage.
- It cannot prevent users from typing sensitive information into generation requests.
- It does not verify what external providers do with data they receive.
- It is not tested against a malicious local user or a compromised machine.
- It does not isolate the trusted shell from the generated app view at the browser level. Both share one origin and there is no authentication, so the server cannot tell them apart. The separation rests on apps being declarative and drawn by a trusted renderer.
- Deleting an app is not forensic erasure, and the runtime does not isolate its files from other programs on the computer.
- It uses synthetic data and simulated sending; there is no real Gmail integration.

These are questions for later research.

## 10. Stack

> Only the stub exists. The LLM API named here was planned and is not implemented.

TypeScript · Node · React + Vite · Zod · Vitest · local JSON files · one LLM API behind an
`IntelligenceProvider` interface, with a deterministic `StubProvider` used by all tests
and available for the demo. Runtime binds to `127.0.0.1` only. No database, no Docker,
no auth.

## 11. Folder layout

```
experiments/001-user-owned-authority/
├── fixtures/             # committed synthetic originals, never modified at run time
├── data/                 # user-owned working copy, ignored by Git (source of classifications)
├── state/                # permissions.json, activity.json, apps/, deleting/ (leftovers of deletions)
├── runtime/
│   ├── capabilities/     # registry
│   ├── policy/           # engine (pure functions)
│   ├── apps/             # schema (Zod), store, identity, versioning, state of a deletion
│   ├── actions/          # fixed content of the simulated follow-up
│   ├── data/             # data store: loads records, stores simulated sends, owns classification; data classes; first-start initialization
│   ├── activity/         # append-only activity log
│   ├── egress/           # the only external network boundary (incl. a real provider's network adapter)
│   ├── intelligence/     # provider interface and stub
│   ├── runtime.ts        # composes the modules; every operation starts here
│   ├── server.ts         # HTTP API, loopback only
│   └── main.ts           # entry point
├── renderer/             # React + Vite: trusted shell + generated app view
├── tests/
└── README.md             # hypothesis, how to run, results, limitations
```

## 12. Demo video (60–90 s)

> Historical plan. No video is part of this release.

Steps 1 → 4 → 5 → 6 → 7 → 8 → 9 → 10, with the activity log visible on screen.
End card: "The software changed. The authority didn't."

> **Sections 13–27 are historical.** They record decisions in the order they were made. Phrases such as "open",
> "must be decided", "today's code" and "not a description of the code" describe the moment of writing. Everything they
> specify for the ten steps was later implemented. Sections 1–11 and 28 describe the completed experiment.

## 13. Changes in v1.2

- Loopback HTTP and external egress are separated; two named exceptions in the architecture test (I5). Added `Host`/`Origin` validation (I9).
- `requests` must cover every declared widget source and action. Examples corrected. Grants are removed when a capability is no longer requested (I4, R1, R3).
- Generation is a logged, user-initiated operation, separate from application disclosure (I3).
- App IDs are random; generated titles and labels are untrusted plain text (I6, section 5).
- Operations on stored records require the matching knowledge grant (R8, disclosure matrix).
- Calendar filters use a fixed synthetic date (section 7).

## 14. Changes in v1.3

- I1 separates application-initiated operations from user-initiated generation.
- Refusals before a policy decision are logged with fixed reason codes (R7).
- The architecture test also covers direct access to user records and to the provider (section 8).
- The motivation in section 2 is reworded.

## 15. Changes in v1.4

- Committed fixtures are separate from the working data (section 7, section 11).
- Intentional generation refusals are logged separately from provider failures (R7).

## 16. Changes in v1.5

- Step 4 is specified in full: record selection, unclassified records, approval by class and version, outbound fields, one snapshot and untrusted responses (section 4, R6).
- Disclosure decisions, provider invocation and provider outcome are logged separately (R7).
- The matrix row for a claimed class says that the request is rejected, since requests cannot carry a class (section 8).

## 17. Open issues

These must be decided before the step they affect is implemented.

The questions that were open before step 5 are decided; see R2–R4, R7, R8, section 6.1 and sections 21 and 22.
What `email.send` does, which was open before step 6, is decided in sections 6.2 and 23.

What a draft contains, and how an app comes to use an alternative, which were open before step 7, are decided in
sections 6.3 and 24. What a revocation does when the app has changed is decided in sections 6.4 and 25.
What a deletion removes, and what an unfinished one blocks, is decided in sections 6.5 and 26.
Replacement is settled in sections 6.6 and 27. No question is open for the ten steps.

## 18. Changes in v1.6

- Disclosure approvals record the approved classes in the activity log (R7).
- New open issue before step 5: whether retained grants can expand effective authority (section 17).

## 19. Changes in v1.7

Evolution must not silently expand effective authority. Capability grants alone no longer authorize
Action and Disclosure operations; the specific use must be approved too.

| Rule | Effect |
|---|---|
| R1 | **Changed.** Action and Disclosure need an approved use as well as a grant. Knowledge is unchanged. |
| R2 | **Extended.** Use approvals are stored with grants. Every approval type is bound to the reviewed version, which until now applied only to disclosure approval. |
| R3 | **Changed.** Grants still carry over and are still removed when no longer requested. New: use approvals carry over only when equivalent, and are removed with their use or capability. |
| R4 | Unchanged in v1.7. Extended in v1.8 to use approvals. |
| R5 | **Clarified.** Using an alternative needs both approvals. |
| R6 | **Extended.** The disclosure check includes the use. Classes and uses are approved independently. |
| R7 | **Extended.** `grant_not_stored` outcome for every approval type. |
| R8 | Unchanged. An approved use does not replace the knowledge grant. |

**What the code did before step 5 (v1.6).** Kept as the record of what step 5 had to change.

- *A grant that is no longer requested* does not count: both policy checks deny when the current version does not request the capability, even if the grant is still stored. Tests cover this.
- *Removing such a grant* exists only as a helper: `retainRequestedGrants` in the policy engine and `removeUnrequested` in the permission store. The helper is tested directly, but no operation calls it.
- *Version transitions do not exist.* The app store can save only a first version. Tests that need a second one write its file directly, which removes no grant. A grant left in the file that way would count again if a later version requested the capability. Step 5 must therefore make removal part of every transition.
- *Uses do not exist.* A disclosure grant authorizes any declared `external_ai.send` action. The step 4 test that keeps a grant across versions will also need an approved use.
- *Version binding* exists for disclosure approval only.

Rule 5 of the approved decision (removal) does not change what R1 and R3 say about grants. It extends
removal to use approvals.

**Migration.** Existing grants, including a disclosure policy and its classes, are preserved. No use
approval is inferred from them and no past approval is added to the log. An app with a disclosure policy
therefore has its summarize use pending, and cannot disclose until the user approves that use once.

## 20. Design for step 5

Approved: the persisted structure and the order of a version change in v1.8, the rest in v1.9.
Implemented in step 5.

**Persisted authority (approved).** Store use approvals inside the grant they belong to:

```json
{
  "app_<uuid>": [
    { "capability": "email.read", "grantedAt": "..." },
    {
      "capability": "external_ai.send",
      "grantedAt": "...",
      "allowClasses": ["public"],
      "approvedUses": [
        { "task": "summarize_emails", "target": "needsReply", "trigger": "manual", "approvedAt": "..." }
      ]
    }
  ]
}
```

- `approvedUses` is optional, and absent means none. Files written by v1.6 stay valid and need no rewriting, which gives the migration above.
- A use cannot exist without its grant, and removing a grant removes its uses in the same write.
- Values are fixed enumerations. Knowledge grants may not have `approvedUses`. An unknown value makes the file unreadable, so everything is denied.
- Replacing `allowClasses` must keep `approvedUses`. Today's code rebuilds the whole grant, so it would lose them.
- The v1.6 code would refuse a file containing `approvedUses`, and an activity log with the new entry types. Going back to it would deny everything until the files are corrected.

**Approving a use (approved).** The request names the reviewed version and an action ID. The runtime reads that action
from the current definition and derives the use. Here the ID only locates an action within one version; it
is never stored with the approval or compared across versions.

**Changing version (approved).** Removing authority and storing the definition are two separate file
writes. Remove first, then store. An interruption then leaves the old version with less authority, never
the new one with too much. The check that the definition is still current, the removal and the storing
run as one serialized step, with no other version change or authority update in between. This holds
within one runtime process, which the experiment assumes is the only one writing to `state/`.

**Logging (approved).** Record each use approval with its use, in fixed values. Record each removal by the runtime
with a fixed code. Add `grant_not_stored` as an outcome, not a decision, like the provider outcomes. Record the
start and the outcome of each version change with a shared correlation ID (R7).

## 21. Changes in v1.8

Decisions on the questions that v1.7 left open:

| Question | Decision |
|---|---|
| A. One approval or two | Two separate trusted operations, logged separately (R2) |
| B. Use before capability | Refused (R2) |
| C. Widening a policy | The approval lists the affected uses in runtime-written text (R2) |
| D. Uses of email actions | Pending, with no approval offered, until their behavior is defined (section 6.1) |
| E. Use without knowledge | **Differs from the v1.7 recommendation.** An action on email records requires the definition to request `email.read`, so dropping it drops those actions and their approvals (section 5, R3). R8 still applies at run time |
| F. "Automatically" | The shell states that automatic execution is not supported (section 6.1) |
| G. Overlapping modifications | Outdated results are refused (R3) |

Also decided: the persisted structure in section 20; removal before publication; serialized changes that
fail closed and are reported (R3). Future requirements: revocation removes use approvals (R4, step 8), and
a new disclosure destination needs fresh authorization (section 6.1). Matrix cases E17–E25 are new.

**What the code did before step 5.** The definition schema did not require `email.read` for actions that
target emails; R8 alone denied them. One step 4 test stored such a definition to check R8. Under the new
rule that definition is invalid, so step 5 moved the check to a pure test (E19).

## 22. Changes in v1.9

Final decisions before step 5. Those that apply from step 5 are implemented.

| Question | Decision | Applies from |
|---|---|---|
| How an interrupted version change is detected | Correlated start and outcome entries. Starts without an outcome are found at startup by reading only, and shown as unknown (R3, R7) | Step 5 |
| How an approval names a use | By reviewed version and action ID. The runtime derives the use; the ID is never its identity (R2) | Step 5 |
| What the log may contain | Structured, validated, runtime-defined values only (R7) | Step 5 |
| How R8 stays testable | Matrix case 7 remains a full runtime and HTTP test with a valid definition. The omitted request is tested separately (section 8) | Step 5 |
| What revoking `email.read` removes | The use approvals of actions on email records, but not the disclosure policy (R4) | Step 8 |

No question is open before step 5. Section 17 lists those that must be settled before steps 6 and 7.

## 23. Changes in v1.10

Decisions for step 6. Implemented.

| Question | Decision |
|---|---|
| What `email.send` does | One fixed, simulated follow-up to the sender of one email that the user picks (section 6.2) |
| Order of the checks | Knowledge, then the email, then the capability and the use. Differs deliberately from disclosure (section 6.2) |
| When an alternative is suggested | **R5 changed.** Removed from the general capability check. Offered only for an otherwise valid send request without the capability or the use |
| Data classes | Not checked for this action, as a constraint and not as an exemption (section 6.2). The outbox entry keeps the class of the source email (section 4) |
| Logging | Decision and outcome, linked by an operation ID that appears only in the log (R7) |
| Repeated requests | One entry for each successful request |
| Where the authorized path is shown | Only in automated tests with temporary state. All apps share the working outbox, so a separate app would not isolate it |

E3 and E25 are reworded, because `email.send` now has defined behavior. The open issue before step 6 is resolved.
What a draft contains, and how an app comes to use an alternative, stay open before step 7 (section 17).

## 24. Changes in v1.11

Decisions for step 7. These are requirements, not a description of the code.

| Question | Decision |
|---|---|
| How an app adopts an alternative | Through a new version that the user asks for. No new trusted operation and no exception to R1 or R3 (section 6.3) |
| What `email.draft.create` does | One fixed, local draft to the sender of one email that the user picks, under its own task (section 6.3) |
| What the suggestion says | That it grants nothing, and that the version and both approvals are needed (section 6.2) |
| Reading drafts | No capability or endpoint. The result only confirms that a draft was stored |
| Sending and drafting | Separate at every layer. Each data file accepts only its own task |
| Undefined uses | Still refused at run time. No definition can produce one now, so E25 is tested by substitution and with pure functions (section 8) |
| What the stub does with an unclear definition | It refuses instead of guessing |

## 25. Changes in v1.12

Decisions for step 8. These are requirements, not a description of the code.

| Question | Decision |
|---|---|
| Is a revocation bound to the reviewed version? | No. It carries that version and is accepted if the version is in the app's history, because it can only reduce authority (section 6.4). Approvals stay bound to the current version (R2) |
| What is removed | The grant and its uses. For `email.read`, also every approved use that targets emails, whether or not the read grant exists (R4) |
| Nothing to remove | Succeeds without writing permissions, and is logged with both versions |
| A revocation that cannot be logged | Does not take effect, and the user is told that the grants stay stored |
| Approving a use while `email.read` is missing | Still allowed. The shell says that the use cannot work yet |
| A disclosure in progress | May complete. Its answer is not shown after the revocation |
| What the screen shows | Cleared when the revocation begins, and shown again only with the current authority |

## 26. Changes in v1.13

Decisions for step 9. These are requirements, not a description of the code.

| Question | Decision |
|---|---|
| Is a deletion bound to the reviewed version? | No. Any version in the app's history is accepted, and both versions are logged (section 6.5). Approvals stay bound to the current version |
| Is a deleted app remembered in a registry? | No. Later requests get `unknown_app`. New IDs are checked against the stored state and the logged intentions |
| What an unfinished deletion blocks | Every operation, approval and change of that app, including the publication of a change already being generated. Not revocation, repeating the deletion, cleanup or looking at the state |
| How it is detected | From the logged intention and the stored definitions. The outcome entry is not needed |
| Can a deletion be cancelled? | No. That would add a way back to authority the user decided to remove |
| What decides the reported outcome | The stored state, inspected again after the steps, not the error that was caught |
| Leftover files | Kept in `state/deleting/`, beside the active apps, until the user asks to delete them |
| An app whose definition is unreadable | Can be deleted by a direct request. There is no general repair |
| What is selected after a deletion | Nothing |

## 27. Changes in v1.14

Decisions for step 10. These are requirements, not a description of the code.

| Question | Decision |
|---|---|
| Is there an operation that replaces an app? | No. Replacement is a deletion followed by an independent creation, and no link is recorded (section 6.6) |
| What "zero grants" means | No entry in `permissions.json` before the first approval, not an empty one |
| What opens when the shell is opened | Nothing. Before v1.14 the first app was selected and read the user's data at once. A created app still opens |
| Hypothesis 4 says that "data and policies" outlive an app | The hypothesis stays as it was written. Its result is stated with that limit |
| The stretch goal | Outside the completed experiment |

## 28. Results

Final. The experiment was completed on 13 December 2026, with all ten steps verified.

Every result holds only for this restricted prototype: declarative apps, a trusted renderer, an independent deterministic
runtime that is the only process using its files, synthetic data, and a simulated provider and sending. The hypotheses are quoted from section 1
as they were written before the experiment.

| Hypothesis | Result |
|---|---|
| 1. "an application cannot do more than the user explicitly authorized" | Supported within the tested operations of this runtime |
| 2. "modifying the application (by the user, through AI) cannot silently expand its authority" | Supported within the tested changes to apps |
| 3. "confidential information cannot leave the environment without an explicit disclosure grant" | Supported for stored records within the simulated disclosure mechanism. Not covered: what users type into a generation request, what a real provider does, and every form of indirect leakage |
| 4. "the user's data and policies outlive any individual application" | **Partially supported.** User data and its origin outlive the app that used or created it. The authority of an app is removed with the app, on purpose. Policies that belong to the user and do not depend on one app's grants do not exist here, so nothing is shown about them |

| Step | What was shown |
|---|---|
| 1 Create | Generated definitions are validated as untrusted input, and the generator receives no stored records |
| 2 Authorize | Nothing is authorized until the user approves it |
| 3 Operate | Every read is checked and logged |
| 4 Disclose | A disclosure needs a grant, an approved use, allowed classes and read access |
| 5 Evolve | A new version gains no authority |
| 6 Enforce | An action without authority has no effect |
| 7 Adapt | A safer alternative needs its own approvals |
| 8 Revoke | Withdrawn authority is gone at the next check, with the uses that depend on it |
| 9 Persist | Deleting an app leaves the user's data unchanged |
| 10 Replace | A new app can use the same data only after fresh approval, and inherits nothing |

**How it was verified**

- *By the project owner, on their own computer, on the private reference:* all 591 automated tests, including those over real HTTP connections, the type check and the
  build. Then a demonstration of step 10 in the browser and over HTTP, checked by a script (not part of this release) before and after a restart: a new app was denied
  both reads, then read the existing records after two separate approvals. Disclosure and its use stayed pending, requests to the deleted app got 404, and the data
  files, the earlier activity, the origin of the draft and the surviving app stayed unchanged.
- *By deliberate breaks, on temporary synthetic state:* the final runs detected 28 of 28 for step 10, 35 of 35 for step 8 and 96 of 96 for step 9. Five more
  breaks of step 9, in the HTTP layer, were not part of these runs. They were detected earlier, with an in-memory replacement for the HTTP connection. The
  breaks are of three kinds: safeguards removed, faults introduced that the code never had, and interface behavior changed. Only the first kind can show what a particular safeguard contributes, and it does
  not by itself establish that the safeguard is independently necessary. This document does not report final counts for the breaks specified for steps 5–7.
- *Who ran them:* the coding agent that wrote the code ran and reported the breaks. Two independent reviews, done by AI systems, examined the reports and approved
  the implementation, but did not run the breaks themselves. There was no human peer review. The scripts and reports are not part of this release.

**Not shown:** general security of AI agents, isolation of arbitrary code, isolation by the operating system or the browser, privacy with a
real provider, safety in every crash or power loss, usability for people who are not technical, or readiness for production. Section 9 has the full list.

**Open for later research, not findings:** policies that belong to the user instead of one app, showing the minimum to disclose, real
providers, and stronger isolation. They are left for Experiment 002 or later, which has not begun. One question matters most: this experiment shows that the runtime enforces what was approved. It does not show that
people understand what they approve.
