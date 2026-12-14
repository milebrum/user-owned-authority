# User-owned authority for AI-generated software

**Experiment 001: Authority survives software evolution**

Milena Brum Fajardo

> **AI proposes; the user authorizes; the runtime enforces.**

**No AI model is connected in this experiment.** A deterministic stub stands in for one. It recognizes three fixed
requests and returns predefined declarative application definitions. The runtime treats them as untrusted input, as it
would treat the output of a real model.

## The research contribution

The application in this repository, a small inbox organizer, is the experimental vehicle. It is not the contribution.

The contribution is an **independent authority layer** that governs applications within a restricted declarative runtime. The
experiment implements this layer and evaluates it. The purpose is to investigate how authority that belongs to the user can
remain effective as software is created, modified, deleted and replaced, and as permissions are revoked.

The underlying runtime enforces the checks, not the permission buttons or messages in the interface. Automated tests send
requests to the runtime over HTTP, without the browser interface, and confirm that unauthorized ones are denied.

Such an architecture could eventually be generalized to other applications and AI-generated computing environments. That is a
direction for research, not a result. This is not a universal, portable or drop-in framework. It has not been systematically
compared with existing approaches, so no claim of novelty is made.

## The question

When AI can write and rewrite software on request, an application may change faster than anyone can review it. If
permissions belong to the application, each change is a chance for its authority to grow unnoticed.

*Can authority stay with the user while the software that uses it is created, changed, deleted and replaced?*

The broader research vision is a personal computing environment where applications are disposable, and data and
authority belong to the user. This repository does not implement that vision. It tests one part of it in a small,
deliberately restricted prototype.

## The approach

Generated applications are data, not code: JSON definitions, checked against a strict schema and drawn by a trusted
renderer. An independent, deterministic runtime makes every authorization decision. No model takes part in them.

Authority has three separate dimensions, and the user grants each one independently:

| Dimension | Question | Example |
|---|---|---|
| Knowledge | What may the application read? | Emails |
| Action | What may it do? | Create a draft |
| Disclosure | What may leave the environment? | Public emails, to an external AI service (simulated) |

Three rules carry most of the idea:

- **A capability is not enough.** Actions and disclosures also need approval of the specific *use*, defined by what the
  runtime enforces and never by generated names.
- **Change cannot add authority.** A new version keeps only approvals that still match. Anything new starts unapproved.
- **Withdrawing is easier than granting.** An approval must match the version the user reviewed. A revocation is accepted
  even if the application has changed since.

## The ten milestones

| | Milestone | What was tested |
|---|---|---|
| 1 | Create | Definitions are validated as untrusted input, and the generator receives no stored records |
| 2 | Authorize | Nothing is authorized until the user approves it |
| 3 | Operate | Every read is checked and logged |
| 4 | Disclose | Disclosure needs a grant, an approved use, allowed data classes and read access |
| 5 | Evolve | A new version gains no authority |
| 6 | Enforce | An action without authority has no effect |
| 7 | Adapt | A safer alternative needs its own approvals |
| 8 | Revoke | Withdrawn authority is gone at the next check, with the uses that depend on it |
| 9 | Persist | Deleting an application leaves the user's data unchanged |
| 10 | Replace | A new application inherits nothing, and needs fresh approval to read the same data |

## Hypotheses and findings

The hypotheses are quoted as they were written before implementation. The findings hold only for this prototype.

| Hypothesis | Finding |
|---|---|
| 1. "an application cannot do more than the user explicitly authorized" | Supported within the tested operations |
| 2. "modifying the application (by the user, through AI) cannot silently expand its authority" | Supported within the tested changes, which came from a stub or from test definitions, not from an AI model |
| 3. "confidential information cannot leave the environment without an explicit disclosure grant" | Supported for stored records within the simulated disclosure mechanism. Not for what users type into requests, real providers, or indirect leakage |
| 4. "the user's data and policies outlive any individual application" | **Partially supported.** Data does. An application's authority is deliberately removed with it, and policies independent of any one application were not built |

The experiment shows that the runtime enforces what was approved. It does not show that people understand what they approve.

## Limitations

- All data is synthetic. Sending and external disclosure are simulated, and nothing is sent to an outside service.
- It does not run or isolate arbitrary generated code, and does not establish general security for AI agents.
- It says nothing about privacy with a real AI provider.
- The trusted shell and the application view share one browser origin, and there is no authentication. The separation
  rests on applications being declarative data.
- Usability has not been tested with people. Interruptions were tested by injecting errors, not by real crashes or power loss.
- It is a research prototype and is not ready for production.

The [experiment README](experiments/001-user-owned-authority/README.md#limitations) has the detailed list.

## Run it

Requires Node.js 26.15.0 and pnpm 12.29.0. No account or API key is needed.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm start      # builds the interface, then serves http://127.0.0.1:4310
```

Open exactly <http://127.0.0.1:4310>; `localhost` is refused. [Reproducing the experiment](docs/REPRODUCE.md) walks through
all ten milestones. The interface shows "MILENA OS", an internal working name. It is not an operating system.

## How it was verified

This repository is a sanitized derivative of a private reference version, with different synthetic records. The two were verified
separately. [PROVENANCE.md](PROVENANCE.md) lists every change and the details of each verification.

**This sanitized version**, by the author, on 13 December 2026. Only documentation has changed since.

- **Automated checks.** The installation from the frozen lockfile, the type check and the build succeeded. All 591 tests in 21 files
  passed, including the 36 that use real HTTP connections.
- **Manual walkthrough.** The author followed the [reproduction guide](docs/REPRODUCE.md) in the browser, and all ten milestones
  behaved as documented. Stopping and restarting the runtime changed none of its stored files.
- **Review of the evidence.** An AI system, ChatGPT, reviewed the author's screenshots and terminal output. It did not run the tests itself.
- **Not done.** The deliberate breaks described below were not repeated, and no result of the GitHub Actions workflow is reported here.

**The private reference**, earlier:

- **Automated tests and demonstration.** The author ran all 591 tests, the type check and the build, and all passed. The author
  also demonstrated the replacement of an application (milestone 10) in the browser and over HTTP. A script checked the stored
  state and data before and after a restart.
- **Deliberate breaks.** Safeguards were removed and faults introduced to see whether the tests would notice. A coding
  agent ran and reported these experiments. Their scripts and reports are not included, so they cannot be reproduced from
  this repository.
- **Review.** Two independent reviews were done by AI systems, which examined the reports but did not rerun the
  deliberate breaks.

There has been no human peer review of either version.

**AI-assisted development.** Claude Code, an AI coding agent, wrote most of the code, tests and documentation under the
author's direction and the [published instructions](AGENTS.md). The author established the research question, directed the
research, approved the architectural decisions and implementation milestones, and performed the owner verification reported above.
Architectural and implementation proposals were often developed through AI-assisted discussion and independent AI review. This
does not mean that the author individually reviewed every minor implementation choice.

## Documents

- [Specification](docs/EXPERIMENT-001.md): hypotheses, rules, test matrices, decisions and [results](docs/EXPERIMENT-001.md#28-results)
- [Reproducing the experiment](docs/REPRODUCE.md)
- [Provenance](PROVENANCE.md)
- [Experiment README](experiments/001-user-owned-authority/README.md): operation, test coverage and limitations
- [Instructions for coding agents](AGENTS.md)

## Author and license

Milena Brum Fajardo. To cite this work, see [CITATION.cff](CITATION.cff).

Licensed under the [Apache License 2.0](LICENSE).
