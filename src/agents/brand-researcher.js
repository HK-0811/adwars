import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";

const AGENT_NAME = "brand-researcher";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);

const BRAND_PROFILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "brand_name",
    "tagline",
    "industry",
    "target_audience",
    "brand_voice",
    "key_products",
    "competitors",
    "strengths"
  ],
  properties: {
    brand_name: { type: "string" },
    tagline: { type: "string" },
    industry: { type: "string" },
    target_audience: { type: "string" },
    brand_voice: { type: "string" },
    key_products: { type: "array", items: { type: "string" } },
    competitors: { type: "array", items: { type: "string" } },
    strengths: { type: "array", items: { type: "string" } }
  }
};

const VISUAL_IDENTITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["primary_colors", "style", "mood"],
  properties: {
    primary_colors: {
      type: "array",
      items: { type: "string" },
      minItems: 1
    },
    style: { type: "string" },
    mood: { type: "string" }
  }
};

const WAR_AMMO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["weaknesses", "common_complaints", "funny_takes", "meme_angles"],
  properties: {
    weaknesses: { type: "array", items: { type: "string" } },
    common_complaints: { type: "array", items: { type: "string" } },
    funny_takes: { type: "array", items: { type: "string" } },
    meme_angles: { type: "array", items: { type: "string" } }
  }
};

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("brand-researcher requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function deriveBrandName(url) {
  const hostname = new URL(url).hostname.replace(/^www\./, "");
  const [rootLabel] = hostname.split(".");

  return rootLabel
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function resolveMode(inputMode, explicitMode) {
  const selectedMode = explicitMode ?? inputMode;

  if (!VALID_MODES.has(selectedMode)) {
    throw new AgentError(`Unsupported mode "${selectedMode}" for brand research.`, {
      agent: AGENT_NAME,
      brand: "shared"
    });
  }

  return selectedMode;
}

function assertInput(input) {
  if (!input || typeof input.url !== "string" || input.url.trim() === "") {
    throw new AgentError("brand-researcher requires a non-empty input.url.", {
      agent: AGENT_NAME,
      brand: input?.brand ?? "shared"
    });
  }
}

function parseJSONOutput(response, context) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError(`brand-researcher received invalid JSON for ${context}.`, {
      agent: AGENT_NAME,
      brand: "shared",
      originalError: error
    });
  }
}

function buildTextFormat(name, schema, description) {
  return {
    format: {
      type: "json_schema",
      name,
      strict: true,
      description,
      schema
    }
  };
}

function buildScreenshotUrl(url) {
  return `https://image.thum.io/get/width/1440/noanimate/${url}`;
}

async function analyzeVisualIdentity(agentDependencies, payload, options, url) {
  try {
    return await agentDependencies.createResponse(payload, options);
  } catch (error) {
    const fallbackPayload = {
      model: payload.model,
      input: `The screenshot fetch may have failed. Infer the likely visual identity of the brand website at ${url} from the brand context and URL. Return only structured data.`,
      text: payload.text
    };

    return agentDependencies.createResponse(fallbackPayload, options);
  }
}

function normalizeStringArray(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  return values
    .map((value) => String(value).trim())
    .filter(Boolean);
}

function getResearchModel(dependencies) {
  if (dependencies.model && typeof dependencies.model === "string") {
    return dependencies.model;
  }

  try {
    return getConfig().agentModels.brandResearcher;
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return DEFAULT_MODEL;
    }

    throw error;
  }
}

/**
 * Researches a brand via web search and vision, then returns the brand brief schema from CODEX.md.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "brand_a";
  const url = input?.url?.trim();
  const displayName = url ? deriveBrandName(url) : "brand";

  try {
    assertLogger(logger);
    assertInput(input);

    const selectedMode = resolveMode(input?.mode, mode);
    const agentDependencies = {
      createResponse,
      ...dependencies
    };
    const model = getResearchModel(agentDependencies);

    logger.progress(AGENT_NAME, brand, `Researching ${displayName}...`, 15);
    const profileResponse = await agentDependencies.createResponse(
      {
        model,
        include: ["web_search_call.action.sources"],
        tools: [{ type: "web_search", search_context_size: "high" }],
        input: `Research the brand at ${url}. Find the official brand name, tagline, industry, major products or services, target audience, social presence signals, likely competitors, and brand strengths. Use current web search results and return only the requested schema.`,
        text: buildTextFormat(
          "brand_profile",
          BRAND_PROFILE_SCHEMA,
          "Structured brand profile derived from web research."
        )
      },
      {
        agent: AGENT_NAME,
        brand
      }
    );
    const brandProfile = parseJSONOutput(profileResponse, "brand profile");

    logger.progress(AGENT_NAME, brand, "Analyzing visual identity...", 45);
    const visualResponse = await analyzeVisualIdentity(
      agentDependencies,
      {
        model,
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: `Analyze the visual identity of ${brandProfile.brand_name} using this website screenshot and the site URL ${url}. Focus on primary colors, visual style, and overall mood. Return only the requested schema.`
              },
              {
                type: "input_image",
                image_url: buildScreenshotUrl(url),
                detail: "low"
              }
            ]
          }
        ],
        text: buildTextFormat(
          "visual_identity",
          VISUAL_IDENTITY_SCHEMA,
          "Structured visual identity analysis for the brand website."
        )
      },
      {
        agent: AGENT_NAME,
        brand
      },
      url
    );
    const visualIdentity = parseJSONOutput(visualResponse, "visual identity");

    let warAmmo = {
      weaknesses: [],
      common_complaints: [],
      funny_takes: [],
      meme_angles: []
    };

    if (selectedMode === "war") {
      logger.progress(AGENT_NAME, brand, "Gathering war ammo...", 70);
      const warAmmoResponse = await agentDependencies.createResponse(
        {
          model,
          include: ["web_search_call.action.sources"],
          tools: [{ type: "web_search", search_context_size: "high" }],
          input: `Search for "${brandProfile.brand_name} complaints", "${brandProfile.brand_name} memes", and "${brandProfile.brand_name} vs". Summarize recurring weaknesses, customer complaints, funny takes, and meme angles that could be used in a competitive roast ad. Return only the requested schema.`,
          text: buildTextFormat(
            "war_ammo",
            WAR_AMMO_SCHEMA,
            "Structured war-mode research ammunition for attack ads."
          )
        },
        {
          agent: AGENT_NAME,
          brand
        }
      );
      warAmmo = parseJSONOutput(warAmmoResponse, "war ammo");
    }

    const brief = {
      brand_name: brandProfile.brand_name,
      tagline: brandProfile.tagline,
      industry: brandProfile.industry,
      target_audience: brandProfile.target_audience,
      brand_voice: brandProfile.brand_voice,
      visual_identity: {
        primary_colors: normalizeStringArray(visualIdentity.primary_colors),
        style: visualIdentity.style,
        mood: visualIdentity.mood
      },
      key_products: normalizeStringArray(brandProfile.key_products),
      competitors: normalizeStringArray(brandProfile.competitors),
      strengths: normalizeStringArray(brandProfile.strengths),
      war_ammo: {
        weaknesses: normalizeStringArray(warAmmo.weaknesses),
        common_complaints: normalizeStringArray(warAmmo.common_complaints),
        funny_takes: normalizeStringArray(warAmmo.funny_takes),
        meme_angles: normalizeStringArray(warAmmo.meme_angles)
      }
    };

    logger.progress(AGENT_NAME, brand, `Research complete for ${brief.brand_name}.`, 95);
    logger.complete(AGENT_NAME, brand);

    return brief;
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("brand-researcher failed to prepare a brand brief.", {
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
