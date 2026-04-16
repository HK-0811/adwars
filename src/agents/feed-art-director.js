import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "feed-art-director";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);
const POSTER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "concept_id",
    "headline",
    "subhead",
    "layout_direction",
    "text_safe_zones",
    "mocking_angle",
    "visual_prompt"
  ],
  properties: {
    concept_id: { type: "string" },
    headline: { type: "string" },
    subhead: { type: "string" },
    layout_direction: { type: "string" },
    text_safe_zones: {
      type: "array",
      minItems: 2,
      items: { type: "string" }
    },
    mocking_angle: { type: "string" },
    visual_prompt: { type: "string" }
  }
};

const FEED_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["posters"],
  properties: {
    posters: {
      type: "array",
      minItems: 2,
      maxItems: 2,
      items: POSTER_SCHEMA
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
    throw new AgentError("feed-art-director requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function resolveMode(inputMode, explicitMode, brand) {
  const selectedMode = explicitMode ?? inputMode;

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for feed art direction.`, {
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
    throw new AgentError("feed-art-director requires input.brief.brand_name.", {
      agent: AGENT_NAME,
      brand
    });
  }

  if (concepts.length !== 2) {
    throw new AgentError("feed-art-director requires exactly 2 strategy concepts.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const invalidConcept = concepts.find(
    (concept) => !concept?.concept_id || !concept?.concept_name || !concept?.hook || !concept?.attack_angle
  );

  if (invalidConcept) {
    throw new AgentError("feed-art-director requires concept_id, concept_name, hook, and attack_angle on every concept.", {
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
    return agentModels?.feedArtDirector ?? models?.fast ?? DEFAULT_MODEL;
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
      name: "feed_poster_execution_briefs",
      strict: true,
      description: "Two execution briefs for Instagram feed posters mapped one-to-one to strategy concepts.",
      schema: FEED_SCHEMA
    }
  };
}

function buildPrompt(brief, concepts, mode) {
  const modeGuidance =
    mode === "war"
      ? "War mode: make the mocking angle explicit, strategic, and socially legible."
      : "Professional mode: keep the competitive framing sharp but premium.";

  return [
    `Create exactly 2 Instagram feed poster execution briefs for ${brief.brand_name}.`,
    "Each poster maps one-to-one to one provided concept_id.",
    "This is for a 1080x1350 Instagram feed poster.",
    "Write like an art director preparing image-generation-ready briefs.",
    "Keep the text concise enough for a feed ad and think in a 4:5 composition.",
    modeGuidance,
    `Brand brief:\n${JSON.stringify(brief, null, 2)}`,
    `Strategy concepts:\n${JSON.stringify(concepts, null, 2)}`
  ].join("\n\n");
}

function parseJSONOutput(response, brand) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("feed-art-director received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand,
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

function normalizeTextSafeZones(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((item) => String(item).trim()).filter(Boolean);
}

function normalizePoster(entry, conceptMap, brand) {
  const concept = conceptMap.get(String(entry?.concept_id ?? "").trim());

  if (!concept) {
    throw new AgentError("feed-art-director returned an unknown concept_id.", {
      agent: AGENT_NAME,
      brand
    });
  }

  const poster = {
    poster_id: `${concept.concept_id}_feed_${slugify(concept.concept_name) || "poster"}`,
    concept_id: concept.concept_id,
    concept_name: concept.concept_name,
    format: "1080x1350",
    platform: "instagram_feed",
    headline: String(entry?.headline ?? "").trim(),
    subhead: String(entry?.subhead ?? "").trim(),
    layout_direction: String(entry?.layout_direction ?? "").trim(),
    text_safe_zones: normalizeTextSafeZones(entry?.text_safe_zones),
    mocking_angle: String(entry?.mocking_angle ?? "").trim(),
    visual_prompt: String(entry?.visual_prompt ?? "").trim()
  };

  if (
    !poster.headline ||
    !poster.subhead ||
    !poster.layout_direction ||
    poster.text_safe_zones.length < 2 ||
    !poster.mocking_angle ||
    !poster.visual_prompt
  ) {
    throw new AgentError(`feed-art-director returned incomplete poster direction for ${concept.concept_name}.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return poster;
}

function validatePosters(rawPosters, concepts, brand) {
  if (!Array.isArray(rawPosters) || rawPosters.length !== concepts.length) {
    throw new AgentError(`feed-art-director must return exactly ${concepts.length} posters.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  const conceptMap = new Map(concepts.map((concept) => [concept.concept_id, concept]));
  const posters = rawPosters.map((entry) => normalizePoster(entry, conceptMap, brand));
  const receivedIds = new Set(posters.map((poster) => poster.concept_id));

  if (receivedIds.size !== concepts.length) {
    throw new AgentError("feed-art-director must map each strategy concept exactly once.", {
      agent: AGENT_NAME,
      brand
    });
  }

  for (const concept of concepts) {
    if (!receivedIds.has(concept.concept_id)) {
      throw new AgentError(`feed-art-director did not return a poster for ${concept.concept_name}.`, {
        agent: AGENT_NAME,
        brand
      });
    }
  }

  return posters;
}

/**
 * Maps two strategic concepts into two 1080x1350 Instagram feed poster execution briefs.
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

    logger.progress(AGENT_NAME, brand, "Mapping strategy concepts to feed posters...", 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        temperature: 0.85,
        input: [
          {
            role: "developer",
            content:
              "You are a senior feed ad art director. Translate strategy concepts into crisp Instagram feed poster execution briefs."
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
    const posters = validatePosters(parsed.posters, concepts, brand);

    logger.progress(AGENT_NAME, brand, "Prepared feed poster execution briefs.", 90);
    logger.complete(AGENT_NAME, brand);

    return {
      brand,
      brand_name: brief.brand_name,
      posters
    };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("feed-art-director failed to prepare feed poster briefs.", {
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
