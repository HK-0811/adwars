import path from "node:path";
import { execFileSync as runCommand } from "node:child_process";
import { access, rename, rm } from "node:fs/promises";

import { getConfig } from "../utils/config.js";
import { AgentError } from "../utils/errors.js";
import { generateImage } from "../utils/openai-client.js";
import { writeBase64Image } from "../utils/file-helpers.js";

const AGENT_NAME = "visual-generator";
const VALID_MODES = new Set(["professional", "war"]);
const MAX_ATTEMPTS_PER_ASSET = 3;
const DEFAULT_SOURCE_SIZE = "1024x1536";
const FFMPEG_BINARY = process.env.FFMPEG_PATH || "ffmpeg";
const ROLE_CONFIG = {
  feed_poster: {
    role: "feed_poster",
    width: 1080,
    height: 1350,
    aspectRatio: "4:5",
    directory: "feed_posters",
    label: "poster",
    platform: "instagram_feed"
  },
  reel_scene: {
    role: "reel_scene",
    width: 1080,
    height: 1920,
    aspectRatio: "9:16",
    directory: "reel_scenes",
    label: "scene",
    platform: "instagram_reel"
  }
};

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("visual-generator requires a logger with progress, error, and complete methods.", {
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

function getRoleConfig(role) {
  return ROLE_CONFIG[role] ?? ROLE_CONFIG.feed_poster;
}

function buildFeedPosterRequest(poster, index) {
  const roleConfig = getRoleConfig("feed_poster");
  const conceptName =
    normalizeText(poster?.concept_name) ||
    normalizeText(poster?.headline) ||
    normalizeText(poster?.title) ||
    `Poster ${index + 1}`;
  const posterId = normalizeText(poster?.poster_id) || `poster_${index + 1}`;

  return {
    role: roleConfig.role,
    asset_key: `feed_poster:${posterId}`,
    poster_id: posterId,
    concept_id: normalizeText(poster?.concept_id) || `concept_${index + 1}`,
    concept_name: conceptName,
    headline: normalizeText(poster?.headline),
    subhead: normalizeText(poster?.subhead),
    layout_direction: normalizeText(poster?.layout_direction),
    text_safe_zones: normalizeTextList(poster?.text_safe_zones),
    visual_prompt: normalizeText(poster?.visual_prompt),
    mocking_angle: normalizeText(poster?.mocking_angle),
    roast_target: normalizeText(poster?.roast_target),
    platform: normalizeText(poster?.platform) || roleConfig.platform,
    format: normalizeText(poster?.format) || `${roleConfig.width}x${roleConfig.height}`
  };
}

function buildLegacyPosterRequest(concept, index) {
  const roleConfig = getRoleConfig("feed_poster");
  const conceptName = normalizeText(concept?.concept_name) || `Concept ${index + 1}`;

  return {
    role: roleConfig.role,
    asset_key: `feed_poster:${normalizeText(concept?.poster_id) || `poster_${index + 1}`}`,
    poster_id: normalizeText(concept?.poster_id) || `poster_${index + 1}`,
    concept_id: normalizeText(concept?.concept_id) || `concept_${index + 1}`,
    concept_name: conceptName,
    headline: normalizeText(concept?.hook),
    subhead: normalizeText(concept?.cta),
    layout_direction: normalizeText(concept?.visual_direction),
    text_safe_zones: [],
    visual_prompt: normalizeText(concept?.visual_prompt || concept?.visual_direction),
    mocking_angle: normalizeText(concept?.attack_angle),
    roast_target: normalizeText(concept?.roast_target),
    platform: roleConfig.platform,
    format: `${roleConfig.width}x${roleConfig.height}`
  };
}

function buildReelSceneRequest(scene, index, heroReel) {
  const roleConfig = getRoleConfig("reel_scene");
  const reelId = normalizeText(heroReel?.reel_id) || "hero_reel";
  const sceneId = normalizeText(scene?.scene_id) || `scene_${index + 1}`;

  return {
    role: roleConfig.role,
    asset_key: `reel_scene:${reelId}:${sceneId}`,
    reel_id: reelId,
    scene_id: sceneId,
    concept_id: normalizeText(heroReel?.concept_id) || `concept_${index + 1}`,
    concept_name:
      normalizeText(heroReel?.concept_name) || normalizeText(scene?.concept_name) || "Hero Reel",
    visual_prompt: normalizeText(scene?.visual_prompt),
    shot_purpose: normalizeText(scene?.shot_purpose),
    camera_framing: normalizeText(scene?.camera_framing),
    on_screen_text: normalizeText(scene?.on_screen_text),
    transition: normalizeText(scene?.transition),
    duration_seconds:
      Number.isFinite(scene?.duration_seconds) && scene.duration_seconds > 0
        ? scene.duration_seconds
        : undefined,
    roast_target: normalizeText(heroReel?.roast_target || scene?.roast_target),
    platform: roleConfig.platform,
    format: `${roleConfig.width}x${roleConfig.height}`
  };
}

function resolveAssetRequests(input) {
  const requests = [];

  if (Array.isArray(input?.feed_posters) && input.feed_posters.length > 0) {
    requests.push(...input.feed_posters.map((poster, index) => buildFeedPosterRequest(poster, index)));
  } else if (Array.isArray(input?.concepts) && input.concepts.length > 0) {
    requests.push(...input.concepts.map((concept, index) => buildLegacyPosterRequest(concept, index)));
  }

  if (Array.isArray(input?.hero_reel?.scenes) && input.hero_reel.scenes.length > 0) {
    requests.push(
      ...input.hero_reel.scenes.map((scene, index) => buildReelSceneRequest(scene, index, input.hero_reel))
    );
  }

  return requests;
}

function assertInput(input, mode) {
  if (!VALID_MODES.has(mode)) {
    throw new AgentError(`Unsupported mode "${mode}" for visual generation.`, {
      agent: AGENT_NAME,
      brand: input?.brand ?? "shared"
    });
  }

  if (!input?.brief?.brand_name || resolveAssetRequests(input).length === 0) {
    throw new AgentError(
      "visual-generator requires input.brief.brand_name and at least one feed poster or reel scene request.",
      {
        agent: AGENT_NAME,
        brand: input?.brand ?? "shared"
      }
    );
  }
}

function getAssetTitle(request, index) {
  if (request.role === "reel_scene") {
    return `${request.concept_name || "Hero Reel"} ${request.scene_id || `scene_${index + 1}`}`.trim();
  }

  return request.concept_name || `Poster ${index + 1}`;
}

function buildOutputPath(outputsRoot, brand, request, index) {
  const roleConfig = getRoleConfig(request.role);
  const fileName =
    request.role === "reel_scene"
      ? `${slugify(request.reel_id || "hero_reel")}_${slugify(request.scene_id || `scene_${index + 1}`)}.png`
      : `${slugify(request.poster_id || request.concept_name || `poster_${index + 1}`)}.png`;

  return path.join(outputsRoot, brand, roleConfig.directory, fileName);
}

function getBrandColors(brief) {
  const colors = Array.isArray(brief?.visual_identity?.primary_colors)
    ? brief.visual_identity.primary_colors.filter(Boolean)
    : [];

  return colors.length > 0 ? colors.join(", ") : "brand colors not specified";
}

function buildFeedPosterPrompt(brief, request, roleConfig, mode, options = {}) {
  const promptParts = [
    `Create an Instagram feed ad poster for ${brief.brand_name}.`,
    `Final deliverable: ${roleConfig.width}x${roleConfig.height}, ${roleConfig.aspectRatio} vertical.`,
    "This is a polished feed poster, not a website hero, square post, or video frame.",
    "Use bold composition, clean hierarchy, and enough breathing room for a premium ad layout.",
    `Brand colors: ${getBrandColors(brief)}.`,
    `Mood: ${normalizeText(brief?.visual_identity?.mood) || "brand-aligned and high-energy"}.`,
    `Headline: "${request.headline || request.concept_name}".`,
    request.subhead ? `Subhead: "${request.subhead}".` : "",
    request.layout_direction ? `Layout direction: ${request.layout_direction}.` : "",
    request.text_safe_zones.length > 0
      ? `Text safe zones: ${request.text_safe_zones.join(", ")}.`
      : "Keep the main headline in a text-safe area suitable for Instagram feed cropping.",
    request.visual_prompt
      ? `Visual brief: ${request.visual_prompt}.`
      : "Visual brief: striking poster composition with a clear hero subject and strong brand styling.",
    request.mocking_angle ? `Mocking angle: ${request.mocking_angle}.` : ""
  ].filter(Boolean);

  if (mode === "war") {
    if (options.variant === "fallback_softened") {
      promptParts.push(
        `Make the competitive jab toward ${request.roast_target || "the competitor"} symbolic and satirical. Avoid exact logos, app UI, or direct trademark mimicry.`
      );
    } else if (options.variant === "fallback_brand_safe") {
      promptParts.push(
        "Keep the competitive angle implied through contrast, irony, and mood rather than explicit ridicule."
      );
    } else {
      promptParts.push(
        `This is a competitive attack ad poster. Mock or reference ${request.roast_target || "the competitor"} with a real strategic sting.`
      );
    }
  }

  return promptParts.join(" ");
}

function buildReelScenePrompt(brief, request, roleConfig, mode, options = {}) {
  const promptParts = [
    `Create a cinematic Instagram Reel scene for ${brief.brand_name}.`,
    `Final deliverable: ${roleConfig.width}x${roleConfig.height}, ${roleConfig.aspectRatio} vertical.`,
    "This is one shot from a fast 15-second competitive ad, not a poster.",
    "Avoid poster-style centered layouts. Build a real scene with depth, action, props, lighting, and a clear camera moment.",
    `Brand colors: ${getBrandColors(brief)}.`,
    `Mood: ${normalizeText(brief?.visual_identity?.mood) || "confident and cinematic"}.`,
    request.shot_purpose ? `Shot purpose: ${request.shot_purpose}.` : "",
    request.camera_framing ? `Camera framing: ${request.camera_framing}.` : "",
    request.visual_prompt
      ? `Scene brief: ${request.visual_prompt}.`
      : "Scene brief: vivid, ad-grade cinematic storytelling with a clear competitive point.",
    request.on_screen_text ? `On-screen text if naturally integrated: "${request.on_screen_text}".` : ""
  ].filter(Boolean);

  if (mode === "war") {
    if (options.variant === "fallback_softened") {
      promptParts.push(
        `Reference ${request.roast_target || "the competitor"} through symbolism, parody, or indirect cues instead of exact logos or product UI.`
      );
    } else if (options.variant === "fallback_brand_safe") {
      promptParts.push(
        "Keep the scene brand-safe and satirical. Suggest the rival through story context and contrast rather than explicit mockery."
      );
    } else {
      promptParts.push(
        `This is a competitive attack ad shot. The scene should mock or reference ${request.roast_target || "the competitor"} while staying visually sharp.`
      );
    }
  }

  return promptParts.join(" ");
}

function buildPrompt(request, brief, mode, options = {}) {
  const roleConfig = getRoleConfig(request.role);

  if (request.role === "reel_scene") {
    return buildReelScenePrompt(brief, request, roleConfig, mode, options);
  }

  return buildFeedPosterPrompt(brief, request, roleConfig, mode, options);
}

function buildPromptVariants(request, brief, mode) {
  const variants = [
    {
      prompt: buildPrompt(request, brief, mode),
      variant: "primary"
    }
  ];

  if (mode === "war") {
    variants.push({
      prompt: buildPrompt(request, brief, mode, { variant: "fallback_softened" }),
      variant: "fallback_softened"
    });
  }

  variants.push({
    prompt: buildPrompt(request, brief, mode, { variant: "fallback_brand_safe" }),
    variant: "fallback_brand_safe"
  });

  return variants.slice(0, MAX_ATTEMPTS_PER_ASSET);
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function buildNormalizationCommand(inputPath, outputPath, roleConfig) {
  return [
    "-y",
    "-i",
    inputPath,
    "-vf",
    `scale=${roleConfig.width}:${roleConfig.height}:force_original_aspect_ratio=increase,crop=${roleConfig.width}:${roleConfig.height}`,
    outputPath
  ];
}

async function normalizeImageFile(outputPath, roleConfig, dependencies) {
  if (!(await fileExists(outputPath))) {
    return {
      normalized: false
    };
  }

  const normalizedPath = outputPath.replace(/\.png$/i, "_normalized.png");

  try {
    dependencies.execSync(FFMPEG_BINARY, buildNormalizationCommand(outputPath, normalizedPath, roleConfig), {
      stdio: "pipe"
    });
    await rename(normalizedPath, outputPath);

    return {
      normalized: true
    };
  } catch (error) {
    await rm(normalizedPath, { force: true }).catch(() => {});

    return {
      normalized: false,
      normalization_error: error?.message
    };
  }
}

function createFailedAsset(request, outputPath, promptVariants, lastError) {
  const roleConfig = getRoleConfig(request.role);

  return {
    role: request.role,
    concept_id: request.concept_id,
    concept_name: request.concept_name,
    poster_id: request.poster_id,
    reel_id: request.reel_id,
    scene_id: request.scene_id,
    platform: request.platform || roleConfig.platform,
    prompt: promptVariants[promptVariants.length - 1]?.prompt ?? "",
    prompt_variant: promptVariants[promptVariants.length - 1]?.variant ?? "primary",
    output_path: outputPath,
    format: "png",
    width: roleConfig.width,
    height: roleConfig.height,
    aspect_ratio: roleConfig.aspectRatio,
    attempt_count: promptVariants.length,
    status: "failed",
    error: lastError?.message || "Unknown image generation failure."
  };
}

function buildFeedPosterResults(sourceFeedPosters, feedAssets) {
  const normalizedFeedPosters =
    Array.isArray(sourceFeedPosters) && sourceFeedPosters.length > 0
      ? sourceFeedPosters.map((poster, index) => buildFeedPosterRequest(poster, index))
      : feedAssets.map((asset, index) => buildLegacyPosterRequest(asset, index));
  const assetMap = new Map(feedAssets.map((asset) => [asset.poster_id, asset]));

  return normalizedFeedPosters.map((poster) => ({
    ...poster,
    image: assetMap.get(poster.poster_id)
  }));
}

function buildHeroReelResult(heroReel, sceneAssets) {
  if (!heroReel || !Array.isArray(heroReel.scenes)) {
    return undefined;
  }

  const assetMap = new Map(sceneAssets.map((asset) => [asset.scene_id, asset]));

  return {
    ...heroReel,
    format: normalizeText(heroReel.format) || "1080x1920",
    scenes: heroReel.scenes.map((scene, index) => ({
      ...scene,
      scene_id: normalizeText(scene?.scene_id) || `scene_${index + 1}`,
      image: assetMap.get(normalizeText(scene?.scene_id) || `scene_${index + 1}`)
    }))
  };
}

function getStartMessage(requests) {
  const hasFeedPosters = requests.some((request) => request.role === "feed_poster");
  const hasReelScenes = requests.some((request) => request.role === "reel_scene");

  if (hasFeedPosters && hasReelScenes) {
    return "Generating feed posters and reel scenes...";
  }

  if (hasReelScenes) {
    return "Generating reel scenes...";
  }

  return "Generating feed posters...";
}

/**
 * Generates feed poster and reel scene images with per-asset failure isolation and compatibility outputs.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    assertInput(input, mode);

    const agentDependencies = {
      generateImage,
      writeBase64Image,
      execSync: runCommand,
      ...dependencies
    };
    const { outputsRoot } = getRuntimePaths();
    const requests = resolveAssetRequests(input);

    logger.progress(AGENT_NAME, brand, getStartMessage(requests), 20);
    const renderedAssets = await Promise.all(
      requests.map(async (request, index) => {
        const roleConfig = getRoleConfig(request.role);
        const outputPath = buildOutputPath(outputsRoot, brand, request, index);
        const promptVariants = buildPromptVariants(request, input.brief, mode);
        const displayName = getAssetTitle(request, index);
        let lastError;

        for (let attemptIndex = 0; attemptIndex < promptVariants.length; attemptIndex += 1) {
          const { prompt, variant } = promptVariants[attemptIndex];

          try {
            if (attemptIndex > 0) {
              logger.progress(
                AGENT_NAME,
                brand,
                `Retrying ${displayName} ${roleConfig.label} (${attemptIndex + 1}/${promptVariants.length})...`,
                Math.min(75, 30 + attemptIndex * 10)
              );
            }

            const response = await agentDependencies.generateImage(prompt, {
              agent: AGENT_NAME,
              brand,
              size: DEFAULT_SOURCE_SIZE
            });
            const [image] = response.images ?? [];

            if (!image?.base64) {
              throw new Error("No generated image returned.");
            }

            await agentDependencies.writeBase64Image(image.base64, outputPath);
            const normalization = await normalizeImageFile(outputPath, roleConfig, agentDependencies);

            return {
              role: request.role,
              concept_id: request.concept_id,
              concept_name: request.concept_name,
              poster_id: request.poster_id,
              reel_id: request.reel_id,
              scene_id: request.scene_id,
              platform: request.platform || roleConfig.platform,
              prompt,
              prompt_variant: variant,
              output_path: outputPath,
              format: "png",
              width: roleConfig.width,
              height: roleConfig.height,
              aspect_ratio: roleConfig.aspectRatio,
              attempt_count: attemptIndex + 1,
              status: "generated",
              normalized: normalization.normalized,
              normalization_error: normalization.normalization_error
            };
          } catch (error) {
            lastError = error;
          }
        }

        const imageError = new AgentError(
          `visual-generator failed to render ${displayName}${lastError?.message ? `: ${lastError.message}` : "."}`,
          {
            agent: AGENT_NAME,
            brand,
            originalError: lastError
          }
        );

        logger.error(AGENT_NAME, brand, imageError);

        return createFailedAsset(request, outputPath, promptVariants, imageError);
      })
    );

    const feedAssets = renderedAssets.filter((asset) => asset.role === "feed_poster");
    const reelSceneAssets = renderedAssets.filter((asset) => asset.role === "reel_scene");

    logger.progress(AGENT_NAME, brand, "Visual generation complete.", 90);
    logger.complete(AGENT_NAME, brand);

    return {
      brand,
      brand_name: input.brief.brand_name,
      mode,
      assets: feedAssets,
      feed_posters: buildFeedPosterResults(input.feed_posters, feedAssets),
      hero_reel: buildHeroReelResult(input.hero_reel, reelSceneAssets),
      reel_scenes: reelSceneAssets
    };
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("visual-generator failed to prepare visual assets.", {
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
