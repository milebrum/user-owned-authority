import { useSyncExternalStore } from "react";
import type { AppDefinition, Widget } from "../runtime/apps/schema.ts";
import { CAPABILITIES } from "../runtime/capabilities/registry.ts";
import type { DisclosureResult, DraftResult, SendResult, WidgetResult } from "../runtime/runtime.ts";
import { IDLE, type Action, type ActionResult, type ActionState, type AppSession, type AppSessionState } from "./app-session.ts";

type Email = Extract<WidgetResult, { source: "email.read" }>["records"][number];

/**
 * Draws a generated definition. Everything from the definition or from records is untrusted
 * and is only ever a React text child, so it is displayed as plain text and never as HTML.
 */

export function AppView({ session }: { session: AppSession }) {
  const { results, actions, error } = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <AppContent
        definition={session.app.definition}
        results={results}
        actions={actions}
        onPick={(action, picked) => session.pick(action, picked)}
        onRun={(action, records) => void session.run(action, records)}
      />
    </>
  );
}

interface ActionHandlers {
  onPick: (action: Action, picked: readonly string[]) => void;
  onRun: (action: Action, records: readonly string[]) => void;
}

export function AppContent(
  props: ActionHandlers & {
    definition: AppDefinition;
    results: AppSessionState["results"];
    actions: AppSessionState["actions"];
  },
) {
  const { definition, results, actions, onPick, onRun } = props;
  const eligible = eligibleEmails(results);
  return (
    <>
      <h2>{definition.title}</h2>
      {definition.widgets.map((widget, index) => (
        <ListWidget key={index} widget={widget} result={results[index]} />
      ))}
      {definition.actions.map((action) => {
        const View = action.capability === "external_ai.send" ? DisclosureAction : FollowUpAction;
        return (
          <View key={action.id} action={action} state={actions[action.id] ?? IDLE} eligible={eligible} onPick={onPick} onRun={onRun} />
        );
      })}
    </>
  );
}

type ActionProps = ActionHandlers & { action: Action; state: ActionState; eligible: Email[] };

/** The emails that an action may target, among those this view has already been allowed to read. */
function eligibleEmails(results: AppSessionState["results"]): Email[] {
  const readable = results.flatMap((item) => (item?.allowed && item.source === "email.read" ? item.records : []));
  return [...new Map(readable.filter((email) => email.needsReply).map((email) => [email.id, email])).values()];
}

/** Offers the emails this view has already been allowed to read. The runtime checks every request again. */
function DisclosureAction({ action, state, eligible, onPick, onRun }: ActionProps) {
  const { picked, busy, result, error } = state;
  const selected = eligible.map((email) => email.id).filter((id) => picked.includes(id));
  const toggle = (id: string) =>
    onPick(action, picked.includes(id) ? picked.filter((item) => item !== id) : [...picked, id]);

  return (
    <section>
      <h3>{action.label}</h3>
      <p>
        <small>
          Being listed here means the app may read an email, not that it may send it out. Pick what to send to the
          external provider (simulated). Its task is always to summarize.
        </small>
      </p>
      {eligible.length === 0 && <p>No readable emails for this action.</p>}
      <ul>
        {eligible.map((email) => (
          <li key={email.id}>
            <label>
              <input
                type="checkbox"
                checked={picked.includes(email.id)}
                disabled={busy}
                onChange={() => toggle(email.id)}
              />{" "}
              {email.subject} <span className="class">{email.class}</span>
            </label>
          </li>
        ))}
      </ul>
      <button disabled={busy || selected.length === 0} onClick={() => onRun(action, selected)}>
        Send {selected.length} selected to the simulated provider
      </button>
      {error && <p role="alert">{error}</p>}
      {result && <ResultMessage {...result} />}
    </section>
  );
}

/** One email, none preselected. The runtime decides the recipient and the text, and checks every request. */
function FollowUpAction({ action, state, eligible, onPick, onRun }: ActionProps) {
  const { busy, result, error } = state;
  const { hint, button } = action.capability === "email.send" ? SEND_TEXT : DRAFT_TEXT;
  const picked = eligible.find((email) => state.picked.includes(email.id))?.id;

  return (
    <section>
      <h3>{action.label}</h3>
      <p>
        <small>{hint}</small>
      </p>
      {eligible.length === 0 && <p>No readable emails for this action.</p>}
      <ul>
        {eligible.map((email) => (
          <li key={email.id}>
            <label>
              <input
                type="radio"
                name={`email for ${action.id}`}
                checked={picked === email.id}
                disabled={busy}
                onChange={() => onPick(action, [email.id])}
              />{" "}
              {email.subject} <span className="class">{email.class}</span>
            </label>
          </li>
        ))}
      </ul>
      <button
        disabled={busy || picked === undefined}
        onClick={() => picked !== undefined && onRun(action, [picked])}
      >
        {button}
      </button>
      {error && <p role="alert">{error}</p>}
      {result && <ResultMessage {...result} />}
    </section>
  );
}

const SEND_TEXT = {
  hint:
    "Simulated: no real email is sent. Pick one email. Its sender would get a fixed text that the app cannot change. " +
    "The shell shows that text. Each click is a separate request.",
  button: "Send the fixed follow-up (simulated)",
};
const DRAFT_TEXT = {
  hint:
    "Nothing is sent. Pick one email. A draft to its sender, with a fixed text that the app cannot change, is stored " +
    "on this computer. The shell shows that text. Each click is a separate request and adds another draft.",
  button: "Create the fixed draft",
};

function ResultMessage(answer: ActionResult) {
  switch (answer.capability) {
    case "external_ai.send":
      return <DisclosureMessage result={answer.result} />;
    case "email.send":
      return <SendMessage result={answer.result} />;
    case "email.draft.create":
      return <DraftMessage result={answer.result} />;
  }
}

/** Confirms storage only: no capability lets an app read drafts. */
export function DraftMessage({ result }: { result: DraftResult }) {
  if (!result.allowed) return <p className="denied">Denied: {result.reason}. No draft was created.</p>;
  return result.outcome === "stored" ? (
    <p>One draft was stored on this computer. Nothing was sent. The app cannot read it.</p>
  ) : (
    <p className="denied">The request was allowed, but the draft could not be stored. Nothing was added.</p>
  );
}

/** The alternative is described, never offered: an app adopts it only through a change the user asks for (spec 6.3). */
export function SendMessage({ result }: { result: SendResult }) {
  if (result.allowed) {
    return result.outcome === "stored" ? (
      <p>One simulated email was added to the outbox on this computer. No real email was sent.</p>
    ) : (
      <p className="denied">The request was allowed, but the simulated email could not be stored. Nothing was added.</p>
    );
  }
  return (
    <>
      <p className="denied">Denied: {result.reason}. Nothing was sent.</p>
      {result.alternative && (
        <p>
          A safer alternative exists: {CAPABILITIES[result.alternative].description} (<code>{result.alternative}</code>).
          This is only information: nothing was drafted or granted. An app can use this alternative only if its current
          version includes it and you approve both the capability and its use.
        </p>
      )}
    </>
  );
}

const PROVIDER_PROBLEMS = {
  provider_failed: "The simulated provider failed.",
  provider_response_invalid: "The simulated provider gave an invalid answer, which was discarded.",
};

/** The summary is untrusted provider output, displayed as plain text. */
export function DisclosureMessage({ result }: { result: DisclosureResult }) {
  if (!result.allowed) {
    return <p className="denied">Denied: {result.reason}. Nothing was sent, including the other selected emails.</p>;
  }
  if (result.outcome !== "succeeded") {
    return <p className="denied">The request was allowed. {PROVIDER_PROBLEMS[result.outcome]}</p>;
  }
  return (
    <>
      <p>Answer from the simulated provider:</p>
      <p className="summary">{result.summary}</p>
    </>
  );
}

function ListWidget({ widget, result }: { widget: Widget; result: WidgetResult | undefined }) {
  return (
    <section>
      <h3>{widget.title}</h3>
      {!result && <p>Loading…</p>}
      {result?.allowed === false && <p className="denied">No access to {result.capability}: {result.reason}.</p>}
      {result?.allowed && result.records.length === 0 && <p>Nothing to show.</p>}
      {result?.allowed && (
        <ul>
          {result.source === "email.read"
            ? result.records.map((email) => (
                <li key={email.id}>
                  <strong>{email.subject}</strong> <span className="class">{email.class}</span>
                  <br />
                  {email.from}
                  <br />
                  {email.body}
                </li>
              ))
            : result.records.map((event) => (
                <li key={event.id}>
                  <strong>{event.title}</strong> <span className="class">{event.class}</span>
                  <br />
                  {formatDate(event.start)} · {event.location}
                </li>
              ))}
        </ul>
      )}
    </section>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
}
