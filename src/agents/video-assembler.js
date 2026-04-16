import path from "node:path";
import { execFileSync as runCommand } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";

import { ensureDir } from "../utils/file-helpers.js";
import { AgentError } from "../utils/errors.js";

const AGENT_NAME = "video-assembler";
const VALID_MODES = new Set(["professional", "war"]);
const TARGET_WIDTH = 1080;
const TARGET_HEIGHT = 1920;
const TARGET_ASPECT_RATIO = "9:16";
const TARGET_DURATION_SECONDS = 15;
const FPS = 30;
const FFMPEG_BINARY = process.env.FFMPEG_PATH || "ffmpeg";

function assertLogger(logger) {
  if (
    !logger ||
    typeof logger.progress !== "function" ||
    typeof logger.error !== "function" ||
    typeof logger.complete !== "function"
  ) {
    throw new AgentError("video-assembler requires a logger with progress, error, and complete methods.", {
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

function sanitizeForDrawtext(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/%/g, "\\%");
}

function getDrawtextFontPrefix() {
  const windowsBoldFont = "C:\\Windows\\Fonts\\arialbd.ttf";

  if (!existsSync(windowsBoldFont)) {
    return "";
  }

  return "fontfile=C\\\\:/Windows/Fonts/arialbd.ttf:";
}

function buildLegacyScenes(input) {
  const imagePaths = Array.isArray(input?.image_paths) ? input.image_paths.filter(Boolean) : [];
  const sceneDuration = imagePaths.length > 0 ? TARGET_DURATION_SECONDS / imagePaths.length : 0;

  return imagePaths.map((imagePath, index) => ({
    scene_id: `scene_${index + 1}`,
    image_path: imagePath,
    duration_seconds: sceneDuration,
    transition: index === 0 ? "fade" : "wipeleft",
    on_screen_text: index === 0 ? normalizeText(input?.brand_name) : ""
  }));
}

function buildHeroReelScenes(heroReel) {
  return Array.isArray(heroReel?.scenes)
    ? heroReel.scenes
        .map((scene, index) => ({
          scene_id: normalizeText(scene?.scene_id) || `scene_${index + 1}`,
          image_path: scene?.image?.output_path ?? scene?.output_path ?? scene?.image_path,
          duration_seconds:
            Number.isFinite(scene?.duration_seconds) && scene.duration_seconds > 0
              ? scene.duration_seconds
              : undefined,
          transition: normalizeText(scene?.transition),
          on_screen_text: normalizeText(scene?.on_screen_text)
        }))
        .filter((scene) => Boolean(scene.image_path))
    : [];
}

function resolveVideoRequest(input) {
  const heroReel = input?.hero_reel;

  if (heroReel) {
    return {
      kind: "hero_reel",
      reel_id: normalizeText(heroReel?.reel_id) || "hero_reel",
      concept_id: normalizeText(heroReel?.concept_id) || "hero_reel_concept",
      concept_name:
        normalizeText(heroReel?.concept_name) || normalizeText(input?.concept_name) || "Hero Reel",
      brand_name: normalizeText(input?.brand_name) || normalizeText(heroReel?.brand_name) || "Brand",
      voiceover_path: heroReel?.voiceover?.output_path ?? input?.voiceover_path,
      scenes: buildHeroReelScenes(heroReel)
    };
  }

  return {
    kind: "legacy_concept",
    concept_name: normalizeText(input?.concept_name) || "concept",
    brand_name: normalizeText(input?.brand_name) || "Brand",
    voiceover_path: input?.voiceover_path,
    scenes: buildLegacyScenes(input)
  };
}

function assertInput(input, mode) {
  if (!VALID_MODES.has(mode)) {
    throw new AgentError(`Unsupported mode "${mode}" for video assembly.`, {
      agent: AGENT_NAME,
      brand: input?.brand ?? "shared"
    });
  }

  const videoRequest = resolveVideoRequest(input);

  if (!videoRequest.voiceover_path || !Array.isArray(videoRequest.scenes) || videoRequest.scenes.length === 0) {
    throw new AgentError(
      "video-assembler requires a voiceover path and at least one rendered scene image.",
      {
        agent: AGENT_NAME,
        brand: input?.brand ?? "shared"
      }
    );
  }
}

function normalizeSceneDurations(scenes) {
  if (scenes.length === 1) {
    return scenes.map((scene) => ({
      ...scene,
      duration_seconds: TARGET_DURATION_SECONDS
    }));
  }

  const explicitTotal = scenes.reduce((sum, scene) => sum + (scene.duration_seconds ?? 0), 0);

  let baseDurations;

  if (explicitTotal > 0) {
    const scale = TARGET_DURATION_SECONDS / explicitTotal;
    baseDurations = scenes.map((scene) => {
      const rawDuration = scene.duration_seconds ?? explicitTotal / scenes.length;
      return rawDuration * scale;
    });
  } else {
    const perSceneDuration = TARGET_DURATION_SECONDS / scenes.length;
    baseDurations = scenes.map(() => perSceneDuration);
  }

  return scenes.map((scene, index) => ({
    ...scene,
    duration_seconds: Number(baseDurations[index].toFixed(2))
  }));
}

function buildSceneTimeline(scenes) {
  const normalizedScenes = normalizeSceneDurations(scenes);
  let elapsed = 0;

  return normalizedScenes.map((scene) => {
    const start_time = Number(elapsed.toFixed(2));
    const end_time = Number((start_time + scene.duration_seconds).toFixed(2));

    elapsed = end_time;

    return {
      ...scene,
      start_time,
      end_time
    };
  });
}

function buildInputArguments(scenes) {
  return scenes.flatMap((scene) => [
    "-loop",
    "1",
    "-framerate",
    String(FPS),
    "-t",
    scene.duration_seconds.toFixed(2),
    "-i",
    scene.image_path
  ]);
}

function buildSceneFilter(scene, index) {
  return (
    `[${index}:v]` +
    `scale=${TARGET_WIDTH}:${TARGET_HEIGHT}:force_original_aspect_ratio=increase,` +
    `crop=${TARGET_WIDTH}:${TARGET_HEIGHT},` +
    `setsar=1,` +
    `fps=${FPS},` +
    `format=yuv420p,` +
    `settb=AVTB,` +
    `trim=duration=${scene.duration_seconds.toFixed(2)},` +
    `setpts=PTS-STARTPTS[v${index}]`
  );
}

function buildTransitionFilters(scenes) {
  const lines = scenes.map((scene, index) => buildSceneFilter(scene, index));

  if (scenes.length === 1) {
    lines.push("[v0]format=yuv420p[base]");
    return {
      lines,
      outputLabel: "base"
    };
  }

  lines.push(`${scenes.map((_scene, index) => `[v${index}]`).join("")}concat=n=${scenes.length}:v=1:a=0[base]`);

  return {
    lines,
    outputLabel: "base"
  };
}

function buildOverlayDefinitions(scenes, brandName) {
  const overlays = [];

  if (brandName) {
    overlays.push({
      text: brandName,
      start: 0,
      end: Math.min(2.75, TARGET_DURATION_SECONDS),
      fontSize: 72,
      y: "h*0.08",
      boxColor: "black@0.3"
    });
  }

  for (const scene of scenes) {
    if (!scene.on_screen_text) {
      continue;
    }

    overlays.push({
      text: scene.on_screen_text,
      start: Math.max(scene.start_time + 0.15, 0),
      end: Math.max(Math.min(scene.end_time - 0.15, TARGET_DURATION_SECONDS), 0),
      fontSize: 52,
      y: "h*0.78",
      boxColor: "black@0.45"
    });
  }

  return overlays.filter((overlay) => overlay.end > overlay.start);
}

function buildOverlayChain(baseLabel, scenes, brandName, includeTextOverlay) {
  if (!includeTextOverlay) {
    return [`[${baseLabel}]format=yuv420p[v]`];
  }

  const overlays = buildOverlayDefinitions(scenes, brandName);

  if (overlays.length === 0) {
    return [`[${baseLabel}]format=yuv420p[v]`];
  }

  const lines = [];
  let currentLabel = baseLabel;
  const fontPrefix = getDrawtextFontPrefix();

  overlays.forEach((overlay, index) => {
    const nextLabel = index === overlays.length - 1 ? "v" : `txt${index}`;
    const drawtextOptions = [
      `${fontPrefix}text='${sanitizeForDrawtext(overlay.text)}'`,
      `fontsize=${overlay.fontSize}`,
      "fontcolor=white",
      "borderw=3",
      "bordercolor=black@0.5",
      "box=1",
      `boxcolor=${overlay.boxColor}`,
      "boxborderw=18",
      "x=(w-text_w)/2",
      `y=${overlay.y}`,
      `enable='between(t,${overlay.start.toFixed(2)},${overlay.end.toFixed(2)})'`
    ].join(":");

    lines.push(`[${currentLabel}]drawtext=${drawtextOptions}[${nextLabel}]`);
    currentLabel = nextLabel;
  });

  return lines;
}

function buildFilterComplex(scenes, brandName, includeTextOverlay) {
  const transitionChain = buildTransitionFilters(scenes);
  const overlayChain = buildOverlayChain(
    transitionChain.outputLabel,
    scenes,
    brandName,
    includeTextOverlay
  );

  return [...transitionChain.lines, ...overlayChain].join(";\n");
}

function buildCommandArguments({
  sceneInputArguments,
  voiceoverPath,
  outputPath,
  filterScriptPath,
  audioInputIndex
}) {
  return [
    "-y",
    ...sceneInputArguments,
    "-i",
    voiceoverPath,
    "-filter_complex_script",
    filterScriptPath,
    "-map",
    "[v]",
    "-map",
    `${audioInputIndex}:a`,
    "-t",
    TARGET_DURATION_SECONDS.toFixed(2),
    "-shortest",
    "-c:v",
    "libx264",
    "-r",
    String(FPS),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-movflags",
    "+faststart",
    outputPath
  ];
}

function extractChildProcessMessage(error) {
  const stderr = error?.stderr?.toString?.().trim();
  const stdout = error?.stdout?.toString?.().trim();
  const message = String(error?.message ?? "").trim();

  return stderr || stdout || message || "ffmpeg execution failed.";
}

async function writeTextFile(filePath, contents) {
  await writeFile(filePath, `${contents}\n`, "utf8");
}

function buildResultPayload(videoRequest, outputPath, status) {
  const payload = {
    brand_name: videoRequest.brand_name,
    concept_name: videoRequest.concept_name,
    output_path: outputPath,
    format: "mp4",
    width: TARGET_WIDTH,
    height: TARGET_HEIGHT,
    aspect_ratio: TARGET_ASPECT_RATIO,
    status
  };

  if (videoRequest.kind === "hero_reel") {
    payload.reel_id = videoRequest.reel_id;
    payload.concept_id = videoRequest.concept_id;
  }

  return payload;
}

/**
 * Assembles a 1080x1920 hero reel from multiple scene images and a narration track with ffmpeg fallback isolation.
 */
export async function run(input, mode, logger, dependencies = {}) {
  const brand = input?.brand ?? "shared";

  try {
    assertLogger(logger);
    assertInput(input, mode);

    const agentDependencies = {
      execSync: runCommand,
      ensureDir,
      ...dependencies
    };
    const videoRequest = resolveVideoRequest(input);
    const displayName = videoRequest.concept_name;
    const outputDir = path.resolve(process.cwd(), "outputs", brand, "reels");
    const fileSlug =
      videoRequest.kind === "hero_reel"
        ? slugify(videoRequest.reel_id || displayName || "hero_reel")
        : slugify(displayName || "concept");
    const outputPath = path.join(outputDir, `${fileSlug}.mp4`);
    const primaryFilterPath = path.join(outputDir, `${fileSlug}_filter.txt`);
    const fallbackFilterPath = path.join(outputDir, `${fileSlug}_filter_fallback.txt`);
    const normalizedScenes = buildSceneTimeline(videoRequest.scenes);
    const sceneInputArguments = buildInputArguments(normalizedScenes);
    const audioInputIndex = normalizedScenes.length;

    logger.progress(
      AGENT_NAME,
      brand,
      videoRequest.kind === "hero_reel"
        ? `Assembling hero reel for ${displayName}...`
        : `Assembling video for ${displayName}...`,
      20
    );

    await agentDependencies.ensureDir(outputDir);
    await writeTextFile(
      primaryFilterPath,
      buildFilterComplex(normalizedScenes, videoRequest.brand_name, true)
    );
    await writeTextFile(
      fallbackFilterPath,
      buildFilterComplex(normalizedScenes, videoRequest.brand_name, false)
    );

    const primaryCommand = buildCommandArguments({
      sceneInputArguments,
      voiceoverPath: videoRequest.voiceover_path,
      outputPath,
      filterScriptPath: primaryFilterPath,
      audioInputIndex
    });
    const fallbackCommand = buildCommandArguments({
      sceneInputArguments,
      voiceoverPath: videoRequest.voiceover_path,
      outputPath,
      filterScriptPath: fallbackFilterPath,
      audioInputIndex
    });

    try {
      agentDependencies.execSync(FFMPEG_BINARY, primaryCommand, { stdio: "pipe" });
    } catch (error) {
      logger.progress(
        AGENT_NAME,
        brand,
        `Primary render failed for ${displayName}; retrying without text overlay.`,
        45
      );

      try {
        agentDependencies.execSync(FFMPEG_BINARY, fallbackCommand, { stdio: "pipe" });
      } catch (fallbackError) {
        const videoError = new AgentError(
          `video-assembler failed to render ${displayName}: ${extractChildProcessMessage(fallbackError)}`,
          {
          agent: AGENT_NAME,
          brand,
          originalError: fallbackError
          }
        );

        logger.error(AGENT_NAME, brand, videoError);

        return buildResultPayload(videoRequest, outputPath, "skipped");
      }
    } finally {
      await rm(primaryFilterPath, { force: true }).catch(() => {});
      await rm(fallbackFilterPath, { force: true }).catch(() => {});
    }

    logger.progress(AGENT_NAME, brand, `Video assembled for ${displayName}.`, 90);
    logger.complete(AGENT_NAME, brand);

    return buildResultPayload(videoRequest, outputPath, "generated");
  } catch (error) {
    const agentError =
      error instanceof AgentError
        ? error
        : new AgentError("video-assembler failed to prepare video metadata.", {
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
