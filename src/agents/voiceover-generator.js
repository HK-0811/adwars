import path from "node:path";

import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { generateSpeech } from "../utils/openai-client.js";
import { writeBuffer } from "../utils/file-helpers.js";

const AGENT_NAME = "voiceover-generator";
const VALID_MODES = new Set(["professional", "war"]);

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("voiceover-generator requires a logger with progress, error, and complete methods.", {
      agent: AGENT_NAME
    });
  }
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function slugify(value) {
  return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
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

function sanitizeNarrationScript(script) {
  const cleaned = normalizeText(script)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(
      (line) =>
        !/^(scene\s+\d+(\s*\(|\s*:)?|visual\s*:|shot\s*:|camera\s*:|transition\s*:|on[- ]screen text\s*:)/i.test(
          line
        )
    )
    .map((line) => line.replace(/^(voiceover|narration)\s*:/i, "").trim())
    .filter(Boolean)
    .join(" ");

  return cleaned.replace(/\s+/g, " ").trim();
}

function extractNarrationFromVideoScript(videoScript) {
  const lines = normalizeText(videoScript)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const voiceoverLines = lines
    .filter((line) => /^voiceover\s*:/i.test(line))
    .map((line) => line.replace(/^voiceover\s*:/i, "").trim())
    .filter(Boolean);

  if (voiceoverLines.length > 0) {
    return sanitizeNarrationScript(voiceoverLines.join(" "));
  }

  return sanitizeNarrationScript(videoScript);
}

function getInstructions(mode, performanceInstructions = "") {
  const baseInstructions =
    mode === "war"
      ? "Speak like a savage comedian roasting a rival brand. Emphasize punchlines with dramatic pauses."
      : "Speak with confident authority like a premium brand narrator.";

  return [baseInstructions, normalizeText(performanceInstructions)].filter(Boolean).join(" ");
}

function buildHeroReelJob(input) {
  const heroReel = input?.hero_reel ?? input;
  const reelId = normalizeText(heroReel?.reel_id) || "hero_reel";
  const conceptName = normalizeText(heroReel?.concept_name) || normalizeText(input?.brand_name) || "Hero Reel";
  const narrationScript = sanitizeNarrationScript(
    heroReel?.narration_script ?? input?.narration_script
  );

  return {
    kind: "hero_reel",
    reel_id: reelId,
    concept_id: normalizeText(heroReel?.concept_id) || "hero_reel_concept",
    concept_name: conceptName,
    narration_script: narrationScript,
    performance_instructions: normalizeText(
      heroReel?.performance_instructions ?? input?.performance_instructions
    ),
    output_name: slugify(reelId || conceptName || "hero_reel")
  };
}

function buildLegacyConceptJob(concept, index) {
  const conceptName = normalizeText(concept?.concept_name) || `Concept ${index + 1}`;

  return {
    kind: "legacy_concept",
    concept_id: normalizeText(concept?.concept_id) || `concept_${index + 1}`,
    concept_name: conceptName,
    narration_script: extractNarrationFromVideoScript(concept?.video_script),
    performance_instructions: "",
    output_name: slugify(conceptName || `concept_${index + 1}`)
  };
}

function resolveVoiceoverJobs(input) {
  if (input?.hero_reel || input?.narration_script) {
    return [buildHeroReelJob(input)];
  }

  return Array.isArray(input?.concepts)
    ? input.concepts.map((concept, index) => buildLegacyConceptJob(concept, index))
    : [];
}

function assertInput(input, mode) {
  if (!VALID_MODES.has(mode)) {
    throw new AgentError(`Unsupported mode "${mode}" for voiceover generation.`, {
      agent: AGENT_NAME,
      brand: input?.brand ?? "shared"
    });
  }

  const jobs = resolveVoiceoverJobs(input);

  if (!input?.brand_name || !input?.voice || jobs.length === 0) {
    throw new AgentError(
      "voiceover-generator requires brand_name, voice, and either hero reel narration or a non-empty concepts array.",
      {
        agent: AGENT_NAME,
        brand: input?.brand ?? "shared"
      }
    );
  }

  for (const job of jobs) {
    if (!job.narration_script) {
      throw new AgentError("voiceover-generator requires a clean narration script for every audio job.", {
        agent: AGENT_NAME,
        brand: input?.brand ?? "shared"
      });
    }
  }
}

function buildOutputPath(outputsRoot, brand, job) {
  const directory = job.kind === "hero_reel" ? "reel_voice" : "voiceovers";

  return path.join(outputsRoot, brand, directory, `${job.output_name}.mp3`);
}

function buildHeroReelResult(input, voiceover) {
  if (!voiceover || voiceover.kind !== "hero_reel") {
    return undefined;
  }

  return {
    ...(input.hero_reel ?? {}),
    reel_id: voiceover.reel_id,
    concept_id: voiceover.concept_id,
    concept_name: voiceover.concept_name,
    narration_script: voiceover.narration_script,
    performance_instructions: voiceover.performance_instructions,
    voiceover: {
      reel_id: voiceover.reel_id,
      concept_id: voiceover.concept_id,
      concept_name: voiceover.concept_name,
      voice: voiceover.voice,
      output_path: voiceover.output_path,
      format: voiceover.format,
      status: voiceover.status
    }
  };
}

/**
 * Generates clean spoken narration for hero reels while preserving legacy per-concept voiceovers.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    assertInput(input, mode);

    const agentDependencies = {
      generateSpeech,
      writeBuffer,
      ...dependencies
    };
    const { outputsRoot } = getRuntimePaths();
    const jobs = resolveVoiceoverJobs(input);

    logger.progress(
      AGENT_NAME,
      brand,
      jobs[0]?.kind === "hero_reel" ? "Generating hero reel voiceover..." : "Generating voiceovers...",
      20
    );
    const voiceovers = await Promise.all(
      jobs.map(async (job) => {
        const instructions = getInstructions(mode, job.performance_instructions);
        const outputPath = buildOutputPath(outputsRoot, brand, job);
        const response = await agentDependencies.generateSpeech(
          job.narration_script,
          input.voice,
          instructions,
          {
            agent: AGENT_NAME,
            brand
          }
        );

        await agentDependencies.writeBuffer(response.buffer, outputPath);

        return {
          kind: job.kind,
          reel_id: job.reel_id,
          concept_id: job.concept_id,
          concept_name: job.concept_name,
          narration_script: job.narration_script,
          performance_instructions: job.performance_instructions,
          voice: input.voice,
          output_path: outputPath,
          format: response.format ?? "mp3",
          status: "generated"
        };
      })
    );

    logger.progress(AGENT_NAME, brand, "Voiceover generation complete.", 90);
    logger.complete(AGENT_NAME, brand);

    return {
      brand,
      brand_name: input.brand_name,
      voice: input.voice,
      voiceovers,
      hero_reel: buildHeroReelResult(input, voiceovers[0])
    };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("voiceover-generator failed to prepare voiceovers.", {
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
