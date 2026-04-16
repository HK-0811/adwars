import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";

import { getConfig, loadConfig, loadProjectEnvFiles, resetConfig } from "../src/utils/config.js";

test("loadConfig throws when OPENAI_API_KEY is missing", () => {
  assert.throws(
    () => loadConfig({}),
    (error) => error.name === "PipelineError" && error.message.includes("OPENAI_API_KEY")
  );
});

test("loadConfig returns defaults and derived agent models", () => {
  const config = loadConfig({
    OPENAI_API_KEY: "test-key",
    PORT: "4321",
    MODEL_STRATEGY: "gpt-5.4",
    MODEL_FAST: "gpt-5.4-mini",
    MODEL_IMAGE: "gpt-image-1.5",
    MODEL_TTS: "gpt-4o-mini-tts"
  });

  assert.equal(config.port, 4321);
  assert.equal(config.openai.apiKey, "test-key");
  assert.equal(config.models.strategy, "gpt-5.4");
  assert.equal(config.models.fast, "gpt-5.4-mini");
  assert.equal(config.models.image, "gpt-image-1.5");
  assert.equal(config.models.tts, "gpt-4o-mini-tts");
  assert.equal(config.agentModels.warStrategist, "gpt-5.4");
  assert.equal(config.agentModels.brandResearcher, "gpt-5.4-mini");
  assert.equal(config.timeouts.textMs, 60000);
  assert.equal(config.timeouts.imageMs, 120000);
  assert.equal(config.retries.maxRetries, 3);
  assert.match(config.paths.outputsRoot, /outputs$/);
});

test("getConfig caches until resetConfig is called", () => {
  resetConfig();
  process.env.OPENAI_API_KEY = "alpha";
  const first = getConfig();

  process.env.OPENAI_API_KEY = "beta";
  const second = getConfig();

  assert.equal(first, second);
  assert.equal(second.openai.apiKey, "alpha");

  resetConfig();
  const third = getConfig();

  assert.notEqual(first, third);
  assert.equal(third.openai.apiKey, "beta");
});

test("loadProjectEnvFiles loads OPENAI_API_KEY from .env.local", () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "adwars-env-"));
  const previousKey = process.env.OPENAI_API_KEY;

  writeFileSync(path.join(tempDir, ".env.local"), "OPENAI_API_KEY=file-key\n", "utf8");

  delete process.env.OPENAI_API_KEY;
  resetConfig();
  loadProjectEnvFiles({ cwd: tempDir });

  const config = getConfig();

  assert.equal(config.openai.apiKey, "file-key");

  resetConfig();
  if (previousKey === undefined) {
    delete process.env.OPENAI_API_KEY;
  } else {
    process.env.OPENAI_API_KEY = previousKey;
  }
});
