import { useState } from "react";
import type { Capability, CapabilityId } from "../runtime/capabilities/registry.ts";
import { DATA_CLASSES, type DataClass } from "../runtime/data/classes.ts";
import type { AppSummary, RevocationPreview, UseSummary } from "../runtime/runtime.ts";

const DIMENSION_HINTS: Record<Capability["dimension"], string> = {
  Knowledge: "Shows this data in the app, on this computer. Does not allow sending it out.",
  Action: "Needed before the app can do this, together with an approval of the specific use below.",
  Disclosure:
    "Needed before data can leave this computer, together with an approval of the specific use below. Limited to the classes you choose.",
};

/**
 * Trusted shell: what the current version requests and what the user approved. Uses only
 * runtime-written text, never a generated title, label or ID.
 */
export function Permissions(props: {
  app: AppSummary;
  catalog: Record<CapabilityId, Capability>;
  onApprove: (capability: CapabilityId) => void;
  onApproveDisclosure: (allowClasses: DataClass[]) => void;
  onApproveUse: (use: UseSummary) => void;
  onRevoke: (capability: CapabilityId) => void;
  /** An approval or change is running. Revoking stays possible. */
  working?: boolean;
}) {
  const { app, catalog, working = false } = props;
  return (
    <section>
      <h2>Permissions</h2>
      <p><code>{app.appId}</code> · v{app.version}</p>
      <ul>
        {app.definition.requests.map((capability) => {
          const { dimension, description } = catalog[capability];
          const pending = app.pending.includes(capability);
          const revocable = app.revocable.find((preview) => preview.capability === capability);
          return (
            <li key={capability}>
              <strong>{dimension}</strong>: {description} <code>{capability}</code>
              <br />
              <small>{DIMENSION_HINTS[dimension]}</small>
              <br />
              {dimension === "Disclosure" ? (
                <DisclosureApproval
                  key={`${app.appId} v${app.version}`}
                  app={app}
                  working={working}
                  onApprove={props.onApproveDisclosure}
                />
              ) : !pending ? (
                "Granted"
              ) : (
                <>
                  {capability === "email.read" && (
                    <UseList
                      title="Approving this also lets these uses, which you approved, work on your emails:"
                      uses={app.uses.filter((use) => use.status === "approved" && use.source === capability).map((use) => use.description)}
                    />
                  )}
                  <button disabled={working} onClick={() => props.onApprove(capability)}>Approve</button>
                </>
              )}
              {app.uses
                .filter((use) => use.capability === capability)
                .map((use) => (
                  <UseApproval
                    key={use.actionId}
                    use={use}
                    capabilityPending={pending}
                    sourcePending={app.pending.includes(use.source)}
                    working={working}
                    onApprove={() => props.onApproveUse(use)}
                  />
                ))}
              {revocable && (
                <RevokeControl
                  key={`revoke ${app.appId} v${app.version}`}
                  app={app}
                  preview={revocable}
                  capability={catalog[capability]}
                  onRevoke={() => props.onRevoke(capability)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Separate from the capability: neither approval implies the other. */
function UseApproval(props: {
  use: UseSummary;
  capabilityPending: boolean;
  sourcePending: boolean;
  working: boolean;
  onApprove: () => void;
}) {
  const { use, capabilityPending, sourcePending, working, onApprove } = props;
  return (
    <div className="use">
      <strong>Use</strong>: {use.description}
      <br />
      {use.status === "approved" ? (
        "Use approved"
      ) : use.status === "undefined" ? (
        "Use pending. No approval is available."
      ) : capabilityPending ? (
        "Use pending. Approve the capability first."
      ) : (
        <button disabled={working} onClick={onApprove}>Approve this use</button>
      )}
      {sourcePending && use.status !== "undefined" && (
        <p>
          <small>This use cannot work until you also approve <code>{use.source}</code>.</small>
        </p>
      )}
    </div>
  );
}

/** `uses` are trusted descriptions. */
function UseList({ title, uses, none }: { title: string; uses: string[]; none?: string }) {
  if (uses.length === 0) return none ? <p>{none}</p> : null;
  return (
    <>
      <p>{title}</p>
      <ul>
        {uses.map((use) => (
          <li key={use}>{use}</li>
        ))}
      </ul>
    </>
  );
}

/** Only `public` starts selected. Approving replaces the earlier classes with exactly these. */
export function DisclosureApproval(props: {
  app: AppSummary;
  working?: boolean;
  onApprove: (allowClasses: DataClass[]) => void;
}) {
  const [selected, setSelected] = useState<DataClass[]>(["public"]);
  const uses = props.app.uses.filter((use) => use.capability === "external_ai.send" && use.status === "approved");
  const granted = props.app.grants.find((grant) => grant.capability === "external_ai.send")?.allowClasses;

  const toggle = (dataClass: DataClass) =>
    setSelected(DATA_CLASSES.filter((item) => selected.includes(item) !== (item === dataClass)));

  return (
    <fieldset>
      <legend>{granted ? `Granted for: ${granted.join(", ")}` : "Not granted"}</legend>
      {DATA_CLASSES.map((dataClass) => (
        <label key={dataClass}>
          <input type="checkbox" checked={selected.includes(dataClass)} onChange={() => toggle(dataClass)} />{" "}
          {dataClass}{" "}
        </label>
      ))}
      <br />
      <button disabled={props.working || selected.length === 0} onClick={() => props.onApprove(selected)}>
        {granted ? "Replace with selected classes" : "Approve selected classes"}
      </button>
      <UseList
        title="The classes you approve here apply to these approved uses:"
        uses={uses.map((use) => use.description)}
        none="You have approved no use of this yet. Approving classes does not approve one, so nothing can be sent."
      />
      <p>
        <small>
          Sends the subject and full text of emails you pick, which may still identify people. Sender, date and
          class are not attached. Emails without a valid class are never sent. The external provider is simulated
          in this build: nothing leaves this computer.
        </small>
      </p>
    </fieldset>
  );
}

const LOSES: Record<Capability["dimension"], string> = {
  Knowledge: "From its next request, this app can no longer read this data or use it.",
  Action: "From its next request, this app can no longer do this.",
  Disclosure: "From its next request, this app can no longer send anything out. The data classes you chose are removed too.",
};

/** Two clicks: the first only shows the consequences. */
function RevokeControl(props: { app: AppSummary; preview: RevocationPreview; capability: Capability; onRevoke: () => void }) {
  const { app, preview, capability, onRevoke } = props;
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <p>
        <button onClick={() => setOpen(true)}>{preview.granted ? "Revoke…" : "Remove dependent approvals…"}</button>
      </p>
    );
  }
  return (
    <div className="revoke">
      <RevocationConsequences app={app} preview={preview} capability={capability} />
      <button onClick={onRevoke}>Revoke now</button> <button onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

/** Runtime-written text only. The uses come from the function that removes them. */
export function RevocationConsequences(props: { app: AppSummary; preview: RevocationPreview; capability: Capability }) {
  const { app, preview, capability } = props;
  const classes = app.grants.find((grant) => grant.capability === "external_ai.send")?.allowClasses;
  return (
    <>
      <p>
        <strong>Revoke: {capability.description}</strong> <code>{preview.capability}</code>
        <br />
        For <code>{app.appId}</code>, reviewed at v{app.version}.
      </p>
      <p>{preview.granted ? LOSES[capability.dimension] : "This is not granted now. Revoking removes the approvals that depend on it."}</p>
      <UseList
        title="These approved uses are also removed. They stay removed if you approve this again, until you approve each one:"
        uses={preview.uses}
      />
      <p>
        The app's other permissions stay as they are
        {classes && preview.capability !== "external_ai.send" && `, including the classes allowed for external disclosure: ${classes.join(", ")}`}.
      </p>
      <p>
        This does not undo what was already done: data already shown, sent to the provider, or stored, such as drafts.
        If the app changes before you confirm, the revocation still applies, and the shell then lists what was removed.
      </p>
    </>
  );
}
