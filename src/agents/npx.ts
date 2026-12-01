import { logWarn } from "../utils/log";

/** The npx arguments that run `bin` from the package `spec`, installed in `cache`. */
export function npxArgs(cache: string, spec: string, bin: string): string[] {
  return [`--cache=${cache}`, "--yes", `--package=${spec}`, "--", bin];
}

/**
 * Removes installs of the package in `args` that npx started but never finished.
 *
 * npx installs a package into `<cache>/_npx/<hash>` and treats it as installed
 * as soon as the package's directory is there. An install stopped part-way, as
 * when the user switches agents while an adapter is still downloading, leaves
 * the package without the link to its executable, and every later start fails
 * with "command not found". npm writes the install's own package.json last, so
 * a directory that holds the package but no package.json is such a leftover.
 */
export async function removeUnfinishedInstalls(args: string[]): Promise<void> {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const value = (name: string) =>
    options.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
  const cache = value("--cache");
  const spec = value("--package");
  if (!cache || !spec) return;
  const versionAt = spec.indexOf("@", 1);
  const name = versionAt === -1 ? spec : spec.slice(0, versionAt);

  const installs = await IOUtils.getChildren(
    PathUtils.join(cache, "_npx"),
  ).catch(() => []);
  await Promise.all(
    installs.map(async (dir) => {
      if (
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
