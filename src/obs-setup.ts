import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./config";

export interface ObsWebSocketDiskConfig {
  configPath: string;
  exists: boolean;
  serverEnabled: boolean | null;
  serverPort: number | null;
  authRequired: boolean | null;
}

export function obsWebSocketConfigPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const appData = env.APPDATA;
  if (!appData) return null;
  return join(appData, "obs-studio", "plugin_config", "obs-websocket", "config.json");
}

export function inspectObsWebSocketConfig(env: NodeJS.ProcessEnv = process.env): ObsWebSocketDiskConfig | null {
  const configPath = obsWebSocketConfigPath(env);
  if (!configPath) return null;
  if (!existsSync(configPath)) {
    return {
      configPath,
      exists: false,
      serverEnabled: null,
      serverPort: null,
      authRequired: null,
    };
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    return {
      configPath,
      exists: true,
      serverEnabled: typeof raw.server_enabled === "boolean" ? raw.server_enabled : null,
      serverPort: typeof raw.server_port === "number" ? raw.server_port : null,
      authRequired: typeof raw.auth_required === "boolean" ? raw.auth_required : null,
    };
  } catch {
    return {
      configPath,
      exists: true,
      serverEnabled: null,
      serverPort: null,
      authRequired: null,
    };
  }
}

export function enableObsWebSocketConfig(
  port: number,
  password: string,
  env: NodeJS.ProcessEnv = process.env,
): ObsWebSocketDiskConfig {
  const configPath = obsWebSocketConfigPath(env);
  if (!configPath) {
    throw new Error("APPDATA is not available to locate OBS Studio configuration.");
  }

  let current: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        current = parsed as Record<string, unknown>;
      }
    } catch {
      current = {};
    }
  } else {
    mkdirSync(join(configPath, ".."), { recursive: true });
  }

  const next: Record<string, unknown> = {
    ...current,
    first_load: false,
    server_enabled: true,
    server_port: port,
    auth_required: Boolean(password),
    ...(password ? { server_password: password } : {}),
  };

  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return {
    configPath,
    exists: true,
    serverEnabled: true,
    serverPort: port,
    authRequired: Boolean(password),
  };
}

export function buildObsScoreboardFiles(config: AppConfig): Array<{ inputName: string; filePath: string }> {
  return [
    { inputName: "AAC Home Name", filePath: join(config.outputDir, config.files.homeName) },
    { inputName: "AAC Away Name", filePath: join(config.outputDir, config.files.awayName) },
    { inputName: "AAC Home Score", filePath: join(config.outputDir, config.files.homeScore) },
    { inputName: "AAC Away Score", filePath: join(config.outputDir, config.files.awayScore) },
    { inputName: "AAC Clock", filePath: join(config.outputDir, config.files.clock) },
  ];
}

export function buildObsSceneCollectionTemplate(config: AppConfig): Record<string, unknown> {
  const scenes = config.obs?.scenes ?? {
    matchscore: "Match score",
    goal: "Goal alert",
    sponsors: "Sponsors",
    music: "Music",
  };
  const matchSceneName = scenes.matchscore || Object.values(scenes)[0] || "Match score";
  const uniqueSceneNames = Array.from(new Set(Object.values(scenes).filter(Boolean)));
  if (!uniqueSceneNames.includes(matchSceneName)) {
    uniqueSceneNames.unshift(matchSceneName);
  }

  const files = buildObsScoreboardFiles(config);
  const positions: Record<string, { x: number; y: number }> = {
    "AAC Home Name": { x: 120, y: 60 },
    "AAC Home Score": { x: 420, y: 60 },
    "AAC Clock": { x: 540, y: 60 },
    "AAC Away Score": { x: 740, y: 60 },
    "AAC Away Name": { x: 840, y: 60 },
  };

  const textSources = files.map((item) => ({
    name: item.inputName,
    id: "text_gdiplus_v3",
    settings: {
      read_from_file: true,
      file: item.filePath,
      font: { face: "Arial", size: 48, style: "Bold" },
    },
  }));

  const sceneSources = uniqueSceneNames.map((sceneName) => ({
    name: sceneName,
    id: "scene",
    settings: {
      id_counter: sceneName === matchSceneName ? files.length : 0,
      items:
        sceneName === matchSceneName
          ? files.map((item, index) => ({
              id: index + 1,
              name: item.inputName,
              pos: positions[item.inputName] ?? { x: 100, y: 100 + index * 60 },
              scale: { x: 1.0, y: 1.0 },
              visible: true,
            }))
          : [],
    },
  }));

  return {
    name: "Matchday Control",
    current_scene: matchSceneName,
    current_program_scene: matchSceneName,
    scene_order: uniqueSceneNames.map((name) => ({ name })),
    sources: [...textSources, ...sceneSources],
  };
}
