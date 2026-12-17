import type { Rolldown } from "tsdown"

/** Whether one of Rolldown's log entries says a pure annotation sits where the bundler cannot use it. */
export const isUnusableAnnotation = (log: Rolldown.RolldownLog): boolean => log.code === "INVALID_ANNOTATION"

/**
 * Fails the build where Rolldown would only warn. A pure annotation it cannot use — one that does
 * not sit directly before a call or a `new` expression — is ignored, so the export it was written
 * for stays in every bundle that keeps the module. Rolldown says so on every build, with the file
 * and line, as a warning nobody reads; this plugin makes that one warning a failed build, through
 * Rolldown's own error, so the frame stays in the message.
 *
 * Rolldown's verdict is the gate: nothing here reads the source, so there is no grammar to keep in
 * step with the bundler. Every `tsdown.config.ts` lists the plugin, and `test/gates.test.ts` holds
 * them to it. The quicker check in `pnpm test` that reads the source is still there; where the two
 * disagree, this one is right.
 */
export const strictAnnotations: Rolldown.Plugin = {
  name: "friday-friday:strict-annotations",
  onLog(_level, log) {
    if (isUnusableAnnotation(log)) this.error(log)
  }
}
