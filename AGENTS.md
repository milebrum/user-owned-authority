# Instructions for coding agents

> These are the instructions that a coding agent worked under while it built Experiment 001. They are published as
> part of the method, and still apply to contributions. They were lightly edited for publication, as described in
> [PROVENANCE.md](PROVENANCE.md). The experiment is complete, so references to steps describe how it was built.

This repository contains **Experiment 001**, specified in `docs/EXPERIMENT-001.md`. Read that file in full before
writing any code, and treat it as the source of truth.

These instructions govern how you develop the software. They are not the security
mechanism of the experiment: the runtime must enforce its invariants regardless of whether
any model, including you, follows instructions.

## Scope

- Build only what `docs/EXPERIMENT-001.md` describes. If something seems missing or contradictory, stop and ask; do not invent features.
- Keep the existing stack and the step order in section 8.
- The specification can be ahead of the code. Its status line and sections 19 and 21–28 say what is implemented. Do not implement a later rule early, or describe it as working.
- Synthetic data only. Simulated sending only (`data/outbox.json`). No real email integration.

## Invariants you must not break

1. **Mediation.** Every application-initiated read, action and disclosure requires a policy engine check. User-initiated generation is the only other path: it goes through the trusted egress gateway and is logged first. Applications can never start it.
2. **Declarative apps.** Generated applications are JSON definitions validated with a strict Zod schema. Never `eval`, `new Function`, dynamic `import` or execute generated code.
3. **Untrusted model output.** Treat every model response and generated definition as untrusted input.
4. **No stored data to the generator.** Generation and modification calls receive only the user's request, the schema, the capability catalog and, for modifications, the current validated definition.
5. **Requests are not grants.** Only trusted operations from the trusted shell (approve, revoke, delete) change `state/permissions.json`. The runtime may also remove, never add, authority: a grant when a new version stops requesting the capability and, from step 5, a use approval when its use or capability is dropped. From step 5, Action and Disclosure need an approved use as well as a grant, and equivalence is never decided by generated IDs or labels (R1–R3, section 6.1). Generated apps can never reach those endpoints.
6. **Runtime-owned identity and classification.** The runtime assigns app IDs and versions, and reads data classes only from the data store. Reject definitions or requests that try to supply either.
7. **Mediated external egress.** Only `runtime/egress/` contacts external services. Do not use global `fetch`, `XMLHttpRequest` or `WebSocket` elsewhere, except the two loopback exceptions named in I5 of the spec.
8. **Data outlives apps.** Deleting an app never modifies `data/`. Nothing at run time modifies `fixtures/`, and starting the runtime never changes existing `data/` or `state/`.
9. **Default deny and full logging.** Missing grant means denied. Log every check and trusted operation to `state/activity.json`. Log refusals that happen before a policy decision with fixed reason codes, never request-supplied text (see R7).

## Never

- Commit API keys, `.env` files, or any private or personal material. Keep `.env` and `private/` in `.gitignore`.
- Weaken a security invariant to make a failing test pass. If a test and an invariant conflict, stop and report it.
- Add telemetry, analytics or any network call not described in the spec.
- Bind the server to anything other than `127.0.0.1`. The prototype has no authentication.

## How to work

- TypeScript, strict mode. Policy engine as pure functions.
- Write the Vitest test for each step in section 8 (including the disclosure matrix and the architecture test) before or alongside its implementation. Tests use `StubProvider`, never a real API.
- Small commits, one step at a time, with clear messages.
- Ask before adding a dependency beyond: react, react-dom, vite, zod, vitest, typescript, an HTTP framework (express or hono), and one LLM SDK.
- After each step, report which acceptance tests pass, fail or are not yet implemented.
- Keep the README honest: say what works, what is simulated, what is tested, and what is not claimed (section 9 of the spec).
