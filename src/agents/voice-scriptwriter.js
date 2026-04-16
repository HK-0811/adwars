import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "voice-scriptwriter";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);
const VOICE_SCRIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["narration_script", "performance_instructions"],
  properties: {
    narration_script: { type: "string" },
    performance_instructions: { type: "string" }
  }
};

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("voice-scriptwriter requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function resolveMode(inputMode, explicitMode, brand) {
  const selectedMode = explicitMode ?? inputMode;

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for voice scriptwriting.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return selectedMode;
}

function getHeroReel(input) {
  return input?.hero_reel ?? input?.reel ?? input?.heroReel ?? null;
}

function assertInput(heroReel, brand) {
  if (!heroReel?.reel_id || !heroReel?.concept_id || !heroReel?.concept_name) {
    throw new AgentError("voice-scriptwriter requires a hero reel with reel_id, concept_id, and concept_name.", {
      agent: AGENT_NAME,
      brand
    });
  }

  if (!Array.isArray(heroReel.scenes) || heroReel.scenes.length < 3 || heroReel.scenes.length > 4) {
    throw new AgentError("voice-scriptwriter requires a hero reel with 3-4 scenes.", {
      agent: AGENT_NAME,
      brand
    });
  }
}

function getCreativeModel(dependencies) {
  if (dependencies.model && typeof dependencies.model === "string") {
    return dependencies.model;
  }

  try {
    const { agentModels, models } = getConfig();
    return agentModels?.voiceScriptwriter ?? models?.fast ?? DEFAULT_MODEL;
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return DEFAULT_MODEL;
    }

    throw error;
  }
}

function buildTextFormat() {
  return {
    format: {
      type: "json_schema",
      name: "hero_reel_voice_script",
      strict: true,
      description: "Clean spoken narration and performance instructions for a hero reel.",
      schema: VOICE_SCRIPT_SCHEMA
    }
  };
}

function buildPrompt(brandName, heroReel, mode) {
  const modeGuidance =
    mode === "war"
      ? "War mode: write like a sharp comedian-brand roast, but keep the spoken copy clean and high-performing."
      : "Professional mode: write like a premium brand narrator with polished competitive confidence.";

  return [
    `Write the spoken voiceover script for ${brandName}'s hero reel.`,
    "Return only clean narration and separate performance instructions.",
    "Do not include scene labels, timestamps, bullet points, camera notes, Visual:, Voiceover:, or production markup in narration_script.",
    "The narration should sound like a natural ad read for a 15-second reel.",
    modeGuidance,
    `Hero reel plan:\n${JSON.stringify(heroReel, null, 2)}`
  ].join("\n\n");
}

function parseJSONOutput(response, brand) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("voice-scriptwriter received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand,
      originalError: error
    });
  }
}

function hasForbiddenNarrationMarkup(value) {
  return /\bscene\s*\d+\b|visual:|voiceover:|shot\s*\d+\b/i.test(value);
}

function validateVoiceScript(parsed, heroReel, brand, brandName) {
  const narrationScript = String(parsed?.narration_script ?? "").trim();
  const performanceInstructions = String(parsed?.performance_instructions ?? "").trim();

  if (!narrationScript || !performanceInstructions) {
    throw new AgentError("voice-scriptwriter must return narration_script and performance_instructions.", {
      agent: AGENT_NAME,
      brand
    });
  }

  if (hasForbiddenNarrationMarkup(narrationScript)) {
    throw new AgentError("voice-scriptwriter narration_script must not contain scene labels or production markup.", {
      agent: AGENT_NAME,
      brand
    });
  }

  return {
    brand,
    brand_name: brandName,
    reel_id: heroReel.reel_id,
    concept_id: heroReel.concept_id,
    concept_name: heroReel.concept_name,
    narration_script: narrationScript,
    performance_instructions: performanceInstructions
  };
}

/**
 * Converts a hero reel plan into clean spoken narration and separate performance instructions.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    const heroReel = getHeroReel(input);
    const brandName = input?.brand_name ?? heroReel?.brand_name ?? "brand";
    const selectedMode = resolveMode(input?.mode, mode, brand);
    assertInput(heroReel, brand);

    const agentDependencies = {
      createResponse,
      ...dependencies
    };
    const model = getCreativeModel(agentDependencies);

    logger.progress(AGENT_NAME, brand, "Writing spoken narration for the hero reel...", 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        temperature: 0.8,
        input: [
          {
            role: "developer",
            content:
              "You write premium spoken ad narration. Keep narration clean and natural, and keep delivery notes separate."
          },
          {
            role: "user",
            content: buildPrompt(brandName, heroReel, selectedMode)
          }
        ],
        text: buildTextFormat()
      },
      {
        agent: AGENT_NAME,
        brand
      }
    );
    const parsed = parseJSONOutput(response, brand);
    const voiceScript = validateVoiceScript(parsed, heroReel, brand, brandName);

    logger.progress(AGENT_NAME, brand, "Prepared hero reel voice script.", 90);
    logger.complete(AGENT_NAME, brand);

    return voiceScript;
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("voice-scriptwriter failed to prepare hero reel narration.", {
            agent: AGENT_NAME,
            brand,
            originalError: error
          });

    if (logger && typeof logger.error === "function") {
      logger.error(AGENT_NAME, brand, agentError);
    }

    throw agentError;
  }
}
