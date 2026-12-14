import { useEffect, useState, useSyncExternalStore } from "react";
import type { UnresolvedChange } from "../runtime/runtime.ts";
import { Activity } from "./Activity.tsx";
import { AppView } from "./AppView.tsx";
import { appApi, shellApi } from "./api.ts";
import { DeleteControl, DeletionMessage, DeletionNotice } from "./Deletion.tsx";
import { Permissions } from "./Permissions.tsx";
import { ShellSession, type RevocationReport, type ShellState } from "./shell-session.ts";

const EXAMPLE_REQUEST = "Make me an app that shows emails I need to answer and my week.";
const EXAMPLE_CHANGE = "Also automatically follow up with people who haven't replied.";

/** Trusted shell: creation, changes, approvals, revocation, deletion and the activity log. Never driven by a definition. */
export function Shell() {
  const [session] = useState(() => new ShellSession({ shell: shellApi, app: appApi }));
  const [request, setRequest] = useState(EXAMPLE_REQUEST);
  useEffect(() => void session.start(), [session]);
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const { catalog, apps, selectedId, activity, unresolved, deletions, current, working, revoking, deleting, error, revocation, deletion, view } = state;
  const selected = apps.find((app) => app.appId === selectedId);
  const blocked = selected !== undefined && session.isBlocked(selected.appId);

  return (
    <main>
      <div className="shell">
        <h1>MILENA OS <small>trusted shell</small></h1>
        {error && <p role="alert">{error}</p>}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void session.create(request);
          }}
        >
          <label htmlFor="request">What app do you need?</label>
          <textarea id="request" rows={3} maxLength={2000} value={request} onChange={(event) => setRequest(event.target.value)} />
          <p>
            When you click Create app, your request is sent to the app generator exactly as written, so leave
            out anything sensitive. Your emails and events are not attached. (This build uses a local stub, not a real AI.)
          </p>
          <button disabled={working || revoking || deleting}>Create app</button>
        </form>

        {(apps.length > 1 || (apps.length === 1 && !selected)) && (
          <label>
            App{" "}
            <select value={selected?.appId ?? ""} onChange={(event) => session.select(event.target.value)}>
              {!selected && <option value="" disabled>Choose an app</option>}
              {apps.map((app) => (
                <option key={app.appId} value={app.appId}>{app.definition.title} ({app.appId.slice(0, 12)})</option>
              ))}
            </select>
          </label>
        )}

        <UnresolvedChanges changes={unresolved} />

        {deletions.map((item) => (
          <DeletionNotice
            key={item.appId}
            deletion={item}
            busy={!current}
            onDelete={(version) => void session.deleteApp({ appId: item.appId, version })}
            onCleanUp={() => void session.cleanUpDeletion(item.appId)}
          />
        ))}

        {revocation && <RevocationMessage report={revocation} />}
        {deletion && <DeletionMessage report={deletion} />}
        {!current && <NotCurrent revoking={revoking} deleting={deleting} onReload={() => void session.refresh()} />}

        {current && selected && catalog && (
          <>
            <Permissions
              app={selected}
              catalog={catalog}
              working={working || blocked}
              onApprove={(capability) => void session.approve(selected, capability)}
              onApproveDisclosure={(allowClasses) => void session.approveDisclosure(selected, allowClasses)}
              onApproveUse={(use) => void session.approveUse(selected, use.actionId)}
              onRevoke={(capability) => void session.revoke(selected, capability)}
            />
            {!blocked && (
              <>
                <ChangeApp key={selected.appId} working={working} onChange={(text) => void session.modify(selected, text)} />
                <DeleteControl key={`delete ${selected.appId} v${selected.version}`} app={selected} onDelete={() => void session.deleteApp(selected)} />
              </>
            )}
          </>
        )}

        <section>
          <h2>Activity</h2>
          <Activity entries={activity} />
        </section>
      </div>

      <div className="app">
        <p className="banner">Generated app · titles and labels below were written by the generator</p>
        {view ? <AppView session={view} /> : <p>{emptyView(state, blocked)}</p>}
      </div>
    </main>
  );
}

export function emptyView({ current, apps }: Pick<ShellState, "current" | "apps">, blocked: boolean): string {
  if (!current) return "Nothing is shown until the current permissions are loaded.";
  if (blocked) return "You asked to delete this app, so it is not shown.";
  return apps.length > 0 ? "No app is selected." : "No app yet.";
}

/** Shown instead of permissions that may be out of date. */
export function NotCurrent(props: { revoking: boolean; deleting?: boolean; onReload: () => void }) {
  const { revoking, deleting = false, onReload } = props;
  if (revoking) return <p>Revoking…</p>;
  if (deleting) return <p>Deleting…</p>;
  return (
    <p>
      The current permissions are not loaded. <button onClick={onReload}>Load them</button>
    </p>
  );
}

/** Says what the revocation did, which can be more than its confirmation listed if the app had changed. */
export function RevocationMessage({ report }: { report: RevocationReport }) {
  if ("failure" in report) {
    return <p role="alert">Revocation for <code>{report.appId}</code>: {report.failure}.</p>;
  }
  const { outcome, capability, reviewedVersion, version, grantRemoved, usesRemoved } = report.result;
  return (
    <div role="status">
      <p>
        {outcome === "nothing_to_revoke" ? "There was nothing to revoke: " : grantRemoved ? "Revoked: " : "It was not granted, and the approvals that depended on it were removed: "}
        <code>{capability}</code> for <code>{report.appId}</code>.
        {reviewedVersion !== version && ` The app had changed since you reviewed it, from v${reviewedVersion} to v${version}.`}
      </p>
      {usesRemoved.length > 0 && (
        <>
          <p>These approved uses were removed:</p>
          <ul>
            {usesRemoved.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** A missing outcome is reported as unknown, never as a failure or a success. */
export function UnresolvedChanges({ changes }: { changes: readonly UnresolvedChange[] }) {
  return changes.map(({ changeId, appId, fromVersion, version, startedAt }) => (
    <p key={changeId} role="alert">
      A change of <code>{appId}</code> from v{fromVersion} to v{version} started at {startedAt} and its outcome was
      not recorded, so it is unknown. The new version may or may not have been stored, and permissions may have been
      removed. Nothing is restored automatically. If the app still exists, the version and permissions shown for it are the
      ones in force.
    </p>
  ));
}

export function ChangeApp({ onChange, working = false }: { onChange: (request: string) => void; working?: boolean }) {
  const [request, setRequest] = useState(EXAMPLE_CHANGE);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onChange(request);
      }}
    >
      <h2>Change this app</h2>
      <label htmlFor="change">What should be different?</label>
      <textarea id="change" rows={3} maxLength={2000} value={request} onChange={(event) => setRequest(event.target.value)} />
      <p>
        Your request is sent to the app generator exactly as written, with the app's current definition. Your emails,
        events and permissions are not attached. A change never adds permissions: anything new needs your approval,
        and what the app no longer needs is removed.
      </p>
      <p>
        Automatic execution is not supported. Even if you ask for something automatic, the app can only offer a
        button that starts the action manually.
      </p>
      <button disabled={working}>Change app</button>
    </form>
  );
}
