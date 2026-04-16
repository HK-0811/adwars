import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "reel-director";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);
const REEL_SCENE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "duration_seconds",
    "shot_purpose",
    "camera_framing",
    "visual_prompt",
    "on_screen_text",
    "transition"
  ],
  properties: {
    duration_seconds: { type: "number" },
    shot_purpose: { type: "string" },
    camera_framing: { type: "string" },
    visual_prompt: { type: "string" },
    on_screen_text: { type: "string" },
    transition: { type: "string" }
  }
};

const REEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concept_id", "creative_rationale", "scenes"],
  properties: {
    concept_id: { type: "string" },
    creative_rationale: { type: "string" },
    scenes: {
      type: "array",
      minItems: 3,
      maxItems: 4,
      items: REEL_SCENE_SCHEMA
    }
  }
};

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("reel-director requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function resolveMode(inputMode, explicitMode, brand) {
  const selectedMode = explicitMode ?? inputMode;

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for reel direction.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return selectedMode;
}

function getConcepts(input) {
  if (Array.isArray(input?.concepts)) {
    return input.concepts;
  }

  if (Array.isArray(input?.strategy?.concepts)) {
    return input.strategy.concepts;
  }

  return [];
}

function assertInput(brief, concepts, brand) {
  if (!brief?.brand_name) {
    throw new AgentError("reel-director requires input.brief.brand_name.", {
      agent: AGENT_NAME,
      brand
    });
  }

  if (concepts.length !== 2) {
    throw new AgentError("reel-director requires exactly 2 strategy concepts.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const invalidConcept = concepts.find(
    (concept) =>
      !concept?.concept_id ||
      !concept?.concept_name ||
      !concept?.hook ||
      !concept?.attack_angle ||
      !concept?.why_it_works
  );

  if (invalidConcept) {
    throw new AgentError("reel-director requires concept_id, concept_name, hook, attack_angle, and why_it_works on every concept.", {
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
    return agentModels?.reelDirector ?? models?.fast ?? DEFAULT_MODEL;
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
      name: "hero_reel_plan",
      strict: true,
      description: "A selected hero concept expanded into a 1080x1920 reel plan with 3-4 scenes.",
      schema: REEL_SCHEMA
    }
  };
}

function buildPrompt(brief, concepts, mode) {
  const modeGuidance =
    mode === "war"
      ? "War mode: choose the concept with the sharpest mocking payoff and cinematic roast potential."
      : "Professional mode: choose the concept with the strongest premium positioning payoff.";

  return [
    `Select one hero concept for ${brief.brand_name} and expand it into a 15-second Instagram reel plan.`,
    "Output one selected concept_id and 3 or 4 scenes.",
    "This is for a 1080x1920 vertical reel.",
    "Each scene should feel like a distinct shot, not a crop or zoom of a single poster.",
    "Use the scenes to create a clear setup, escalation, payoff, and brand close.",
    modeGuidance,
    `Brand brief:\n${JSON.stringify(brief, null, 2)}`,
    `Strategy concepts:\n${JSON.stringify(concepts, null, 2)}`
  ].join("\n\n");
}

function parseJSONOutput(response, brand) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("reel-director received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand,
      originalError: error
    });
  }
}

function normalizeDuration(value) {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return NaN;
  }

  return Number(parsed.toFixed(2));
}

function normalizeScene(entry, reelId, index, brand) {
  const scene = {
    scene_id: `${reelId}_scene_${index + 1}`,
    duration_seconds: normalizeDuration(entry?.duration_seconds),
    shot_purpose: String(entry?.shot_purpose ?? "").trim(),
    camera_framing: String(entry?.camera_framing ?? "").trim(),
    visual_prompt: String(entry?.visual_prompt ?? "").trim(),
    on_screen_text: String(entry?.on_screen_text ?? "").trim(),
    transition: String(entry?.transition ?? "").trim()
  };

  if (
    !Number.isFinite(scene.duration_seconds) ||
    !scene.shot_purpose ||
    !scene.camera_framing ||
    !scene.visual_prompt ||
    !scene.on_screen_text ||
    !scene.transition
  ) {
    throw new AgentError(`reel-director returned an incomplete scene for ${brand}.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return scene;
}

function validateHeroReel(rawReel, concepts, brand, brandName) {
  const conceptMap = new Map(concepts.map((concept) => [concept.concept_id, concept]));
  const selectedConcept = conceptMap.get(String(rawReel?.concept_id ?? "").trim());

  if (!selectedConcept) {
    throw new AgentError("reel-director must select one of the provided concept_ids.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const creativeRationale = String(rawReel?.creative_rationale ?? "").trim();

  if (!creativeRationale) {
    throw new AgentError("reel-director must return a creative_rationale for the hero reel.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const reelId = `${selectedConcept.concept_id}_hero_reel`;
  const rawScenes = Array.isArray(rawReel?.scenes) ? rawReel.scenes : [];

  if (rawScenes.length < 3 || rawScenes.length > 4) {
    throw new AgentError("reel-director must return 3 or 4 scenes for the hero reel.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const scenes = rawScenes.map((scene, index) => normalizeScene(scene, reelId, index, brand));
  const totalDurationSeconds = Number(
    scenes.reduce((total, scene) => total + scene.duration_seconds, 0).toFixed(2)
  );

  if (totalDurationSeconds < 13 || totalDurationSeconds > 17) {
    throw new AgentError("reel-director must keep the reel plan close to a 15-second runtime.", {
      agent: AGENT_NAME,
      brand
    });
  }

  return {
    reel_id: reelId,
    concept_id: selectedConcept.concept_id,
    concept_name: selectedConcept.concept_name,
    brand_name: brandName,
    format: "1080x1920",
    platform: "instagram_reel",
    total_duration_seconds: totalDurationSeconds,
    creative_rationale: creativeRationale,
    scenes
  };
}

/**
 * Selects one hero concept and expands it into a 1080x1920 reel plan with 3-4 scenes.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    const brief = input?.brief ?? input;
    const concepts = getConcepts(input);
    const selectedMode = resolveMode(input?.mode, mode, brand);
    assertInput(brief, concepts, brand);

    const agentDependencies = {
      createResponse,
      ...dependencies
    };
    const model = getCreativeModel(agentDependencies);

    logger.progress(AGENT_NAME, brand, "Selecting hero reel concept and expanding scenes...", 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        temperature: 0.85,
        input: [
          {
            role: "developer",
            content:
              "You are a senior vertical video creative director. Pick the strongest hero concept and expand it into a shot-based social reel."
          },
          {
            role: "user",
            content: buildPrompt(brief, concepts, selectedMode)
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
    const heroReel = validateHeroReel(parsed, concepts, brand, brief.brand_name);

    logger.progress(AGENT_NAME, brand, "Prepared hero reel direction.", 90);
    logger.complete(AGENT_NAME, brand);

    return {
      brand,
      brand_name: brief.brand_name,
      hero_reel: heroReel
    };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("reel-director failed to prepare the hero reel plan.", {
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
