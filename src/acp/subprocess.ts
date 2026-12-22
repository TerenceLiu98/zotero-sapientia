/**
 * The parts of Gecko's `Subprocess.sys.mjs` that the plugin uses.
 * https://searchfox.org/mozilla-esr140/source/toolkit/modules/subprocess/Subprocess.sys.mjs
 */
export interface GeckoPipeReader {
  /** Resolves with the next bytes, or an empty buffer at end of file. */
  read(): Promise<ArrayBuffer>;
  /** Resolves with the next chunk, or "" at end of file. */
  readString(): Promise<string>;
}

export interface GeckoPipeWriter {
  write(data: string | ArrayBuffer): Promise<{ bytesWritten: number }>;
  close(force?: boolean): Promise<void>;
}

export interface GeckoProcess {
  readonly pid: number;
  readonly stdin: GeckoPipeWriter;
  readonly stdout: GeckoPipeReader;
  readonly stderr: GeckoPipeReader;
  /** Resolves once the process has exited; a negative code means it was signalled. */
  wait(): Promise<{ exitCode: number }>;
  kill(timeout?: number): Promise<{ exitCode: number }>;
}

export interface GeckoCallOptions {
  command: string;
  arguments?: string[];
  /** `null` values remove the variable; without `environmentAppend` this is the whole environment. */
  environment?: Record<string, string | null>;
  environmentAppend?: boolean;
  workdir?: string;
  stderr?: "ignore" | "stdout" | "pipe";
}

export interface Subprocess {
  ERROR_BAD_EXECUTABLE: number;
  call(options: GeckoCallOptions): Promise<GeckoProcess>;
  getEnvironment(): Record<string, string>;
  pathSearch(
    command: string,
    environment?: Record<string, string>,
  ): Promise<string>;
}

export function subprocess(): Subprocess {
  return ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs")
    .Subprocess as Subprocess;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a command to completion, killing it if it exceeds timeoutMs. */
export async function runCommand({
  command,
  args,
  env,
  timeoutMs,
}: {
  command: string;
  args: string[];
  env: Record<string, string>;
  timeoutMs: number;
}): Promise<CommandResult> {
  const proc = await subprocess().call({
    command,
    arguments: args,
    environment: env,
    stderr: "pipe",
  });
  const readAll = async (pipe: GeckoPipeReader) => {
    let output = "";
    try {
      for (let chunk; (chunk = await pipe.readString());) output += chunk;
    } catch {
      // A killed process closes its pipes.
    }
    return output;
  };
  const stdout = readAll(proc.stdout);
  const stderr = readAll(proc.stderr);
  let finished = false;
  const completion = Promise.all([stdout, stderr, proc.wait()]).then(
    ([out, err, exit]) => {
      finished = true;
      return {
        exitCode: exit.exitCode,
        stdout: out,
        stderr: err,
        timedOut: false,
      };
    },
  );
  const timeout = Zotero.Promise.delay(timeoutMs).then(async () => {
    if (finished) return null;
    try {
      await proc.kill(0);
    } catch {
      // The process may have exited just as the timeout fired.
    }
    try {
      await proc.wait();
    } catch {
      // Ignore a process that already exited.
    }
    const [out, err] = await Promise.all([stdout, stderr]);
    return { exitCode: -1, stdout: out, stderr: err, timedOut: true };
  });
  const result = await Promise.race([completion, timeout]);
  return result ?? completion;
}

/** Runs a short helper to completion and returns what it wrote to stdout. */
export async function runHelper(
  command: string,
  args: string[],
  environment: Record<string, string>,
): Promise<string> {
  try {
    const proc = await subprocess().call({
      command,
      arguments: args,
      environment,
      stderr: "ignore",
    });
    const read = async () => {
      let output = "";
      for (let chunk; (chunk = await proc.stdout.readString());) {
        output += chunk;
      }
      await proc.wait();
      return output;
    };
    const result = await Promise.race([
      read(),
      Zotero.Promise.delay(500).then(() => null),
    ]);
    if (result === null) {
      void proc.kill(0).catch(() => {});
    }
    return result ?? "";
  } catch {
    return "";
  }
}
