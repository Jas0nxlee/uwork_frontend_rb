/**
 * Workspace titles and distinguishing paths, shared by the Host that creates the
 * directory and by browser consumers that label the resulting row. A pure fold
 * with no imports, so client bundles inline it instead of requesting a
 * module-table row this package does not publish.
 * @module @deepseek-ai/dsh-api-workspace-controller/default-workspace
 */

/**
 * Leaf directory name of the first-use Workspace under
 * `<Documents>/deepseek-harness`. Language-neutral, so one installation keeps
 * one on-disk path across language switches. The registry derives the initial
 * title from this same segment, which is the title
 * {@link workspaceDisplayTitle} recognizes as automatic.
 */
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

/**
 * The text one Workspace is labeled with. A Workspace still carrying the
 * automatic first-use title reads as the caller's localized default name; every
 * other title reads verbatim in every language. A title the user typed as
 * exactly {@link DEFAULT_WORKSPACE_DIRECTORY} is labeled as the default too;
 * nothing else depends on the distinction.
 * @param title - stored Workspace title.
 * @param localizedDefault - the default Workspace name in the active language.
 * @returns the title to display.
 */
export function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}

/**
 * Map each Workspace whose display title another listed Workspace shares to
 * the shortest run of trailing path segments that no other same-titled
 * Workspace's path ends with, keeping the path's own separators. Workspaces
 * with a unique title get no entry.
 * @param workspaces - id, display title, and canonical path of each listed Workspace.
 * @returns distinguishing suffix by Workspace id.
 */
export function distinguishingPathSuffixes<Id>(
  workspaces: readonly { readonly id: Id; readonly title: string; readonly path: string }[],
): ReadonlyMap<Id, string> {
  // Segments and the separators between them alternate: `/a/b` → ['', '/', 'a', '/', 'b'].
  const rows = workspaces.map(workspace => ({ ...workspace, parts: workspace.path.split(/([\\/])/) }))
  const suffix = (parts: readonly string[], count: number): string => parts.slice(-(2 * count - 1)).join('')
  const suffixes = new Map<Id, string>()
  for (const row of rows) {
    const peers = rows.filter(other => other !== row && other.title === row.title)
    if (peers.length === 0) continue
    let count = 1
    // A root path (`/`, `C:\`) ends in an empty segment; grow past it.
    while (2 * count - 1 < row.parts.length && (suffix(row.parts, count) === '' || peers.some(peer => suffix(peer.parts, count) === suffix(row.parts, count)))) count++
    suffixes.set(row.id, suffix(row.parts, count))
  }
  return suffixes
}
