import { useState } from "react";
import type { AppSummary, DeletionStatus } from "../runtime/runtime.ts";
import type { DeletionReport } from "./shell-session.ts";

/** Trusted shell: deleting an app. Uses only runtime-written text, never a generated title or label. */

/** Two clicks: the first only shows the consequences. */
export function DeleteControl({ app, onDelete }: { app: AppSummary; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <p>
        <button onClick={() => setOpen(true)}>Delete this app…</button>
      </p>
    );
  }
  return (
    <div className="revoke">
      <DeletionConsequences app={app} />
      <button onClick={onDelete}>Delete {shortId(app.appId)}</button> <button onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

export function DeletionConsequences({ app }: { app: AppSummary }) {
  const uses = app.uses.filter((use) => use.status === "approved").map((use) => use.description);
  return (
    <>
      <p>
        <strong>Delete this app?</strong> <code>{app.appId}</code>, reviewed at v{app.version}.
      </p>
      <p>
        This removes <strong>the app</strong>: all its stored versions, including any made since you reviewed it, and all
        its permissions, including any approved since. It cannot be undone.
      </p>
      {app.grants.length === 0 ? (
        <p>It has no permissions now.</p>
      ) : (
        <>
          <p>Its permissions now:</p>
          <ul>
            {app.grants.map(({ capability, allowClasses }) => (
              <li key={capability}>
                <code>{capability}</code>
                {allowClasses && ` for: ${allowClasses.join(", ")}`}
              </li>
            ))}
            {uses.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
        </>
      )}
      <p>
        This does <strong>not</strong> delete <strong>your data</strong>. Emails, calendar, drafts and sent items stay as
        they are, including drafts this app created. Its activity history also stays.
      </p>
      <p>
        What was already sent to the provider cannot be taken back. The app's files leave the runtime's storage, but this is
        not secure erasure: the disk or your backups may keep traces.
      </p>
    </>
  );
}

const STATES: Record<DeletionStatus["state"], string> = {
  unfinished_with_authority:
    "The app is still stored, and so are its permissions. It can do nothing until the deletion is finished. You can still revoke its permissions.",
  unfinished_without_authority:
    "The app is still stored, without any permissions. It can do nothing until the deletion is finished.",
  cleanup_incomplete:
    "The app is deleted and has no permissions. Some of its old definition files remain in state/deleting. They cannot be used as an app.",
  deleted: "What is stored now shows that the app is deleted: it has no definitions, permissions or leftover files.",
  inconsistent:
    "What is stored for this app is inconsistent, for example permissions or old files without an app, or old files beside it. Nothing is repaired automatically: look at state/ yourself.",
};

/** Says what is known. A missing outcome is never presented as a success or a failure. */
export function DeletionNotice(props: {
  deletion: DeletionStatus;
  busy: boolean;
  onDelete: (version: number) => void;
  onCleanUp: () => void;
}) {
  const { deletion, busy, onDelete, onCleanUp } = props;
  const { appId, version, startedAt, state, outcome } = deletion;
  const unfinished = state === "unfinished_with_authority" || state === "unfinished_without_authority";
  return (
    <div role="alert">
      <p>
        {startedAt
          ? <>You asked to delete <code>{appId}</code>. The last attempt began at {startedAt}.{" "}
              {outcome === null ? "Its outcome was not recorded, which proves neither success nor failure. " : "Its outcome was recorded. "}</>
          : <>No request to delete <code>{appId}</code> is recorded. </>}
        {STATES[state]}
      </p>
      {unfinished && version !== null && (
        <button disabled={busy} onClick={() => onDelete(version)}>Delete {shortId(appId)} again</button>
      )}
      {state === "cleanup_incomplete" && (
        <button disabled={busy} onClick={onCleanUp}>Delete the old files of {shortId(appId)}</button>
      )}
    </div>
  );
}

/** Says what was actually removed, which can be more than the confirmation listed if the app had changed. */
export function DeletionMessage({ report }: { report: DeletionReport }) {
  if ("failure" in report) {
    return <p role="alert">Deletion of <code>{report.appId}</code>: {report.failure}.</p>;
  }
  if ("cleaned" in report) {
    return <p role="status">The old definition files of <code>{report.appId}</code> were deleted.</p>;
  }
  const { outcome, reviewedVersion, version, versionsRemoved, grantsRemoved, usesRemoved } = report.result;
  return (
    <div role="status">
      <p>
        Deleted: <code>{report.appId}</code>, with {versionsRemoved.map((item) => `v${item}`).join(", ")}. Your data is unchanged.
        {reviewedVersion !== version && ` The app had changed since you reviewed it, from v${reviewedVersion} to v${version}.`}
        {outcome === "cleanup_incomplete" && " Some of its old definition files remain."}
      </p>
      <p>{grantsRemoved.length === 0 ? "It had no permissions left to remove." : `Permissions removed: ${grantsRemoved.join(", ")}.`}</p>
      {usesRemoved.length > 0 && (
        <ul>
          {usesRemoved.map((use) => (
            <li key={use}>{use}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function shortId(appId: string): string {
  return appId.slice(0, 12);
}
