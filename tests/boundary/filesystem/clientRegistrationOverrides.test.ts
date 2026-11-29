import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

import { readConfigurationFile } from "../../../src/application/ClientConfigurationFiles.js";
import { readRegistrationOverride } from "../../../src/application/ClientRegistrationOverrides.js";
import { readClientPolicyBlock } from "../../../src/application/GeminiClientSettings.js";
import { readClientRegistrationInspections } from "../../../src/application/ClientRegistrationStatus.js";
import { supportedClients } from "../../../src/application/SupportedClients.js";
import type { SetupClient } from "../../../src/application/SupportedClients.js";
import { supportedClientRegistrationProfile } from "../../fixtures/clientRegistrationProfile.js";
import { createTestTempDirectory } from "../../fixtures/temporaryDirectory.js";

const client = (
  name: string,
  configPath: string,
  format: NonNullable<SetupClient["format"]>,
  settings: Partial<SetupClient> = {},
): SetupClient => ({
  name,
  registrationProfile: supportedClientRegistrationProfile(
    name as Parameters<typeof supportedClientRegistrationProfile>[0],
  ),
  configPath,
  format,
  ...settings,
});

const readUser = async (path: string, format: "json" | "toml") => {
  const read = await readConfigurationFile(path, format);
  if (!read.ok) throw read.error;
  return read.value;
};

it("reports a Qwen system exclusion instead of the user row", async () => {
  const home = await createTestTempDirectory("rea-qwen-exclude-");
  const system = join(home, "system.json");
  const project = join(home, "project", ".qwen", "settings.json");
  await writeFile(system, JSON.stringify({ mcp: { excluded: ["*"] } }));
  const qwen = client("qwen_code", join(home, "settings.json"), "json", {
    qwenSettings: {
      defaultsPath: join(home, "defaults.json"),
      systemPath: system,
      projectPath: project,
      platform: process.platform,
    },
  });
  expect(await readClientPolicyBlock(qwen, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining(system),
  });
});

it("reports a Qwen project server that replaces the user entry", async () => {
  const home = await createTestTempDirectory("rea-qwen-project-");
  const configPath = join(home, "settings.json");
  const project = join(home, ".qwen", "settings.json");
  await mkdir(dirname(project), { recursive: true });
  const entry = (command: string) => ({
    mcpServers: { rea: { command, args: ["rea.mjs", "mcp"] } },
  });
  await writeFile(configPath, JSON.stringify(entry("/user/node")));
  await writeFile(project, JSON.stringify(entry("/project/node")));
  const user = await readUser(configPath, "json");
  const qwen = client("qwen_code", configPath, "json", {
    qwenSettings: {
      defaultsPath: join(home, "defaults.json"),
      systemPath: join(home, "system.json"),
      projectPath: project,
      platform: process.platform,
    },
  });
  expect(await readClientPolicyBlock(qwen, user)).toMatchObject({
    ok: true,
    value: expect.stringContaining(project),
  });
  await writeFile(project, JSON.stringify(entry("/user/node")));
  expect(await readClientPolicyBlock(qwen, user)).toEqual({
    ok: true,
    value: undefined,
  });
});

it("reports Claude Code exclusive control when managed-mcp.json is readable", async () => {
  const home = await createTestTempDirectory("rea-claude-managed-");
  const managed = join(home, "managed-mcp.json");
  await writeFile(managed, JSON.stringify({ mcpServers: {} }));
  const claude = client(
    "claude_code",
    join(home, ".claude.json"),
    "claude_code",
    {
      claudeManagedSettings: {
        managedMcpPath: managed,
        managedSettingsPath: join(home, "managed-settings.json"),
        platform: process.platform,
      },
    },
  );
  expect(await readClientPolicyBlock(claude, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining("exclusive control"),
  });
});

it("reports a managed Claude server that replaces the user entry", async () => {
  const home = await createTestTempDirectory("rea-claude-provided-");
  const settings = join(home, "managed-settings.json");
  await writeFile(
    settings,
    JSON.stringify({
      managedMcpServers: {
        rea: { command: "/managed/node", args: ["rea.mjs", "mcp"] },
      },
    }),
  );
  const claude = client(
    "claude_code",
    join(home, ".claude.json"),
    "claude_code",
    {
      claudeManagedSettings: {
        managedMcpPath: join(home, "absent-managed-mcp.json"),
        managedSettingsPath: settings,
        platform: process.platform,
      },
    },
  );
  expect(await readClientPolicyBlock(claude, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining(settings),
  });
});

it("reports Mastra MCP as disabled and reads the higher project file", async () => {
  const home = await createTestTempDirectory("rea-mastra-override-");
  const disabled = client("mastracode", join(home, "mcp.json"), "json", {
    mastraSettings: {
      mcpDisabled: true,
      projectPaths: [],
      platform: process.platform,
    },
  });
  expect(await readClientPolicyBlock(disabled, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining("MASTRACODE_DISABLE_MCP"),
  });

  const global = join(home, "mcp.json");
  const project = join(home, ".mastracode", "mcp.json");
  const generic = join(home, ".mcp.json");
  await mkdir(dirname(project), { recursive: true });
  const entry = (command: string) => ({
    mcpServers: { rea: { command, args: ["rea.mjs", "mcp"] } },
  });
  await writeFile(global, JSON.stringify(entry("/global/node")));
  await writeFile(generic, JSON.stringify(entry("/generic/node")));
  await writeFile(project, JSON.stringify(entry("/project/node")));
  const user = await readUser(global, "json");
  const mastra = client("mastracode", global, "json", {
    mastraSettings: {
      mcpDisabled: false,
      projectPaths: [project, generic],
      platform: process.platform,
    },
  });
  expect(await readClientPolicyBlock(mastra, user)).toMatchObject({
    ok: true,
    value: expect.stringContaining(project),
  });
});

it("updates Mastra's user file when that file is also the project candidate", async () => {
  const home = await createTestTempDirectory("rea-mastra-home-");
  const configPath = join(home, ".mastracode", "mcp.json");
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify({
      mcpServers: {
        rea: { command: "/old/node", args: ["rea.mjs", "mcp"] },
      },
    }),
  );
  const user = await readUser(configPath, "json");
  const mastra = client("mastracode", configPath, "json", {
    mastraSettings: {
      mcpDisabled: false,
      projectPaths: [configPath, join(home, ".mcp.json")],
      platform: process.platform,
    },
  });
  expect(
    await readClientPolicyBlock(mastra, user, {
      command: "/new/node",
      args: ["rea.mjs", "mcp"],
    }),
  ).toEqual({ ok: true, value: undefined });
});

it("reports an Antigravity workspace server", async () => {
  const home = await createTestTempDirectory("rea-antigravity-project-");
  const project = join(home, ".agents", "mcp_config.json");
  await mkdir(dirname(project), { recursive: true });
  await writeFile(
    project,
    JSON.stringify({
      mcpServers: {
        rea: { command: "/workspace/node", args: ["rea.mjs", "mcp"] },
      },
    }),
  );
  const antigravity = client(
    "antigravity",
    join(home, "mcp_config.json"),
    "json",
    { antigravityProject: { path: project, platform: process.platform } },
  );
  expect(await readClientPolicyBlock(antigravity, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining(project),
  });
});

it("uses a Codex project server only when its directory is trusted", async () => {
  const home = await createTestTempDirectory("rea-codex-trust-");
  const project = join(home, "work");
  const userPath = join(home, "config.toml");
  const projectPath = join(project, ".codex", "config.toml");
  await mkdir(dirname(projectPath), { recursive: true });
  const userToml = (trust: string) =>
    `[projects.${JSON.stringify(project)}]\ntrust_level = ${JSON.stringify(trust)}\n\n[mcp_servers.rea]\ncommand = "/user/node"\nargs = ["rea.mjs", "mcp"]\n`;
  await writeFile(
    projectPath,
    `[mcp_servers.rea]\ncommand = "/project/node"\nargs = ["rea.mjs", "mcp"]\n`,
  );
  const codex = client("codex", userPath, "toml", {
    codexProject: { directory: project, platform: process.platform },
  });
  await writeFile(userPath, userToml("untrusted"));
  expect(
    await readClientPolicyBlock(codex, await readUser(userPath, "toml")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  await writeFile(userPath, userToml("trusted"));
  expect(
    await readClientPolicyBlock(codex, await readUser(userPath, "toml")),
  ).toMatchObject({
    ok: true,
    value: expect.stringContaining(projectPath),
  });
});

it("lets a Qwen user server replace system defaults", async () => {
  const home = await createTestTempDirectory("rea-qwen-defaults-");
  const defaults = join(home, "defaults.json");
  const configPath = join(home, "settings.json");
  const entry = (command: string) => ({
    mcpServers: { rea: { command, args: ["rea.mjs", "mcp"] } },
  });
  await writeFile(defaults, JSON.stringify(entry("/defaults/node")));
  await writeFile(configPath, JSON.stringify(entry("/user/node")));
  const qwen = client("qwen_code", configPath, "json", {
    qwenSettings: {
      defaultsPath: defaults,
      systemPath: join(home, "system.json"),
      projectPath: join(home, "project.json"),
      platform: process.platform,
    },
  });
  expect(
    await readClientPolicyBlock(qwen, await readUser(configPath, "json")),
  ).toEqual({
    ok: true,
    value: undefined,
  });
  await writeFile(configPath, "{}\n");
  expect(
    await readClientPolicyBlock(qwen, await readUser(configPath, "json")),
  ).toMatchObject({
    ok: true,
    value: expect.stringContaining(defaults),
  });
});

it("ignores project layers when inspection is limited to the user file", async () => {
  const home = await createTestTempDirectory("rea-qwen-user-scope-");
  const configPath = join(home, "settings.json");
  const project = join(home, "project.json");
  const entry = (command: string) => ({
    mcpServers: { rea: { command, args: ["rea.mjs", "mcp"] } },
  });
  await writeFile(configPath, JSON.stringify(entry("/user/node")));
  await writeFile(project, JSON.stringify(entry("/project/node")));
  const qwen = client("qwen_code", configPath, "json", {
    qwenSettings: {
      defaultsPath: join(home, "defaults.json"),
      systemPath: join(home, "system.json"),
      projectPath: project,
      platform: process.platform,
    },
  });
  const user = await readUser(configPath, "json");
  expect(
    await readRegistrationOverride(qwen, user, undefined, undefined, "user"),
  ).toEqual({ ok: true, value: undefined });
  expect(
    await readRegistrationOverride(qwen, user, undefined, undefined),
  ).toMatchObject({
    ok: true,
    value: expect.objectContaining({
      block: expect.stringContaining(project),
    }),
  });
});

it("names the managed settings file that supplies a Claude server", async () => {
  const home = await createTestTempDirectory("rea-claude-source-");
  const managed = join(home, "managed-mcp.json");
  const settings = join(home, "managed-settings.json");
  await writeFile(managed, JSON.stringify({ mcpServers: {} }));
  await writeFile(
    settings,
    JSON.stringify({
      managedMcpServers: {
        rea: { command: "/managed/node", args: ["rea.mjs", "mcp"] },
      },
    }),
  );
  const claude = client(
    "claude_code",
    join(home, ".claude.json"),
    "claude_code",
    {
      claudeManagedSettings: {
        managedMcpPath: managed,
        managedSettingsPath: settings,
        platform: process.platform,
      },
    },
  );
  expect(await readClientPolicyBlock(claude, undefined)).toMatchObject({
    ok: true,
    value: expect.stringContaining(settings),
  });
});

it("doctor reports Qwen's system exclusion for the selected client", async () => {
  const home = await createTestTempDirectory("rea-qwen-doctor-");
  const system = join(home, "system.json");
  await writeFile(system, JSON.stringify({ mcp: { excluded: ["rea"] } }));
  const inspections = await readClientRegistrationInspections(home, undefined, {
    platform: process.platform,
    environment: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      QWEN_HOME: join(home, "qwen-home"),
      QWEN_CODE_SYSTEM_SETTINGS_PATH: system,
      QWEN_CODE_SYSTEM_DEFAULTS_PATH: join(home, "defaults.json"),
    },
    selectedClientIds: ["qwen_code"],
  });
  expect(inspections.map(({ status }) => status)).toContainEqual(
    expect.objectContaining({
      client: "qwen_code",
      state: "manual",
      remediation: expect.stringContaining("mcp.excluded"),
    }),
  );
});

it("doctor reports a Qwen exclusion instead of the saved user command", async () => {
  const home = await createTestTempDirectory("rea-qwen-excluded-user-");
  const qwenHome = join(home, "qwen-home");
  const system = join(home, "system.json");
  await mkdir(qwenHome, { recursive: true });
  await writeFile(
    join(qwenHome, "settings.json"),
    JSON.stringify({
      mcpServers: { rea: { command: "/user/node", args: ["rea.mjs", "mcp"] } },
    }),
  );
  await writeFile(system, JSON.stringify({ mcp: { excluded: ["rea"] } }));
  const inspections = await readClientRegistrationInspections(home, undefined, {
    platform: process.platform,
    environment: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      QWEN_HOME: qwenHome,
      QWEN_CODE_SYSTEM_SETTINGS_PATH: system,
      QWEN_CODE_SYSTEM_DEFAULTS_PATH: join(home, "defaults.json"),
    },
    selectedClientIds: ["qwen_code"],
  });
  expect(inspections.map(({ status }) => status)).toContainEqual(
    expect.objectContaining({
      client: "qwen_code",
      state: "manual",
      command: [],
      remediation: expect.stringContaining("mcp.excluded"),
    }),
  );
});

it("reports a Qwen project server and does not probe its build command", async () => {
  const home = await createTestTempDirectory("rea-qwen-project-doctor-");
  const previous = process.cwd();
  const project = join(home, ".qwen", "settings.json");
  const qwenHome = join(home, "qwen-home");
  await mkdir(dirname(project), { recursive: true });
  await mkdir(qwenHome, { recursive: true });
  const entry = (command: string, runner: string | undefined) => ({
    mcpServers: {
      rea: {
        command,
        args: ["rea.mjs", "mcp"],
        ...(runner === undefined
          ? {}
          : { env: { REA_AGENT_ENV_COMMAND: runner } }),
      },
    },
  });
  await writeFile(
    join(qwenHome, "settings.json"),
    JSON.stringify(entry("/user/node", "/user/runner")),
  );
  await writeFile(
    project,
    JSON.stringify(entry("/project/node", "/project/runner")),
  );
  const seen: string[] = [];
  process.chdir(home);
  try {
    const options = {
      platform: process.platform,
      environment: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        QWEN_HOME: qwenHome,
        QWEN_CODE_SYSTEM_SETTINGS_PATH: join(home, "system.json"),
        QWEN_CODE_SYSTEM_DEFAULTS_PATH: join(home, "defaults.json"),
      },
      selectedClientIds: ["qwen_code"] as const,
      providerSettings: { REA_AGENT_ENV_COMMAND: "/usr/bin/agent-env" },
      observeProbeSetting: (_client: string, _name: string, value: string) => {
        seen.push(value);
      },
    };
    const inspections = await readClientRegistrationInspections(
      home,
      undefined,
      options,
    );
    expect(
      inspections.find(({ status }) => status.client === "qwen_code")?.status,
    ).toMatchObject({
      config_path: project,
      scope: "project",
      command: ["/project/node", "rea.mjs", "mcp"],
    });
    expect(seen).toEqual([]);
    const userScoped = await readClientRegistrationInspections(
      home,
      undefined,
      {
        ...options,
        scope: "user",
      },
    );
    expect(
      userScoped.find(({ status }) => status.client === "qwen_code")?.status,
    ).toMatchObject({
      config_path: join(qwenHome, "settings.json"),
      command: ["/user/node", "rea.mjs", "mcp"],
    });
  } finally {
    process.chdir(previous);
  }
});

it("points Windsurf setup at the Cortex file Devin already owns", () => {
  const home = "/tmp/rea-windsurf-home";
  const rows = supportedClients(home, "linux", {});
  const windsurf = rows.find(({ name }) => name === "windsurf");
  const devin = rows.find(({ name }) => name === "devin");
  expect(windsurf?.configPath).toBe(devin?.configPath);
  expect(windsurf?.configPath).not.toContain(".codeium");
  expect(windsurf?.markerPath).toContain(".codeium");
  expect(windsurf?.discoveryPaths).toEqual([
    join(home, ".codeium", "windsurf"),
  ]);
  expect(windsurf?.discoveryPaths).not.toContain(windsurf?.configPath);
});
