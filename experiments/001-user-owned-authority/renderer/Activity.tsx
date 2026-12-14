import type { ActivityEntry } from "../runtime/activity/log.ts";

type Removed = Extract<ActivityEntry, { kind: "deletion" }>["toRemove"];

const items = (removed: Removed) =>
  removed.map(({ capability, use }) => (use ? `use of ${capability}` : capability)).join(", ") || "no permissions";
const versions = (numbers: readonly number[]) => numbers.map((number) => `v${number}`).join(", ") || "no versions";

/** Every entry is drawn from its own fields, so it stays readable when its app no longer exists. */
export function Activity({ entries }: { entries: readonly ActivityEntry[] }) {
  return (
    <ol className="activity">
      {entries.toReversed().map((entry, index) => (
        <li key={entries.length - index} className={"decision" in entry ? entry.decision : undefined}>
          {entry.timestamp.slice(11, 19)} {"decision" in entry && `${entry.decision} · `}{("operation" in entry && entry.operation) || entry.kind}
          {entry.capability && ` · ${entry.capability}`}
          <br />
          {entry.reason}
          {"alternative" in entry && entry.alternative && ` (suggested alternative: ${entry.alternative})`}
          {"reviewedVersion" in entry && ` (reviewed v${entry.reviewedVersion}, current v${entry.version})`}
          {"toRemove" in entry && `: ${items(entry.toRemove)}`}
          {"versionsToRemove" in entry && `; ${versions(entry.versionsToRemove)}`}
          {"removed" in entry && entry.removed && `: removed ${items(entry.removed)}`}
          {"versionsRemoved" in entry && entry.versionsRemoved && `; ${versions(entry.versionsRemoved)}`}
          {(entry.kind.startsWith("deletion") || entry.kind.startsWith("cleanup")) && <> <code>{entry.appId}</code></>}
          {"fromVersion" in entry && `: v${entry.fromVersion} to v${entry.version}`}
          {"approvedClasses" in entry && entry.approvedClasses && `: ${entry.approvedClasses.join(", ")}`}
          {"approvedUse" in entry && entry.approvedUse && `: ${Object.values(entry.approvedUse).join(", ")}`}
          {"removedUse" in entry && entry.removedUse && `: ${Object.values(entry.removedUse).join(", ")}`}
        </li>
      ))}
    </ol>
  );
}
