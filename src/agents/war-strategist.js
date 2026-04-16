import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "war-strategist";
const DEFAULT_MODEL = "gpt-5.4";
const VALID_MODES = new Set(["professional", "war"]);
const WAR_SYSTEM_PROMPT =
  "You are the world's most savage competitive advertising strategist. You create viral attack ads that brands use to mock their competitors. Think Pepsi vs Coke, Samsung vs Apple, Wendy's Twitter roasts. You understand both brands deeply, including their strengths, weaknesses, public perception, and meme potential. Generate concepts for BOTH brands attacking each other. Stay at strategy level only.";
const PROFESSIONAL_SYSTEM_PROMPT =
  "You are a senior creative director at a top-tier advertising agency. You create sophisticated competitive positioning campaigns. Your ads highlight genuine strengths while subtly implying competitor weaknesses. Never crude, always clever. Stay at strategy level only.";

const CONCEPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concept_name", "hook", "attack_angle", "roast_target", "cta", "why_it_works"],
  properties: {
    concept_name: { type: "string" },
    hook: { type: "string" },
    attack_angle: { type: "string" },
    roast_target: { type: "string" },
    cta: { type: "string" },
    why_it_works: { type: "string" }
  }
};

const CAMPAIGN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["brand", "opponent", "mode", "concepts"],
  properties: {
    brand: { type: "string" },
    opponent: { type: "string" },
    mode: { type: "string", enum: ["war", "professional"] },
    concepts: {
      type: "array",
      minItems: 2,
      maxItems: 2,
      items: CONCEPT_SCHEMA
    }
  }
};

const STRATEGY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["brandA", "brandB"],
  properties: {
    brandA: CAMPAIGN_SCHEMA,
    brandB: CAMPAIGN_SCHEMA
  }
};

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("war-strategist requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function getBrands(input) {
  return {
    brandA: input?.brandA ?? input?.brand_a,
    brandB: input?.brandB ?? input?.brand_b
  };
}

function resolveMode(inputMode, explicitMode) {
  const selectedMode = explicitMode ?? inputMode;

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for war strategy.`, {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }

  return selectedMode;
}

function assertInput(input, mode) {
  if (!VALID_MODES.has(mode)) {
    throw new AgentError(`Unsupported mode "${mode}" for war strategy.`, {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }

  const { brandA, brandB } = getBrands(input);

  if (!brandA?.brand_name || !brandB?.brand_name) {
    throw new AgentError("war-strategist requires brandA.brand_name and brandB.brand_name.", {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }
}

function getStrategyModel(dependencies) {
  if (dependencies.model && typeof dependencies.model === "string") {
    return dependencies.model;
  }

  try {
    const { agentModels, models } = getConfig();
    return agentModels?.warStrategist ?? models?.strategy ?? DEFAULT_MODEL;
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
      name: "battle_strategy",
      strict: true,
      description: "Two strategic concept sets for opposing brands with no production markup.",
      schema: STRATEGY_SCHEMA
    }
  };
}

function buildUserPrompt(brandA, brandB, mode) {
  return [
    `Mode: ${mode}`,
    "Generate exactly 2 strategic concepts for each brand.",
    "Return concepts for BOTH brands simultaneously.",
    "Do not include video scripts, scene breakdowns, poster layouts, or production instructions.",
    "Keep each concept focused on strategic positioning, competitive attack angle, and why the idea works.",
    `Brand A brief:\n${JSON.stringify(brandA, null, 2)}`,
    `Brand B brief:\n${JSON.stringify(brandB, null, 2)}`
  ].join("\n\n");
}

function parseJSONOutput(response) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("war-strategist received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand: "shared",
      originalError: error
    });
  }
}

function slugify(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function buildConceptId(brandName, conceptName, index) {
  const brandSlug = slugify(brandName) || "brand";
  const conceptSlug = slugify(conceptName) || `concept_${index + 1}`;
  return `${brandSlug}_${index + 1}_${conceptSlug}`.slice(0, 72);
}

function normalizeConcept(concept, brandName, index) {
  const normalizedConcept = {
    concept_name: String(concept?.concept_name ?? "").trim(),
    hook: String(concept?.hook ?? "").trim(),
    attack_angle: String(concept?.attack_angle ?? "").trim(),
    roast_target: String(concept?.roast_target ?? "").trim(),
    cta: String(concept?.cta ?? "").trim(),
    why_it_works: String(concept?.why_it_works ?? "").trim()
  };

  const requiredFields = ["concept_name", "hook", "attack_angle", "roast_target", "cta", "why_it_works"];

  for (const field of requiredFields) {
    if (!normalizedConcept[field]) {
      throw new AgentError(`war-strategist returned a concept for ${brandName} without ${field}.`, {
        agent: AGENT_NAME,
        brand: "shared"
      });
    }
  }

  return {
    concept_id: buildConceptId(brandName, normalizedConcept.concept_name, index),
    ...normalizedConcept
  };
}

function normalizeCampaign(campaign, expectedBrandName, expectedOpponentName, mode) {
  if (!campaign || typeof campaign !== "object") {
    throw new AgentError(`war-strategist did not return a valid campaign for ${expectedBrandName}.`, {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }

  const rawConcepts = Array.isArray(campaign.concepts) ? campaign.concepts : [];

  if (rawConcepts.length !== 2) {
    throw new AgentError(`war-strategist must return exactly 2 concepts for ${expectedBrandName}.`, {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }

  const concepts = rawConcepts.map((concept, index) => normalizeConcept(concept, expectedBrandName, index));

  return {
    brand: String(campaign.brand ?? expectedBrandName).trim() || expectedBrandName,
    opponent: String(campaign.opponent ?? expectedOpponentName).trim() || expectedOpponentName,
    mode,
    concepts
  };
}

function buildResult(parsed, brandAName, brandBName, mode) {
  const brandA = normalizeCampaign(parsed.brandA, brandAName, brandBName, mode);
  const brandB = normalizeCampaign(parsed.brandB, brandBName, brandAName, mode);

  return {
    brandA,
    brandB,
    brand_a: brandA,
    brand_b: brandB
  };
}

/**
 * Generates exactly two strategic concepts per brand with stable concept IDs and no production markup.
 */
export async function run(input, mode, logger, dependencies = {}) {
  try {
    assertLogger(logger);
    const selectedMode = resolveMode(input?.mode, mode);
    assertInput(input, selectedMode);

    const { brandA, brandB } = getBrands(input);
    const agentDependencies = {
      createResponse,
      ...dependencies
    };
    const model = getStrategyModel(agentDependencies);
    const systemPrompt = selectedMode === "war" ? WAR_SYSTEM_PROMPT : PROFESSIONAL_SYSTEM_PROMPT;

    logger.progress(AGENT_NAME, "shared", "Generating concepts for both brands...", 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        temperature: 0.9,
        input: [
          {
            role: "developer",
            content: systemPrompt
          },
          {
            role: "user",
            content: buildUserPrompt(brandA, brandB, selectedMode)
          }
        ],
        text: buildTextFormat()
      },
      {
        agent: AGENT_NAME,
        brand: "shared"
      }
    );
    const parsed = parseJSONOutput(response);
    const result = buildResult(parsed, brandA.brand_name, brandB.brand_name, selectedMode);

    logger.progress(AGENT_NAME, "shared", "Validated strategist output for both brands.", 90);
    logger.complete(AGENT_NAME, "shared");

    return result;
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("war-strategist failed to prepare campaign concepts.", {
            agent: AGENT_NAME,
            brand: "shared",
            originalError: error
          });

    if (logger && typeof logger.error === "function") {
      logger.error(AGENT_NAME, "shared", agentError);
    }

    throw agentError;
  }
}
