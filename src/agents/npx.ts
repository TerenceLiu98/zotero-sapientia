import { logWarn } from "../utils/log";
import { defaultWorkspace } from "./launch";

/** The npx arguments that run `bin` from the package `spec`, installed in `cache`. */
export function npxArgs(cache: string, spec: string, bin: string): string[] {
  return [`--cache=${cache}`, "--yes", `--package=${spec}`, "--", bin];
}

const launches = new Map<string, { ready: Promise<void>; users: number }>();

/** Share cleanup and protect the package until every process using it exits. */
export async function prepareNpxLaunch(
  args: string[],
): Promise<(() => void) | undefined> {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const value = (name: string) =>
    options.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
  const cache = value("--cache");
  const spec = value("--package");
  if (!cache || !spec || !PathUtils.isAbsolute(cache)) return;
  const versionAt = spec.indexOf("@", 1);
  const name = versionAt === -1 ? spec : spec.slice(0, versionAt);
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) return;

  // Different versions and cache path aliases can share the same unpacked name.
  const launch = launches.get(name) ?? {
    ready: removeUnfinishedInstalls(cache, name).catch((error) =>
      logWarn("Could not inspect the adapter cache", error),
    ),
    users: 0,
  };
  launches.set(name, launch);
  launch.users++;
  await launch.ready;
  return () => {
    if (--launch.users === 0) launches.delete(name);
  };
}

/**
 * npx treats a package as installed as soon as its directory is there, even
 * if interrupted before linking its executable. npm writes package.json last.
 */
async function removeUnfinishedInstalls(
  cache: string,
  name: string,
): Promise<void> {
  if (!(await IOUtils.exists(cache))) return;
  const workspace = Zotero.File.pathToFile(
    PathUtils.normalize(defaultWorkspace()),
  );
  const folder = Zotero.File.pathToFile(PathUtils.normalize(cache));
  if (workspace.equals(folder) || !workspace.contains(folder)) return;
  const root = PathUtils.join(folder.path, "_npx");
  if (Zotero.File.pathToFile(root).isSymlink()) return;

  const installs = await IOUtils.getChildren(root).catch(() => []);
  await Promise.all(
    installs.map(async (dir) => {
      if (
        Zotero.File.pathToFile(dir).isSymlink() ||
        (await IOUtils.exists(PathUtils.join(dir, "package.json"))) ||
        !(await IOUtils.exists(
          PathUtils.join(dir, "node_modules", ...name.split("/")),
        ))
      ) {
        return;
      }
      await IOUtils.remove(dir, { recursive: true }).catch((error) =>
        logWarn("Could not remove an unfinished adapter install", error),
      );
    }),
  );
}
