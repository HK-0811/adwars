import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "competitor-finder";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);
const COMPETITOR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["competitors"],
  properties: {
    competitors: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "url", "why"],
        properties: {
          name: { type: "string" },
          url: { type: "string" },
          why: { type: "string" }
        }
      }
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
    throw new AgentError("competitor-finder requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function resolveMode(inputMode, explicitMode, brand) {
  const selectedMode = explicitMode ?? inputMode ?? "professional";

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for competitor finding.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return selectedMode;
}

function extractBrief(input) {
  return input?.brief ?? input;
}

function assertInput(brief, brand) {
  if (!brief?.brand_name || !Array.isArray(brief.competitors) || brief.competitors.length === 0) {
    throw new AgentError("competitor-finder requires a brand brief with at least one competitor.", {
      agent: AGENT_NAME,
      brand
    });
  }
}

function buildTextFormat() {
  return {
    format: {
      type: "json_schema",
      name: "competitor_shortlist",
      strict: true,
      description: "Top three enriched competitors for a brand.",
      schema: COMPETITOR_SCHEMA
    }
  };
}

function parseJSONOutput(response, brand) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("competitor-finder received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand,
      originalError: error
    });
  }
}

function normalizeCompetitors(competitors) {
  if (!Array.isArray(competitors)) {
    return [];
  }

  return competitors
    .map((competitor) => ({
      name: String(competitor.name ?? "").trim(),
      url: String(competitor.url ?? "").trim(),
      why: String(competitor.why ?? "").trim()
    }))
    .filter((competitor) => competitor.name && competitor.url && competitor.why)
    .slice(0, 3);
}

function getCompetitorModel(dependencies) {
  if (dependencies.model && typeof dependencies.model === "string") {
    return dependencies.model;
  }

  try {
    return getConfig().agentModels.competitorFinder;
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return DEFAULT_MODEL;
    }

    throw error;
  }
}

/**
 * Enriches the competitor list from the brand brief into the top three rival cards for the UI.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);

    const brief = extractBrief(input);
    assertInput(brief, brand);
    resolveMode(input?.mode, mode, brand);

    const agentDependencies = {
      createResponse,
      ...dependencies
    };
    const model = getCompetitorModel(agentDependencies);

    logger.progress(AGENT_NAME, brand, `Analyzing competitors for ${brief.brand_name}...`, 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        input: `You are enriching a competitor shortlist for ${brief.brand_name}. Based on the candidate competitors ${brief.competitors.join(", ")}, return the three strongest likely rivals. For each, provide the competitor name, likely official URL, and one concise sentence explaining why they are a rival.`,
        text: buildTextFormat()
      },
      {
        agent: AGENT_NAME,
        brand
      }
    );
    const parsed = parseJSONOutput(response, brand);
    const competitors = normalizeCompetitors(parsed.competitors);

    logger.progress(AGENT_NAME, brand, "Prepared enriched competitor shortlist.", 90);
    logger.complete(AGENT_NAME, brand);

    return { competitors };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("competitor-finder failed to prepare competitors.", {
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
