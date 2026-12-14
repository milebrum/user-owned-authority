# Provenance

This repository is a **sanitized derivative** of a privately preserved version of Experiment 001. It is not a
byte-identical copy. The runtime and the renderer are unchanged. The synthetic records are different, and one test was updated to match.

## Source

| | |
|---|---|
| Private reference commit | `7818cb0f7609aec395c4a1ae05d0897a9c11bb8f` |
| Its root tree | `f3592ce1b6589dd180d2a9fc3130e42c9847c97d` |
| Specification | v1.14 |

The private repository and its history are not published, so this commit cannot be retrieved from GitHub. Its identifiers are recorded so that
the author can show the relationship to someone with access. They prove nothing by themselves.

**Export procedure.** Selected tracked files were extracted from the commit with `git archive` into an empty folder. Every
extracted file was compared with the commit by Git blob hash, and all matched. The changes below were then applied. No working data, application
state, logs, installed packages or Git history were copied.

## What is unchanged

65 files are byte-identical to the reference, including every file in these folders of `experiments/001-user-owned-authority/`:

| Folder | Git tree hash, in the reference and here |
|---|---|
| `runtime` | `caf6396b3a1a9cee7511f17c557eeda541dcdbaf` |
| `renderer` | `e1849a86409e179102610ddfc89608a15e3eef27` |

In a clone, `git rev-parse HEAD:experiments/001-user-owned-authority/runtime` prints the first one. This shows that the folder matches
what is declared here. That the reference has the same hash is the author's statement.

23 of the 24 files in `tests` are also unchanged. In `tests/step-4-disclose.test.ts`, one word of the expected email text was changed to match
the new fixture. No assertion was removed or weakened, and the number of tests is the same.

## What was excluded

| File | Reason |
|---|---|
| `.claude/settings.json` | Permission and sandbox configuration of the author's computer |
| `CLAUDE.md` | One line that points a coding tool to `AGENTS.md` |

## Sanitization

**Synthetic records.** In `fixtures/emails.json` and `fixtures/calendar.json`, the business content was replaced with that of a fictional
stationery and office supplies business. This covers names, addresses, subjects, texts, titles, places, prices, quantities and a margin. All details are
invented, and all email addresses use the reserved `.example` domain. Record IDs, order, dates, reply statuses, data classes and structure are unchanged, and so
is the role of each record in the experiment.

**Historical documentation.** Descriptions and examples in the specification that referred to the earlier synthetic content were reworded
generically. The substance and order of the decisions are unchanged.

**Hashes.** The original hashes of the fixtures, of the folders that hold changed records or tests, and of other files edited for this reason are not
published. Most of their content is public here, so a hash could be used to test guesses about the rest.

| File in `fixtures/` | | SHA-256 here |
|---|---|---|
| `calendar.json` | Changed | `b8b6c35e1e0ece7356c7d9c902e9a2531b44226c45a9c01d028f483345ae11b4` |
| `drafts.json` | Unchanged | `37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570` |
| `emails.json` | Changed | `be11d4be61a79c31207560a61330eb18ad86b29995705e9bb338f1b73209932d` |
| `outbox.json` | Unchanged | `37517e5f3dc66819f61f5a7bb8ace1921282415f10551d2defa5c3eb0985b570` |

## Modified files

| File | Change | SHA-256 in the reference | SHA-256 here |
|---|---|---|---|
| `.gitignore` | Neutral comments; ignores all of `.claude/` | `9fe381317e9f6cfd1f04ba41d889f188362ec2d28c7ac7a8a235c8e550637e4b` | `5899d12242af6136415dc71a1bb6e5a5cf958924ef6e28d51ebd4e7c982fc73a` |
| `AGENTS.md` | Introductory note; internal project name and references to private material removed | `2239a0b55381f7fe5473ac215ca0b8a717dbf017a30f795d95209545b6ec690b` | `58dd0a9c75a3ee63cd0995bd9f3dc4f75acb9f0e66daa849b4a2726afaef41f6` |
| `README.md` | Rewritten | `a20de8ad322bb9a80d2c0012c78818dbecb6fd21c2ca96e4d6d924a47146b84f` | `7eb485594c20cb4fecd665247f379af7cb2b7884cf2006647ed0c5f3372c6803` |
| `docs/EXPERIMENT-001.md` | Editorial corrections, listed below | not published, see above | `4128f7d020a63f4bd0a59fcee0154a53de3970014b3d90d1a43c0043671d8250` |
| `experiments/001-user-owned-authority/README.md` | Notes on the stub, provenance and historical remarks; a count corrected from three to four | `2df059b1d8b83c9c75a559fc028ab1c725275c4603ee7d1907066a2c60853f72` | `eeff001340bbdd7a89346385a30e433adae1ef1a36fc4af628b2c433559e8396` |
| `experiments/001-user-owned-authority/fixtures/calendar.json` | Business content replaced | not published, see above | `b8b6c35e1e0ece7356c7d9c902e9a2531b44226c45a9c01d028f483345ae11b4` |
| `experiments/001-user-owned-authority/fixtures/emails.json` | Business content replaced | not published, see above | `be11d4be61a79c31207560a61330eb18ad86b29995705e9bb338f1b73209932d` |
| `experiments/001-user-owned-authority/tests/step-4-disclose.test.ts` | One word in one expected email text, to match the fixture | not published, see above | `adc8539331f0f08883860888d5efabb192e2da6d52586c2a396492aba89c99a3` |
| `package.json` | Package name; `license` field added | `af4bc3e7b6bc149f75133f811232f64bece52fb0fb009ee561224fd2b50c70a2` | `c320d2c22f46c5110bd101f67d34140f2faa1adafea5c996daf0e2184a333729` |

**Corrections in the specification.** The hypotheses, rules, test matrices, results and section numbers are unchanged, apart from the
clarifications listed here.

- A note at the top about the stub, the scope of the verification, reviews, the process and historical sections.
- Section 2: the observation from user research is worded more generally, and described as a single exploratory observation.
- Section 9: a reference to a funding program is replaced with "later research".
- Section 10: a note that the LLM API was never implemented, and an unused product name removed.
- Sections 12–27: marked as historical. One entry in section 14 is reworded.
- Sections 7 and 8: the description of the synthetic data and the example placeholder of the stretch goal are generic.
- Section 28: the verification is tied to the private reference, the unpublished script and reports are named as such, and the
  reviews are identified as AI reviews. The text claimed too much about removed safeguards: removing one can show what it contributes, not
  that it is independently necessary. It also says that no final counts are reported for the breaks of steps 5–7.

## Added files

| File | SHA-256 |
|---|---|
| `.github/workflows/ci.yml` | `4bf664ae71e69d45f3e19d470d9e6fdedeba3585c3ad3592f85b72ab4af630f5` |
| `CITATION.cff` | `f8d9abfc52e0963a2810ad490e3cdc7f229b5b260c49fec690e38adb7096f9a5` |
| `LICENSE` | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| `docs/REPRODUCE.md` | `4e4d2d58034954a4b9cd479ed9c6d606974eef36f909b38235494750e8dda6bd` |

`PROVENANCE.md` is also new, and cannot contain its own hash. `LICENSE` is the unmodified text from
<https://www.apache.org/licenses/LICENSE-2.0.txt>.

## Verification

**Of the private reference, with its earlier synthetic dataset.** The author ran all 591 automated tests, the type check and the build, and they
passed. The author also demonstrated milestone 10 in the browser and over HTTP, with a check before and after a restart. A coding agent ran and
reported the deliberate breaks. Two AI reviews examined the reports. These results belong to the reference, and are not transferred to this copy. The
author's separate verification of this copy is described below.

**Of an earlier draft of this copy, by the coding agent, in a restricted environment, on 13 December 2026.** That draft had the same runtime, renderer
and dependencies, but not the final fixtures, test text and documents.

| Check | Result |
|---|---|
| Type check | Passed |
| Build | Passed. The built interface was byte-identical to one built from the unmodified export |
| Automated tests | 555 of 591 passed. The other 36, all in `server.test.ts`, could not run, because the environment forbids opening a port (`listen EPERM`) |
| The ten milestones, called directly in the runtime on temporary data | As described in [docs/REPRODUCE.md](docs/REPRODUCE.md) |

**How the packages for those checks were installed.** `pnpm install --frozen-lockfile` was tried twice on the unmodified export, which has the
same `pnpm-lock.yaml`, with two locations for the package store. Both
attempts failed before installing anything, because the environment did not let pnpm open its store lock (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`). So that the checks
could run at all, the dependencies in `package.json` were installed with npm in a separate temporary folder, with installation scripts disabled.
The versions and integrity hashes of all 166 installed packages matched entries in `pnpm-lock.yaml`, which has 183. This is supplementary evidence about
the packages. It is **not a successful clean installation**, because npm is not the prescribed package manager and did not use the pnpm lockfile.

**Of the corrected copy, by the coding agent, before the author's verification.** Only checks that need no installed packages: files compared with the export, the structure of the fixtures
compared record by record, the subjects and counts quoted in `docs/REPRODUCE.md` and the expected test text compared with the fixtures, and a search for leftover references.

**Of the corrected copy, by the author, on 13 December 2026.** Two AI reviewers had approved proceeding to this step. The author worked in a separate
copy of these files, on their own computer, with Node.js 26.15.0 and pnpm 12.29.0.

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | Succeeded. Cached packages were reused, and pnpm's supply-chain policy checks of the lockfile passed |
| `pnpm typecheck` | Passed |
| `pnpm test` | All 591 tests in 21 files passed, including all 36 in `server.test.ts`, which use real HTTP connections |
| `pnpm build` | Passed |

The author then followed [docs/REPRODUCE.md](docs/REPRODUCE.md) in the browser. All ten milestones behaved as documented:

| Milestone | Observed |
|---|---|
| 1 Create | The application was created without authority |
| 2 Authorize | Email and calendar access were granted independently |
| 3 Operate | Four emails and three calendar events were displayed |
| 4 Disclose | The simulated disclosure of a public email was allowed. Confidential and mixed selections were denied |
| 5 Evolve | Version 2 kept the existing authority. Sending and its use were pending |
| 6 Enforce | Unauthorized simulated sending was denied. Drafting was suggested, which granted nothing |
| 7 Adapt | Version 3 replaced sending with drafting. Drafting was denied before the capability was approved, and again before its use was. Then exactly one draft was stored. The outbox stayed empty |
| 8 Revoke | Revoking `email.read` removed email access and both dependent use approvals. Calendar access remained. Approving `email.read` again restored email access, but not the use approvals |
| 9 Persist | Deletion removed the application and its permissions. The hashes of all four data files were unchanged |
| 10 Replace | The replacement got a different application ID and started at version 1 with no inherited authority. Email and calendar access each needed a new approval. The four data files were unchanged, and the draft kept the ID of the original application |

The author also stopped and restarted the runtime. The SHA-256 hashes of all eight files in `data/` and `state/` were the same before and after.

ChatGPT, an AI system, reviewed the author's screenshots and terminal output. It did not run the tests or the walkthrough itself. The evidence is kept
privately and is not part of this release.

**After that verification,** only `README.md` and this file were changed, to record it and to state the research contribution more clearly. The
code, fixtures, tests, dependencies and configuration are the ones that were verified.

**Not done for this copy.** The deliberate breaks were not repeated, so their results remain historical results of the reference. No result of the
GitHub Actions workflow is reported here.
