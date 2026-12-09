export {
  type QuarantineActionResult,
  type QuarantineContext,
  quarantineItem,
  restoreItem,
} from "./actions.js";
export {
  defaultManifestPath,
  defaultQuarantineDir,
  inspectQuarantineConsistency,
  QUARANTINE_MANIFEST_VERSION,
  type QuarantineConsistencyIssue,
  type QuarantineEntry,
  type QuarantineManifest,
  type QuarantineMechanism,
  readQuarantineManifest,
  withQuarantineManifestLock,
  writeFileAtomic,
  writeQuarantineManifest,
} from "./manifest.js";
