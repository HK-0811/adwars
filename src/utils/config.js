import path from "node:path";
import { existsSync } from "node:fs";

import { PipelineError } from "./errors.js";

let cachedConfig;
const PROJECT_ENV_FILES = [".env.local", ".env"];

function parsePort(value) {
  const parsed = Number.parseInt(value ?? "3000", 10);

  return Number.isFinite(parsed) ? parsed : 3000;
}

/**
 * Loads local project env files into process.env, preferring `.env.local` over `.env`.
 */
export function loadProjectEnvFiles({ cwd = process.cwd() } = {}) {
  const loadedFiles = [];

  for (const fileName of PROJECT_ENV_FILES) {
    const filePath = path.join(cwd, fileName);

    if (!existsSync(filePath)) {
      continue;
    }

    process.loadEnvFile(filePath);
    loadedFiles.push(filePath);
  }

  return loadedFiles;
}

/**
 * Builds the application configuration from environment variables.
 */
export function loadConfig(env = process.env) {
  if (env === process.env) {
    loadProjectEnvFiles();
  }

  const apiKey = env.OPENAI_API_KEY?.trim();

  if (!apiKey) {
    throw new PipelineError("OPENAI_API_KEY is required to initialize AdWars.");
  }

  const models = {
    strategy: env.MODEL_STRATEGY?.trim() || "gpt-5.4",
    fast: env.MODEL_FAST?.trim() || "gpt-5.4-mini",
    image: env.MODEL_IMAGE?.trim() || "gpt-image-1.5",
    tts: env.MODEL_TTS?.trim() || "gpt-4o-mini-tts"
  };
  const outputsRoot = path.resolve(process.cwd(), "outputs");

  return {
    port: parsePort(env.PORT),
    openai: {
      apiKey
    },
    models,
    agentModels: {
      brandResearcher: models.fast,
      competitorFinder: models.fast,
      warStrategist: models.strategy,
      copywriter: models.fast,
      visualGenerator: models.image,
      voiceoverGenerator: models.tts,
      judge: models.strategy
    },
    timeouts: {
      textMs: 60_000,
      imageMs: 120_000,
      speechMs: 60_000
    },
    retries: {
      maxRetries: 3,
      baseDelayMs: 500
    },
    paths: {
      projectRoot: process.cwd(),
      outputsRoot,
      brandA: path.join(outputsRoot, "brand_a"),
      brandB: path.join(outputsRoot, "brand_b")
    }
  };
}

/**
 * Returns the cached application config, computing it on first access.
 */
export function getConfig() {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }

  return cachedConfig;
}

/**
 * Clears the cached configuration so tests or new env vars can be reloaded.
 */
export function resetConfig() {
  cachedConfig = undefined;
}
