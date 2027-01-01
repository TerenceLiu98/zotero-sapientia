import { assert } from "chai";
import { launchProcess } from "../../src/acp/process";
import { defaultWorkspace, resolveLaunchSpec } from "../../src/agents/launch";
import { npxArgs } from "../../src/agents/npx";
import type { AgentProfile } from "../../src/agents/profile";

const ADAPTER = "@agentclientprotocol/claude-agent-acp";

describe("starting an agent through npx", () => {
  let cache: string;

  beforeEach(async () => {
    await IOUtils.makeDirectory(defaultWorkspace());
    cache = await IOUtils.createUniqueDirectory(
      defaultWorkspace(),
      "sapientia test npm cache",
    );
  });

  /** A profile that runs the adapter from `cache`, as discovery writes it. */
  function bridged(): AgentProfile {
    return {
      id: "bridged",
      name: "Bridged Agent",
      command: Services.env.get("SAPIENTIA_TEST_NODE") || "node",
      args: [
        Services.env.get("SAPIENTIA_TEST_FIXTURE_AGENT"),
        ...npxArgs(cache, `${ADAPTER}@0.112.0`, "claude-agent-acp"),
      ],
      env: {},
      cwd: cache,
    };
  }

  async function startAndStop() {
    const agent = await launchProcess(await resolveLaunchSpec(bridged()));
    await agent.terminate();
  }

  /** An npx install of `pkg`, finished or stopped before npm wrote its package.json. */
  async function npxInstall(
    hash: string,
    pkg: string,
    finished: boolean,
  ): Promise<string> {
    const dir = PathUtils.join(cache, "_npx", hash);
    const unpacked = PathUtils.join(dir, "node_modules", ...pkg.split("/"));
    await IOUtils.makeDirectory(unpacked);
    await IOUtils.writeUTF8(
      PathUtils.join(unpacked, "package.json"),
      JSON.stringify({ name: pkg }),
    );
    if (finished) {
      await IOUtils.writeUTF8(
        PathUtils.join(dir, "package.json"),
        JSON.stringify({ dependencies: { [pkg]: "*" } }),
      );
    }
    return dir;
  }

  it("starts over an adapter install that was stopped part-way", async () => {
    // npx would treat the unpacked package as installed and fail to find its
    // executable on every later start.
    const stopped = await npxInstall("stopped", ADAPTER, false);

    await startAndStop();

    assert.isFalse(await IOUtils.exists(stopped));
  });

  it("keeps a finished adapter install", async () => {
    const finished = await npxInstall("finished", ADAPTER, true);

    await startAndStop();

    assert.isTrue(await IOUtils.exists(finished));
  });

  it("leaves another adapter's unfinished install alone", async () => {
    // It may still be installing for an agent that is starting right now.
    const other = await npxInstall(
      "other",
      "@agentclientprotocol/codex-acp",
      false,
    );

    await startAndStop();

    assert.isTrue(await IOUtils.exists(other));
  });

  it("keeps an install while another launch is using the same cache", async () => {
    const first = await launchProcess(await resolveLaunchSpec(bridged()));
    const installing = await npxInstall("installing", ADAPTER, false);
    try {
      await startAndStop();
      assert.isTrue(await IOUtils.exists(installing));
    } finally {
      await first.terminate();
    }
    await startAndStop();
    assert.isFalse(await IOUtils.exists(installing));
  });

  it("leaves an unfinished install outside the plugin workspace alone", async () => {
    cache = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia-other",
    );
    const outside = await npxInstall("outside", ADAPTER, false);

    await startAndStop();

    assert.isTrue(await IOUtils.exists(outside));
  });
});
