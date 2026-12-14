import type { ActivityEntry } from "../runtime/activity/log.ts";
import type { Capability, CapabilityId } from "../runtime/capabilities/registry.ts";
import type { DataClass } from "../runtime/data/classes.ts";
import type { AppSummary, CleanupResult, DeletionResult, DeletionStatus, DisclosureResult, DraftResult, RevocationResult, SendResult, UnresolvedChange, WidgetResult } from "../runtime/runtime.ts";

/** The runtime answered that it refused or failed, so its message says what happened. */
export class RuntimeAnswerError extends Error {}

/** The only renderer file that may use fetch, and only for the loopback API. */
async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    `/api/${path}`,
    body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
  const result = await response.json();
  if (!response.ok) throw new RuntimeAnswerError(result.error);
  return result;
}

/** Used only by the trusted shell. */
export const shellApi = {
  capabilities: () => call<Record<CapabilityId, Capability>>("shell/capabilities"),
  apps: () => call<AppSummary[]>("shell/apps"),
  activity: () => call<ActivityEntry[]>("shell/activity"),
  create: (request: string) => call<AppSummary>("shell/apps", { request }),
  modify: (appId: string, request: string) => call<AppSummary>(`shell/apps/${appId}/versions`, { request }),
  unresolvedChanges: () => call<UnresolvedChange[]>("shell/unresolved-changes"),
  // `version` is always the one shown to the user. If the app has changed, the runtime refuses an approval, but not a revocation.
  approve: (appId: string, version: number, capability: CapabilityId) =>
    call<AppSummary>(`shell/apps/${appId}/approvals`, { version, capability }),
  approveDisclosure: (appId: string, version: number, allowClasses: DataClass[]) =>
    call<AppSummary>(`shell/apps/${appId}/disclosure-approvals`, { version, allowClasses }),
  /** `action` only locates the use in that version. The runtime derives what is approved. */
  approveUse: (appId: string, version: number, action: string) =>
    call<AppSummary>(`shell/apps/${appId}/use-approvals`, { version, action }),
  revoke: (appId: string, version: number, capability: CapabilityId) =>
    call<RevocationResult>(`shell/apps/${appId}/revocations`, { version, capability }),
  deletions: () => call<DeletionStatus[]>("shell/deletions"),
  /** Like a revocation, accepted also if the app has changed. Covers the whole app, and never user data. */
  deleteApp: (appId: string, version: number) => call<DeletionResult>(`shell/apps/${appId}/deletion`, { version }),
  cleanUpDeletion: (appId: string) => call<CleanupResult>(`shell/deletions/${appId}/cleanup`, {}),
};

/** Used by the generated app view. */
export const appApi = {
  readWidget: (appId: string, widget: number) => call<WidgetResult>(`apps/${appId}/read`, { widget }),
  disclose: (appId: string, action: string, records: string[]) =>
    call<DisclosureResult>(`apps/${appId}/disclose`, { action, records }),
  send: (appId: string, action: string, record: string) =>
    call<SendResult>(`apps/${appId}/send`, { action, record }),
  draft: (appId: string, action: string, record: string) =>
    call<DraftResult>(`apps/${appId}/draft`, { action, record }),
};
