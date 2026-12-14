/**
 * What is known about a deletion (spec 6.5), as a pure function. It looks only at what is stored.
 * Whether an outcome was logged is deliberately not an input: a missing one proves nothing.
 */

/** `other` is anything that is not what the runtime itself would have stored there. */
export interface StoredAppState {
  /** In `state/apps/`. `app` is a real folder with at least one version. */
  active: "none" | "app" | "other";
  /** In `state/deleting/`. `folder` is a real folder. */
  leftover: "none" | "folder" | "other";
  /** `empty` is an entry that holds no grants, for example after everything was revoked. */
  permissions: "none" | "empty" | "some";
}

export type DeletionState =
  | "not_requested"
  | "unfinished_with_authority"
  | "unfinished_without_authority"
  | "cleanup_incomplete"
  | "deleted"
  | "inconsistent";

/** `requested`: the log holds an intention to delete this app. */
export function assessDeletion(requested: boolean, stored: StoredAppState): DeletionState {
  const { active, leftover, permissions } = stored;
  if (!requested) {
    return leftover === "none" && (active !== "none" || permissions === "none") ? "not_requested" : "inconsistent";
  }
  if (active === "app" && leftover === "none") {
    return permissions === "some" ? "unfinished_with_authority" : "unfinished_without_authority";
  }
  if (active === "none" && permissions === "none") {
    if (leftover === "none") return "deleted";
    if (leftover === "folder") return "cleanup_incomplete";
  }
  return "inconsistent";
}
