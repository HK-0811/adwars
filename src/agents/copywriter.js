import path from "node:path";

import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { createResponse } from "../utils/openai-client.js";
import { writeJSON } from "../utils/file-helpers.js";

const AGENT_NAME = "copywriter";
const DEFAULT_MODEL = "gpt-5.4-mini";
const VALID_MODES = new Set(["professional", "war"]);
const COPY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["copy"],
  properties: {
    copy: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["concept_name", "instagram", "facebook", "story", "twitter"],
        properties: {
          concept_name: { type: "string" },
          instagram: {
            type: "object",
            additionalProperties: false,
            required: ["caption", "hashtags"],
            properties: {
              caption: { type: "string" },
              hashtags: { type: "array", items: { type: "string" } }
            }
          },
          facebook: {
            type: "object",
            additionalProperties: false,
            required: ["headline", "primary_text", "description"],
            properties: {
              headline: { type: "string" },
              primary_text: { type: "string" },
              description: { type: "string" }
            }
          },
          story: {
            type: "object",
            additionalProperties: false,
            required: ["text_overlay", "cta_text"],
            properties: {
              text_overlay: { type: "string" },
              cta_text: { type: "string" }
            }
          },
          twitter: { type: "string" }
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
    throw new AgentError("copywriter requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function slugify(value) {
  return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeTextList(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((entry) => normalizeText(entry)).filter(Boolean);
}

function normalizePosterExecution(poster, index) {
  const conceptName =
    normalizeText(poster?.concept_name) ||
    normalizeText(poster?.headline) ||
    normalizeText(poster?.title) ||
    `Poster ${index + 1}`;
  const posterId = normalizeText(poster?.poster_id) || `poster_${index + 1}`;
  const conceptId = normalizeText(poster?.concept_id) || `concept_${index + 1}`;

  return {
    poster_id: posterId,
    concept_id: conceptId,
    concept_name: conceptName,
    format: normalizeText(poster?.format) || "1080x1350",
    platform: normalizeText(poster?.platform) || "instagram_feed",
    headline: normalizeText(poster?.headline),
    subhead: normalizeText(poster?.subhead),
    layout_direction: normalizeText(poster?.layout_direction),
    text_safe_zones: normalizeTextList(poster?.text_safe_zones),
    visual_prompt: normalizeText(poster?.visual_prompt),
    mocking_angle: normalizeText(poster?.mocking_angle),
    roast_target: normalizeText(poster?.roast_target)
  };
}

function normalizeConceptExecution(concept, index) {
  const conceptName = normalizeText(concept?.concept_name) || `Concept ${index + 1}`;

  return {
    poster_id: normalizeText(concept?.poster_id) || `poster_${index + 1}`,
    concept_id: normalizeText(concept?.concept_id) || `concept_${index + 1}`,
    concept_name: conceptName,
    format: "1080x1350",
    platform: "instagram_feed",
    headline: normalizeText(concept?.hook),
    subhead: normalizeText(concept?.cta),
    layout_direction: normalizeText(concept?.visual_direction),
    text_safe_zones: [],
    visual_prompt: normalizeText(concept?.visual_prompt || concept?.visual_direction),
    mocking_angle: normalizeText(concept?.attack_angle),
    roast_target: normalizeText(concept?.roast_target)
  };
}

function resolvePosterExecutions(input) {
  const feedPosters = Array.isArray(input?.feed_posters)
    ? input.feed_posters.map((poster, index) => normalizePosterExecution(poster, index))
    : [];

  if (feedPosters.length > 0) {
    return feedPosters;
  }

  return Array.isArray(input?.concepts)
    ? input.concepts.map((concept, index) => normalizeConceptExecution(concept, index))
    : [];
}

function assertInput(input, mode) {
  if (!VALID_MODES.has(mode)) {
    throw new AgentError(`Unsupported mode "${mode}" for copywriting.`, {
      agent: AGENT_NAME,
      brand: input?.brand ?? "shared"
    });
  }

  const executions = resolvePosterExecutions(input);

  if (!input?.brief?.brand_name || executions.length === 0) {
    throw new AgentError(
      "copywriter requires input.brief.brand_name and at least one feed poster execution.",
      {
        agent: AGENT_NAME,
        brand: input?.brand ?? "shared"
      }
    );
  }
}

function getRuntimePaths() {
  try {
    return getConfig().paths;
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return {
        outputsRoot: path.resolve(process.cwd(), "outputs")
      };
    }

    throw error;
  }
}

function getCopywriterModel(dependencies) {
  if (dependencies.model && typeof dependencies.model === "string") {
    return dependencies.model;
  }

  try {
    return getConfig().agentModels.copywriter;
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
      name: "campaign_copy",
      strict: true,
      description: "Per-poster ad copy for Instagram, Facebook, Story, and Twitter/X.",
      schema: COPY_SCHEMA
    }
  };
}

function buildPrompt(input, mode, executions) {
  const brandName = input.brief.brand_name;
  const modeGuidance =
    mode === "war"
      ? "War mode: directly name the competitor, mock them, and make every format feel like a sharp competitive takedown with a real strategic edge."
      : "Professional mode: stay polished and strategic, highlighting strengths while subtly framing the competitor as weaker.";

  return [
    `Generate platform copy for ${brandName}'s Instagram feed poster executions.`,
    modeGuidance,
    "These are feed poster executions, not video scripts. Write copy for the poster campaigns only.",
    "Return one copy object for each poster execution in the same order provided.",
    `Brand brief:\n${JSON.stringify(input.brief, null, 2)}`,
    `Feed poster executions:\n${JSON.stringify(executions, null, 2)}`
  ].join("\n\n");
}

function parseResponse(response, brand) {
  try {
    return JSON.parse(response.output_text);
  } catch (error) {
    throw new AgentError("copywriter received invalid JSON from the model.", {
      agent: AGENT_NAME,
      brand,
      originalError: error
    });
  }
}

function normalizeEntry(entry, execution) {
  return {
    poster_id: normalizeText(entry?.poster_id) || execution.poster_id,
    concept_id: normalizeText(entry?.concept_id) || execution.concept_id,
    concept_name: normalizeText(entry?.concept_name) || execution.concept_name,
    instagram: {
      caption: normalizeText(entry?.instagram?.caption),
      hashtags: Array.isArray(entry?.instagram?.hashtags)
        ? entry.instagram.hashtags.map((tag) => normalizeText(tag)).filter(Boolean)
        : []
    },
    facebook: {
      headline: normalizeText(entry?.facebook?.headline),
      primary_text: normalizeText(entry?.facebook?.primary_text),
      description: normalizeText(entry?.facebook?.description)
    },
    story: {
      text_overlay: normalizeText(entry?.story?.text_overlay),
      cta_text: normalizeText(entry?.story?.cta_text)
    },
    twitter: normalizeText(entry?.twitter)
  };
}

function validateCopy(entries, executions, brand) {
  if (!Array.isArray(entries) || entries.length !== executions.length) {
    throw new AgentError(`copywriter must return ${executions.length} copy objects for ${brand}.`, {
      agent: AGENT_NAME,
      brand
    });
  }

  return entries.map((entry, index) => {
    const normalizedEntry = normalizeEntry(entry, executions[index]);

    if (
      !normalizedEntry.concept_name ||
      !normalizedEntry.instagram.caption ||
      !normalizedEntry.facebook.headline ||
      !normalizedEntry.facebook.primary_text ||
      !normalizedEntry.story.text_overlay ||
      !normalizedEntry.story.cta_text ||
      !normalizedEntry.twitter
    ) {
      throw new AgentError(`copywriter returned incomplete copy for ${brand}.`, {
        agent: AGENT_NAME,
        brand
      });
    }

    return normalizedEntry;
  });
}

function buildFeedPosterResults(executions, copy) {
  const copyByPosterId = new Map(copy.map((entry) => [entry.poster_id, entry]));

  return executions.map((execution) => ({
    ...execution,
    copy: copyByPosterId.get(execution.poster_id)
  }));
}

/**
 * Generates platform copy for feed poster executions while preserving the legacy copy array.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    assertInput(input, mode);

    const agentDependencies = {
      createResponse,
      writeJSON,
      ...dependencies
    };
    const model = getCopywriterModel(agentDependencies);
    const { outputsRoot } = getRuntimePaths();
    const posterExecutions = resolvePosterExecutions(input);

    logger.progress(AGENT_NAME, brand, "Generating feed poster copy...", 20);
    const response = await agentDependencies.createResponse(
      {
        model,
        temperature: 0.8,
        input: [
          {
            role: "developer",
            content:
              mode === "war"
                ? "You write savage but effective platform-native competitive ad copy for Instagram feed poster campaigns."
                : "You write premium competitive positioning copy for Instagram feed poster campaigns with a polished agency tone."
          },
          {
            role: "user",
            content: buildPrompt(input, mode, posterExecutions)
          }
        ],
        text: buildTextFormat()
      },
      {
        agent: AGENT_NAME,
        brand
      }
    );
    const parsed = parseResponse(response, brand);
    const copy = validateCopy(parsed.copy, posterExecutions, brand);

    await Promise.all(
      copy.map((entry, index) =>
        agentDependencies.writeJSON(
          path.join(
            outputsRoot,
            brand,
            "copy",
            `${slugify(entry.poster_id || entry.concept_name || `poster_${index + 1}`)}.json`
          ),
          entry
        )
      )
    );

    logger.progress(AGENT_NAME, brand, "Feed poster copy generation complete.", 90);
    logger.complete(AGENT_NAME, brand);

    return {
      brand,
      brand_name: input.brief.brand_name,
      copy,
      feed_posters: buildFeedPosterResults(posterExecutions, copy)
    };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("copywriter failed to prepare copy.", {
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
