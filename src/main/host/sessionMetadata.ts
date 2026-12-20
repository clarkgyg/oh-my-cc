/** Native Claude Code metadata value together with when it was observed. */
export interface StampedValue<T> {
  value?: T
  at?: number
}

/**
 * Pick the effective value between what Claude Code recorded in its local
 * session and an explicit selection made in this app that Claude Code may not
 * have observed yet.
 *
 * - A native value beats a legacy app copy that has no timestamp (the app copy
 *   is only a fallback for sessions Claude Code does not know about).
 * - A local selection is "pending" only when it was made after the last native
 *   record; after the next turn Claude's own value takes over.
 * - `at` missing on a pending selection (legacy data) behaves like a fallback.
 */
export function resolveMetadatum<T>(native: StampedValue<T>, local: StampedValue<T>): T | undefined {
  if (local.value !== undefined && local.at != null) {
    if (native.value === undefined) return local.value
    if (native.at == null || local.at > native.at) return local.value
    return native.value
  }
  return native.value !== undefined ? native.value : local.value
}

/** True once the native record proves it has observed (or moved past) the local selection. */
export function isLocalSelectionSuperseded<T>(native: StampedValue<T>, local: StampedValue<T>): boolean {
  if (local.value === undefined) return false
  if (native.value === undefined) return false
  if (local.at == null) return true
  if (local.value === native.value) return true
  return native.at != null && native.at >= local.at
}
