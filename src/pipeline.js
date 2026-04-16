import { randomUUID } from "node:crypto";

import { run as runBrandResearcher } from "./agents/brand-researcher.js";
import { run as runCompetitorFinder } from "./agents/competitor-finder.js";
import { run as runWarStrategist } from "./agents/war-strategist.js";
import { run as runCopywriter } from "./agents/copywriter.js";
import { run as runVisualGenerator } from "./agents/visual-generator.js";
import { run as runVoiceoverGenerator } from "./agents/voiceover-generator.js";
import { run as runVideoAssembler } from "./agents/video-assembler.js";
import { createResponse, editImage } from "./utils/openai-client.js";
import { PipelineError } from "./utils/errors.js";

const JOB_RESULTS = new Map();
const HERO_REEL_SECONDS = 15;
const FEED_FORMAT = "1080x1350";
const HERO_REEL_FORMAT = "1080x1920";
const OPTIONAL_AGENT_MODULES = {
  feedArtDirector: "./agents/feed-art-director.js",
  reelDirector: "./agents/reel-director.js",
  voiceScriptwriter: "./agents/voice-scriptwriter.js"
};

function nowMilliseconds() {
  return Date.now();
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringArray(value, fallback = []) {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeText(entry)).filter(Boolean);
  }

  const normalized = normalizeText(value);
  return normalized ? [normalized] : [...fallback];
}

function getValue(input, keys) {
  for (const key of keys) {
    if (input?.[key] !== undefined) {
      return input[key];
    }
  }

  return undefined;
}

function getMode(input) {
  const mode = input?.mode ?? "professional";

  if (mode !== "war" && mode !== "professional") {
    throw new PipelineError(`Unsupported pipeline mode "${mode}".`, {
      agent: "pipeline",
      brand: "shared"
    });
  }

  return mode;
}

function getShortBrandName(brief, fallback) {
  return normalizeText(brief?.brand_name) || fallback;
}

function buildConceptId(brand, index) {
  return `${brand}_concept_${index + 1}`;
}

function buildPosterId(brand, index) {
  return `${brand}_poster_${index + 1}`;
}

function buildReelId(brand) {
  return `${brand}_reel_1`;
}

function buildSceneId(brand, index) {
  return `${brand}_scene_${index + 1}`;
}

function buildDefaultDurations(count) {
  if (count <= 1) {
    return [HERO_REEL_SECONDS];
  }

  if (count === 2) {
    return [8, 7];
  }

  if (count === 3) {
    return [5, 5, 5];
  }

  return [4, 4, 4, 3];
}

function parseTimeRangeSeconds(range, fallback) {
  const match = normalizeText(range).match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*s?/i);

  if (!match) {
    return fallback;
  }

  const start = Number(match[1]);
  const end = Number(match[2]);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return fallback;
  }

  return Math.max(1, Math.round(end - start));
}

function extractLabeledLine(block, label) {
  const match = block.match(new RegExp(`${label}:\\s*(.+)`, "i"));
  return normalizeText(match?.[1]);
}

function parseVideoScriptScenes(videoScript) {
  const script = normalizeText(videoScript);

  if (!script) {
    return [];
  }

  const blocks = script
    .split(/(?=Scene\s+\d+)/i)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const defaultDurations = buildDefaultDurations(Math.min(Math.max(blocks.length, 3), 4));

  return blocks.slice(0, 4).map((block, index) => {
    const timeMatch = block.match(/Scene\s+\d+(?:\s*\(([^)]+)\))?/i);
    const fallbackDuration = defaultDurations[index] ?? 4;

    return {
      scene_id: `scene_${index + 1}`,
      duration_seconds: parseTimeRangeSeconds(timeMatch?.[1], fallbackDuration),
      visual: extractLabeledLine(block, "Visual"),
      voiceover: extractLabeledLine(block, "Voiceover")
    };
  });
}

function stripProductionMarkup(text) {
  const normalized = normalizeText(text);

  if (!normalized) {
    return "";
  }

  const voiceLines = parseVideoScriptScenes(normalized)
    .map((scene) => scene.voiceover)
    .filter(Boolean);

  if (voiceLines.length > 0) {
    return voiceLines.join(" ");
  }

  return normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Scene\s+\d+/i.test(line) && !/^Visual:/i.test(line))
    .map((line) => line.replace(/^Voiceover:\s*/i, "").trim())
    .filter(Boolean)
    .join(" ");
}

function createConceptMaps(concepts) {
  const byId = new Map();
  const byName = new Map();

  for (const concept of concepts ?? []) {
    if (concept?.concept_id) {
      byId.set(concept.concept_id, concept);
    }

    if (concept?.concept_name) {
      byName.set(concept.concept_name, concept);
    }
  }

  return {
    byId,
    byName
  };
}

function findConceptMatch(conceptMaps, item) {
  const conceptId = normalizeText(item?.concept_id);
  const conceptName = normalizeText(item?.concept_name);

  if (conceptId && conceptMaps.byId.has(conceptId)) {
    return conceptMaps.byId.get(conceptId);
  }

  if (conceptName && conceptMaps.byName.has(conceptName)) {
    return conceptMaps.byName.get(conceptName);
  }

  return null;
}

function normalizeConcept(concept, brand, index) {
  const conceptName = normalizeText(concept?.concept_name) || `Concept ${index + 1}`;

  return {
    ...concept,
    concept_id: normalizeText(concept?.concept_id) || buildConceptId(brand, index),
    concept_name: conceptName,
    hook: normalizeText(concept?.hook),
    attack_angle: normalizeText(concept?.attack_angle),
    roast_target: normalizeText(concept?.roast_target),
    cta: normalizeText(concept?.cta),
    visual_direction: normalizeText(concept?.visual_direction),
    video_script: normalizeText(concept?.video_script),
    why_it_works: normalizeText(concept?.why_it_works)
  };
}

function normalizeStrategyCampaign(campaign, brief, opponentBrief, brand, mode) {
  const concepts = Array.isArray(campaign?.concepts)
    ? campaign.concepts.map((concept, index) => normalizeConcept(concept, brand, index))
    : [];

  return {
    ...campaign,
    brand: normalizeText(campaign?.brand) || getShortBrandName(brief, brand),
    opponent: normalizeText(campaign?.opponent) || getShortBrandName(opponentBrief, "Opponent"),
    mode: normalizeText(campaign?.mode) || mode,
    concepts
  };
}

function normalizeStrategy(strategy, brandABrief, brandBBrief, mode) {
  const brandA = normalizeStrategyCampaign(
    strategy?.brandA ?? strategy?.brand_a,
    brandABrief,
    brandBBrief,
    "brand_a",
    mode
  );
  const brandB = normalizeStrategyCampaign(
    strategy?.brandB ?? strategy?.brand_b,
    brandBBrief,
    brandABrief,
    "brand_b",
    mode
  );

  return {
    brandA,
    brandB,
    brand_a: brandA,
    brand_b: brandB
  };
}

function hasRefactorReadyConcept(concept) {
  return Boolean(
    normalizeText(concept?.concept_id) &&
      normalizeText(concept?.concept_name) &&
      normalizeText(concept?.hook) &&
      normalizeText(concept?.attack_angle) &&
      normalizeText(concept?.why_it_works)
  );
}

function canUseRefactoredCreativeFlow(strategyA, strategyB) {
  return (
    Array.isArray(strategyA?.concepts) &&
    strategyA.concepts.length > 0 &&
    strategyA.concepts.every(hasRefactorReadyConcept) &&
    Array.isArray(strategyB?.concepts) &&
    strategyB.concepts.length > 0 &&
    strategyB.concepts.every(hasRefactorReadyConcept)
  );
}

function buildPosterPrompt(brief, concept, fallback) {
  const colors = normalizeStringArray(brief?.visual_identity?.primary_colors, ["brand colors"]).join(", ");
  const mood = normalizeText(brief?.visual_identity?.mood) || "bold and social-first";
  const sections = [
    `Instagram feed poster for ${brief?.brand_name ?? "the brand"}.`,
    `Format ${FEED_FORMAT}.`,
    fallback.layout_direction,
    fallback.headline ? `Headline: ${fallback.headline}.` : "",
    fallback.subhead ? `Subhead: ${fallback.subhead}.` : "",
    `Use brand colors ${colors} with a ${mood} mood.`,
    concept.visual_direction ? `Strategic direction: ${concept.visual_direction}.` : "",
    concept.attack_angle ? `Competitive angle: ${concept.attack_angle}.` : ""
  ];

  return sections.filter(Boolean).join(" ");
}

function buildFallbackFeedDirection({ brand, brief, strategy }) {
  const posters = strategy.concepts.map((concept, index) => {
    const fallback = {
      poster_id: buildPosterId(brand, index),
      concept_id: concept.concept_id,
      concept_name: concept.concept_name,
      format: FEED_FORMAT,
      platform: "instagram_feed",
      headline: concept.hook || concept.concept_name,
      subhead: concept.attack_angle || concept.why_it_works || concept.cta || "",
      layout_direction: concept.visual_direction || "Bold mobile-first composition with clear text hierarchy.",
      text_safe_zones: ["top 15% clear", "bottom 20% clear"],
      mocking_angle: concept.attack_angle || concept.roast_target || "",
      visual_prompt: ""
    };

    return {
      ...fallback,
      visual_prompt: buildPosterPrompt(brief, concept, fallback)
    };
  });

  return {
    brand,
    posters,
    feed_posters: posters
  };
}

function normalizeFeedDirection(rawFeedDirection, context) {
  const fallback = buildFallbackFeedDirection(context);
  const rawPosters = Array.isArray(rawFeedDirection?.feed_posters)
    ? rawFeedDirection.feed_posters
    : Array.isArray(rawFeedDirection?.posters)
      ? rawFeedDirection.posters
      : Array.isArray(rawFeedDirection)
        ? rawFeedDirection
        : [];
  const conceptMaps = createConceptMaps(context.strategy.concepts);
  const normalized = context.strategy.concepts.map((concept, index) => {
    const matchedPoster =
      rawPosters.find((poster) => {
        const posterConcept = findConceptMatch(conceptMaps, poster);
        return posterConcept?.concept_id === concept.concept_id;
      }) ?? {};
    const fallbackPoster = fallback.posters[index];

    return {
      poster_id: normalizeText(matchedPoster.poster_id) || fallbackPoster.poster_id,
      concept_id: concept.concept_id,
      concept_name: concept.concept_name,
      format: normalizeText(matchedPoster.format) || FEED_FORMAT,
      platform: normalizeText(matchedPoster.platform) || "instagram_feed",
      headline: normalizeText(matchedPoster.headline) || fallbackPoster.headline,
      subhead: normalizeText(matchedPoster.subhead) || fallbackPoster.subhead,
      layout_direction: normalizeText(matchedPoster.layout_direction) || fallbackPoster.layout_direction,
      text_safe_zones: normalizeStringArray(matchedPoster.text_safe_zones, fallbackPoster.text_safe_zones),
      visual_prompt: normalizeText(matchedPoster.visual_prompt) || fallbackPoster.visual_prompt,
      mocking_angle: normalizeText(matchedPoster.mocking_angle) || fallbackPoster.mocking_angle
    };
  });

  return {
    brand: context.brand,
    posters: normalized,
    feed_posters: normalized
  };
}

function buildFallbackScene(concept, brief, brand, index, total, parsedScene = {}) {
  const scenePurposes = ["set-up the problem", "escalate the comparison", "land the punchline", "close with the switch"];
  const cameraFramings = ["wide establishing shot", "tight product close-up", "reaction close-up", "hero product end frame"];
  const defaultDurations = buildDefaultDurations(total);
  const onScreenText =
    parsedScene.voiceover ||
    (index === total - 1 ? concept.cta || concept.concept_name : concept.hook || concept.concept_name);
  const visualPrompt = [
    `Vertical reel scene for ${brief?.brand_name ?? brand}.`,
    `Format ${HERO_REEL_FORMAT}.`,
    normalizeText(parsedScene.visual) || concept.visual_direction || "High-energy competitive advertising shot.",
    concept.attack_angle ? `Competitive angle: ${concept.attack_angle}.` : "",
    concept.roast_target ? `Reference the rival: ${concept.roast_target}.` : ""
  ]
    .filter(Boolean)
    .join(" ");

  return {
    scene_id: buildSceneId(brand, index),
    duration_seconds: Number(parsedScene.duration_seconds) || defaultDurations[index] || 4,
    shot_purpose: scenePurposes[index] ?? scenePurposes[scenePurposes.length - 1],
    camera_framing: cameraFramings[index] ?? cameraFramings[cameraFramings.length - 1],
    visual_prompt: visualPrompt,
    on_screen_text: normalizeText(onScreenText) || concept.concept_name,
    transition: index === total - 1 ? "hard cut to logo end card" : "smash cut"
  };
}

function buildFallbackReelDirection({ brand, brief, strategy }) {
  const heroConcept = strategy.concepts[0] ?? normalizeConcept({}, brand, 0);
  const parsedScenes = parseVideoScriptScenes(heroConcept.video_script);
  const sceneCount = parsedScenes.length >= 3 ? Math.min(parsedScenes.length, 4) : 4;
  const scenes = Array.from({ length: sceneCount }, (_value, index) =>
    buildFallbackScene(heroConcept, brief, brand, index, sceneCount, parsedScenes[index])
  );

  return {
    reel_id: buildReelId(brand),
    concept_id: heroConcept.concept_id,
    concept_name: heroConcept.concept_name,
    format: HERO_REEL_FORMAT,
    scenes
  };
}

function normalizeReelDirection(rawReelDirection, context) {
  const fallback = buildFallbackReelDirection(context);
  const rawReel =
    rawReelDirection?.hero_reel ??
    rawReelDirection?.reel ??
    rawReelDirection ??
    {};
  const conceptMaps = createConceptMaps(context.strategy.concepts);
  const matchedConcept =
    findConceptMatch(conceptMaps, rawReel) ??
    context.strategy.concepts.find((concept) => concept.concept_id === fallback.concept_id) ??
    context.strategy.concepts[0] ??
    normalizeConcept({}, context.brand, 0);
  const rawScenes = Array.isArray(rawReel.scenes) ? rawReel.scenes : fallback.scenes;
  const sceneCount = Math.min(Math.max(rawScenes.length, 3), 4);
  const normalizedScenes = Array.from({ length: sceneCount }, (_value, index) => {
    const rawScene = rawScenes[index] ?? fallback.scenes[index] ?? {};
    const fallbackScene = fallback.scenes[index] ?? buildFallbackScene(matchedConcept, context.brief, context.brand, index, sceneCount);

    return {
      scene_id: normalizeText(rawScene.scene_id) || fallbackScene.scene_id,
      duration_seconds:
        Number(rawScene.duration_seconds) > 0 ? Number(rawScene.duration_seconds) : fallbackScene.duration_seconds,
      shot_purpose: normalizeText(rawScene.shot_purpose) || fallbackScene.shot_purpose,
      camera_framing: normalizeText(rawScene.camera_framing) || fallbackScene.camera_framing,
      visual_prompt: normalizeText(rawScene.visual_prompt) || fallbackScene.visual_prompt,
      on_screen_text: normalizeText(rawScene.on_screen_text) || fallbackScene.on_screen_text,
      transition: normalizeText(rawScene.transition) || fallbackScene.transition
    };
  });

  return {
    reel_id: normalizeText(rawReel.reel_id) || fallback.reel_id,
    concept_id: matchedConcept.concept_id,
    concept_name: matchedConcept.concept_name,
    format: normalizeText(rawReel.format) || HERO_REEL_FORMAT,
    scenes: normalizedScenes
  };
}

function buildFallbackVoiceScript({ strategy, reelDirection, mode }) {
  const concept =
    strategy.concepts.find((entry) => entry.concept_id === reelDirection.concept_id) ??
    strategy.concepts[0] ??
    normalizeConcept({}, "shared", 0);
  const narrationScript =
    stripProductionMarkup(concept.video_script) ||
    reelDirection.scenes.map((scene) => scene.on_screen_text).filter(Boolean).join(" ");
  const performanceInstructions =
    mode === "war"
      ? "Deliver the narration like a sharp comedian roasting a rival brand, with crisp punchlines and deliberate pauses."
      : "Deliver the narration with polished confidence, authority, and premium-brand restraint.";

  return {
    reel_id: reelDirection.reel_id,
    concept_id: reelDirection.concept_id,
    concept_name: reelDirection.concept_name,
    narration_script: narrationScript,
    performance_instructions: performanceInstructions
  };
}

function normalizeVoiceScript(rawVoiceScript, context) {
  const fallback = buildFallbackVoiceScript(context);
  const candidate =
    rawVoiceScript?.voice_script ??
    rawVoiceScript?.script ??
    rawVoiceScript ??
    {};

  return {
    reel_id: normalizeText(candidate.reel_id) || fallback.reel_id,
    concept_id: normalizeText(candidate.concept_id) || fallback.concept_id,
    concept_name: normalizeText(candidate.concept_name) || fallback.concept_name,
    narration_script:
      normalizeText(candidate.narration_script) ||
      normalizeText(candidate.script) ||
      fallback.narration_script,
    performance_instructions:
      normalizeText(candidate.performance_instructions) || fallback.performance_instructions
  };
}

function toPipelineError(error, label, brand) {
  if (error instanceof PipelineError) {
    return error;
  }

  if (error instanceof Error) {
    return new PipelineError(error.message || `${label} failed.`, {
      agent: "pipeline",
      brand,
      originalError: error
    });
  }

  return new PipelineError(`${label} failed.`, {
    agent: "pipeline",
    brand,
    originalError: error
  });
}

async function resolveCompetitorSelection(input, brief, shortlist, dependencies) {
  const explicitUrl = getValue(input, ["brandBUrl", "brand_b_url", "selectedCompetitorUrl"]);

  if (explicitUrl) {
    const matchedCompetitor = shortlist.competitors.find((competitor) => competitor.url === explicitUrl);

    return matchedCompetitor ?? { name: new URL(explicitUrl).hostname, url: explicitUrl, why: "Provided directly." };
  }

  const explicitCompetitor = input?.selectedCompetitor;

  if (explicitCompetitor) {
    return explicitCompetitor;
  }

  if (typeof dependencies.waitForCompetitorSelection === "function") {
    return dependencies.waitForCompetitorSelection({
      brief,
      competitors: shortlist.competitors
    });
  }

  throw new PipelineError("No competitor selection was provided for phase 1.", {
    agent: "pipeline",
    brand: "shared"
  });
}

async function safeRun(task, label, logger, brand = "shared") {
  try {
    return await task();
  } catch (error) {
    const pipelineError = toPipelineError(error, label, brand);

    logger.error("pipeline", brand, pipelineError);

    return { error: pipelineError };
  }
}

function getSuccessfulAssets(assets) {
  return Array.isArray(assets) ? assets.filter((asset) => asset?.status === "generated") : [];
}

function getSuccessfulVoiceovers(voiceovers) {
  return Array.isArray(voiceovers) ? voiceovers.filter((voiceover) => voiceover?.status === "generated") : [];
}

function getVoiceoverEntries(result) {
  if (Array.isArray(result?.voiceovers)) {
    return result.voiceovers;
  }

  if (result?.voiceover) {
    return [result.voiceover];
  }

  return [];
}

function getVisualAssetEntries(result) {
  if (Array.isArray(result?.assets) && result.assets.length > 0) {
    return result.assets;
  }

  if (Array.isArray(result?.reel_scenes)) {
    return result.reel_scenes;
  }

  if (Array.isArray(result?.hero_reel?.scenes)) {
    return result.hero_reel.scenes
      .map((scene) => ({
        ...(scene?.image ?? {}),
        scene_id: scene?.scene_id
      }))
      .filter((scene) => Boolean(scene?.output_path || scene?.status || scene?.scene_id));
  }

  if (Array.isArray(result?.images)) {
    return result.images;
  }

  return [];
}

function findByConcept(entries, concept) {
  return (
    entries.find((entry) => normalizeText(entry?.concept_id) === concept.concept_id) ??
    entries.find((entry) => normalizeText(entry?.concept_name) === concept.concept_name) ??
    null
  );
}

function buildPosterGeneratorConcepts(feedPosters, strategy) {
  const conceptMaps = createConceptMaps(strategy.concepts);

  return feedPosters.map((poster) => {
    const concept =
      findConceptMatch(conceptMaps, poster) ??
      strategy.concepts.find((entry) => entry.concept_id === poster.concept_id) ??
      normalizeConcept({}, "shared", 0);

    return {
      concept_id: concept.concept_id,
      concept_name: concept.concept_name,
      hook: poster.headline || concept.hook,
      attack_angle: poster.mocking_angle || concept.attack_angle,
      roast_target: concept.roast_target,
      cta: concept.cta || poster.subhead,
      visual_direction: `${poster.layout_direction} ${poster.visual_prompt}`.trim()
    };
  });
}

function buildCopywriterConcepts(feedPosters, strategy) {
  const conceptMaps = createConceptMaps(strategy.concepts);

  return feedPosters.map((poster) => {
    const concept =
      findConceptMatch(conceptMaps, poster) ??
      strategy.concepts.find((entry) => entry.concept_id === poster.concept_id) ??
      normalizeConcept({}, "shared", 0);

    return {
      ...concept,
      concept_id: concept.concept_id,
      concept_name: concept.concept_name,
      hook: poster.headline || concept.hook,
      attack_angle: poster.mocking_angle || concept.attack_angle,
      visual_direction: `${poster.layout_direction} ${poster.visual_prompt}`.trim()
    };
  });
}

function buildReelSceneGeneratorConcepts(reelDirection, strategy) {
  const concept =
    strategy.concepts.find((entry) => entry.concept_id === reelDirection.concept_id) ??
    strategy.concepts[0] ??
    normalizeConcept({}, "shared", 0);

  return reelDirection.scenes.map((scene) => ({
    concept_id: reelDirection.concept_id,
    concept_name: `${reelDirection.concept_name} ${scene.scene_id}`,
    hook: scene.on_screen_text || reelDirection.concept_name,
    attack_angle: concept.attack_angle,
    roast_target: concept.roast_target,
    cta: concept.cta,
    visual_direction: [
      `Vertical reel shot for ${reelDirection.concept_name}.`,
      `Format ${HERO_REEL_FORMAT}.`,
      scene.shot_purpose,
      scene.camera_framing,
      scene.visual_prompt,
      `Transition: ${scene.transition}.`
    ]
      .filter(Boolean)
      .join(" ")
  }));
}

function findSceneAsset(entries, reelDirection, scene) {
  const sceneLabel = `${reelDirection.concept_name} ${scene.scene_id}`;

  return (
    entries.find((entry) => normalizeText(entry?.scene_id) === scene.scene_id) ??
    entries.find((entry) => normalizeText(entry?.concept_name) === sceneLabel) ??
    null
  );
}

function buildFailedAsset(error, format) {
  return {
    status: "failed",
    format,
    error: normalizeText(error?.message) || "Generation failed."
  };
}

function buildSkippedAsset(format, message) {
  return {
    status: "skipped",
    format,
    error: message
  };
}

function buildFeedPosters({ feedDirection, copyResult, posterVisualResult }) {
  const copyEntries = Array.isArray(copyResult?.copy) ? copyResult.copy : [];
  const imageEntries = getVisualAssetEntries(posterVisualResult);

  return feedDirection.feed_posters.map((poster) => {
    const concept = {
      concept_id: poster.concept_id,
      concept_name: poster.concept_name
    };
    const copy = findByConcept(copyEntries, concept);
    const image = findByConcept(imageEntries, concept);

    return {
      ...poster,
      copy: copy ?? null,
      image:
        image ??
        (posterVisualResult?.error
          ? buildFailedAsset(posterVisualResult.error, "png")
          : buildSkippedAsset("png", "Poster image not generated."))
    };
  });
}

function buildHeroReel({ reelDirection, voiceScript, sceneVisualResult, voiceoverResult, videoResult }) {
  const sceneAssets = getVisualAssetEntries(sceneVisualResult);
  const successfulVoiceover = getSuccessfulVoiceovers(getVoiceoverEntries(voiceoverResult))[0] ?? null;
  const normalizedVideo =
    videoResult?.status || videoResult?.output_path
      ? videoResult
      : videoResult?.error
        ? buildFailedAsset(videoResult.error, "mp4")
        : buildSkippedAsset("mp4", "Hero reel not assembled.");

  return {
    reel_id: reelDirection.reel_id,
    concept_id: reelDirection.concept_id,
    concept_name: reelDirection.concept_name,
    format: reelDirection.format,
    scenes: reelDirection.scenes.map((scene) => ({
      ...scene,
      image:
        findSceneAsset(sceneAssets, reelDirection, scene) ??
        (sceneVisualResult?.error
          ? buildFailedAsset(sceneVisualResult.error, "png")
          : buildSkippedAsset("png", "Scene image not generated."))
    })),
    narration_script: voiceScript.narration_script,
    performance_instructions: voiceScript.performance_instructions,
    voiceover:
      successfulVoiceover ??
      (voiceoverResult?.error
        ? buildFailedAsset(voiceoverResult.error, "mp3")
        : buildSkippedAsset("mp3", "Voiceover not generated.")),
    video: normalizedVideo
  };
}

function buildCompatibilityCopy(feedPosters) {
  return feedPosters
    .filter((poster) => poster.copy)
    .map((poster) => ({
      ...poster.copy,
      concept_id: poster.concept_id,
      concept_name: poster.concept_name
    }));
}

function buildCompatibilityVisuals(feedPosters) {
  return feedPosters
    .map((poster) => {
      if (!poster.image) {
        return null;
      }

      return {
        ...poster.image,
        concept_id: poster.concept_id,
        concept_name: poster.concept_name
      };
    })
    .filter(Boolean);
}

function buildCompatibilityVoiceovers(heroReel) {
  if (!heroReel?.voiceover) {
    return [];
  }

  return [
    {
      ...heroReel.voiceover,
      concept_id: heroReel.concept_id,
      concept_name: heroReel.concept_name
    }
  ];
}

function buildCompatibilityVideos(heroReel) {
  if (!heroReel?.video) {
    return [];
  }

  return [
    {
      ...heroReel.video,
      concept_id: heroReel.concept_id,
      concept_name: heroReel.concept_name
    }
  ];
}

function buildBrandResult({
  brief,
  strategy,
  feedDirection,
  copyResult,
  posterVisualResult,
  reelDirection,
  voiceScript,
  sceneVisualResult,
  voiceoverResult,
  videoResult
}) {
  const feedPosters = buildFeedPosters({
    feedDirection,
    copyResult,
    posterVisualResult
  });
  const heroReel = buildHeroReel({
    reelDirection,
    voiceScript,
    sceneVisualResult,
    voiceoverResult,
    videoResult
  });
  const copy = buildCompatibilityCopy(feedPosters);
  const visuals = buildCompatibilityVisuals(feedPosters);
  const voiceovers = buildCompatibilityVoiceovers(heroReel);
  const videos = buildCompatibilityVideos(heroReel);

  return {
    brief,
    strategy,
    copy,
    feed_posters: feedPosters,
    hero_reel: heroReel,
    visuals,
    voiceovers,
    videos
  };
}

function isMissingOptionalModule(error, specifier) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") {
    return false;
  }

  const fileName = specifier.split("/").pop();
  return normalizeText(error?.message).includes(fileName);
}

async function loadOptionalAgent(dependencies, key) {
  if (typeof dependencies?.[key] === "function") {
    return dependencies[key];
  }

  const specifier = OPTIONAL_AGENT_MODULES[key];

  if (!specifier) {
    return null;
  }

  try {
    const module = await import(specifier);
    return typeof module?.run === "function" ? module.run : null;
  } catch (error) {
    if (isMissingOptionalModule(error, specifier)) {
      return null;
    }

    throw error;
  }
}

async function runCreativeAgent(agentName, runner, input, mode, logger, brand, fallbackFactory) {
  if (typeof runner !== "function") {
    return fallbackFactory();
  }

  try {
    return await runner(input, mode, logger);
  } catch (error) {
    logger.error(agentName, brand, toPipelineError(error, agentName, brand));
    return fallbackFactory(error);
  }
}

async function runCreativeDirectionLane({
  brand,
  brief,
  opponentBrief,
  strategy,
  mode,
  logger,
  feedArtDirector,
  reelDirector,
  voiceScriptwriter
}) {
  const context = {
    brand,
    brief,
    opponentBrief,
    strategy,
    mode
  };
  const commonInput = {
    brand,
    brief,
    opponent: opponentBrief,
    opponent_brief: opponentBrief,
    strategy,
    concepts: strategy.concepts,
    mode
  };
  const [rawFeedDirection, rawReelDirection] = await Promise.all([
    runCreativeAgent(
      "feed-art-director",
      feedArtDirector,
      commonInput,
      mode,
      logger,
      brand,
      () => buildFallbackFeedDirection(context)
    ),
    runCreativeAgent(
      "reel-director",
      reelDirector,
      commonInput,
      mode,
      logger,
      brand,
      () => buildFallbackReelDirection(context)
    )
  ]);
  const feedDirection = normalizeFeedDirection(rawFeedDirection, context);
  const reelDirection = normalizeReelDirection(rawReelDirection, context);
  const rawVoiceScript = await runCreativeAgent(
    "voice-scriptwriter",
    voiceScriptwriter,
    {
      ...commonInput,
      reel: reelDirection,
      hero_reel: reelDirection
    },
    mode,
    logger,
    brand,
    () =>
      buildFallbackVoiceScript({
        strategy,
        reelDirection,
        mode
      })
  );
  const voiceScript = normalizeVoiceScript(rawVoiceScript, {
    strategy,
    reelDirection,
    mode
  });

  return {
    feedDirection,
    reelDirection,
    voiceScript
  };
}

async function runBrandAssetLane({
  brand,
  brief,
  strategy,
  creativeDirection,
  mode,
  logger,
  copywriter,
  visualGenerator,
  voiceoverGenerator,
  videoAssembler,
  voice,
  includeVoiceover = true
}) {
  const sharedTasks = [
    runBrandCopyLane({
      brand,
      brief,
      strategy,
      creativeDirection,
      mode,
      logger,
      copywriter
    }),
    runBrandPosterVisualLane({
      brand,
      brief,
      strategy,
      creativeDirection,
      mode,
      logger,
      visualGenerator
    }),
    runBrandSceneVisualLane({
      brand,
      brief,
      strategy,
      creativeDirection,
      mode,
      logger,
      visualGenerator
    })
  ];
  const voiceoverTask = includeVoiceover
    ? runVoiceoverLane({
        brand,
        brief,
        creativeDirection,
        mode,
        logger,
        voiceoverGenerator,
        voice
      })
    : Promise.resolve(null);
  const [copyResult, posterVisualResult, sceneVisualResult, voiceoverResult] = await Promise.all([
    ...sharedTasks,
    voiceoverTask
  ]);

  return {
    copyResult,
    posterVisualResult,
    sceneVisualResult,
    voiceoverResult
  };
}

async function runBrandCopyLane({
  brand,
  brief,
  creativeDirection,
  mode,
  logger,
  copywriter
}) {
  return safeRun(
    () =>
      copywriter(
        {
          brand,
          brief,
          feed_posters: creativeDirection.feedDirection.feed_posters
        },
        mode,
        logger
      ),
    `${brand}_copywriter`,
    logger,
    brand
  );
}

async function runBrandPosterVisualLane({
  brand,
  brief,
  creativeDirection,
  mode,
  logger,
  visualGenerator
}) {
  return safeRun(
    () =>
      visualGenerator(
        {
          brand,
          brief,
          feed_posters: creativeDirection.feedDirection.feed_posters
        },
        mode,
        logger
      ),
    `${brand}_feed_visuals`,
    logger,
    brand
  );
}

async function runBrandSceneVisualLane({
  brand,
  brief,
  strategy,
  creativeDirection,
  mode,
  logger,
  visualGenerator
}) {
  const concept =
    strategy.concepts.find((entry) => entry.concept_id === creativeDirection.reelDirection.concept_id) ??
    strategy.concepts[0] ??
    normalizeConcept({}, brand, 0);
  const heroReel = {
    ...creativeDirection.reelDirection,
    roast_target: concept.roast_target,
    scenes: creativeDirection.reelDirection.scenes.map((scene) => ({
      ...scene,
      roast_target: concept.roast_target
    }))
  };

  return safeRun(
    () =>
      visualGenerator(
        {
          brand,
          brief,
          hero_reel: heroReel
        },
        mode,
        logger
      ),
    `${brand}_reel_scene_visuals`,
    logger,
    brand
  );
}

async function runVoiceoverLane({
  brand,
  brief,
  creativeDirection,
  mode,
  logger,
  voiceoverGenerator,
  voice
}) {
  const heroReel = {
    ...creativeDirection.reelDirection,
    narration_script: creativeDirection.voiceScript.narration_script,
    performance_instructions: creativeDirection.voiceScript.performance_instructions
  };

  return safeRun(
    () =>
      voiceoverGenerator(
        {
          brand,
          brand_name: brief.brand_name,
          voice,
          hero_reel: heroReel
        },
        mode,
        logger
      ),
    `${brand}_voiceover`,
    logger,
    brand
  );
}

async function runHeroReelAssembly({
  brand,
  brief,
  creativeDirection,
  sceneVisualResult,
  voiceoverResult,
  videoAssembler,
  mode,
  logger
}) {
  const sceneAssets = getSuccessfulAssets(getVisualAssetEntries(sceneVisualResult));
  const successfulVoiceover = getSuccessfulVoiceovers(getVoiceoverEntries(voiceoverResult))[0];

  if (!successfulVoiceover?.output_path) {
    return buildSkippedAsset("mp4", "Hero reel skipped because the voiceover was unavailable.");
  }

  if (sceneAssets.length === 0) {
    return buildSkippedAsset("mp4", "Hero reel skipped because no scene images were generated.");
  }

  const heroReel = {
    ...creativeDirection.reelDirection,
    brand_name: brief.brand_name,
    voiceover: successfulVoiceover,
    scenes: creativeDirection.reelDirection.scenes.map((scene) => ({
      ...scene,
      image:
        findSceneAsset(sceneAssets, creativeDirection.reelDirection, scene) ??
        buildSkippedAsset("png", "Scene image not generated.")
    }))
  };

  const assembledVideo = await safeRun(
    () =>
      videoAssembler(
        {
          brand,
          brand_name: brief.brand_name,
          hero_reel: heroReel
        },
        mode,
        logger
      ),
    `${brand}_hero_reel`,
    logger,
    brand
  );

  if (assembledVideo?.error) {
    return buildFailedAsset(assembledVideo.error, "mp4");
  }

  return assembledVideo;
}

async function defaultJudge({ mode, brandA, brandB }) {
  const response = await createResponse(
    {
      model: "gpt-5.4",
      input: [
        {
          role: "developer",
          content:
            "You are an expert creative judge. Compare two competing ad campaigns and choose a winner with concise reasoning."
        },
        {
          role: "user",
          content: `Mode: ${mode}\nBrand A:\n${JSON.stringify(brandA, null, 2)}\n\nBrand B:\n${JSON.stringify(brandB, null, 2)}`
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "battle_verdict",
          strict: true,
          description: "Winner and concise reasoning for the ad battle.",
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["winner", "reasoning"],
            properties: {
              winner: { type: "string" },
              reasoning: { type: "string" }
            }
          }
        }
      }
    },
    {
      agent: "judge",
      brand: "shared"
    }
  );

  return JSON.parse(response.output_text);
}

/**
 * Runs the full battle pipeline with sequential research/strategy phases and parallel creation phases.
 */
export async function runBattlePipeline(input, logger, dependencies = {}) {
  const pipelineLogger = logger;

  if (!pipelineLogger || typeof pipelineLogger.progress !== "function") {
    throw new PipelineError("runBattlePipeline requires a logger instance.", {
      agent: "pipeline",
      brand: "shared"
    });
  }

  const mode = getMode(input);
  const startTime = (dependencies.now ?? nowMilliseconds)();
  const jobId = (dependencies.createJobId ?? randomUUID)();
  const brandResearcher = dependencies.brandResearcher ?? runBrandResearcher;
  const competitorFinder = dependencies.competitorFinder ?? runCompetitorFinder;
  const warStrategist = dependencies.warStrategist ?? runWarStrategist;
  const copywriter = dependencies.copywriter ?? runCopywriter;
  const visualGenerator = dependencies.visualGenerator ?? runVisualGenerator;
  const voiceoverGenerator = dependencies.voiceoverGenerator ?? runVoiceoverGenerator;
  const videoAssembler = dependencies.videoAssembler ?? runVideoAssembler;
  const judge = dependencies.judge ?? defaultJudge;

  const brandAUrl = getValue(input, ["brandAUrl", "brand_a_url", "url"]);

  if (!brandAUrl) {
    throw new PipelineError("runBattlePipeline requires a brandAUrl.", {
      agent: "pipeline",
      brand: "shared"
    });
  }

  pipelineLogger.progress("pipeline", "shared", "Phase 1: researching brand A.", 5);
  const brandABrief = await brandResearcher({ url: brandAUrl, brand: "brand_a" }, mode, pipelineLogger);
  const competitorShortlist = await competitorFinder(
    { brand: "brand_a", brief: brandABrief },
    mode,
    pipelineLogger
  );
  const selectedCompetitor = await resolveCompetitorSelection(
    input,
    brandABrief,
    competitorShortlist,
    dependencies
  );
  const brandBUrl = selectedCompetitor.url ?? selectedCompetitor;

  pipelineLogger.progress("pipeline", "shared", "Phase 1: researching brand B.", 15);
  const brandBBrief = await brandResearcher({ url: brandBUrl, brand: "brand_b" }, mode, pipelineLogger);

  pipelineLogger.progress("pipeline", "shared", "Phase 2: generating strategy.", 25);
  const rawStrategy = await warStrategist(
    { brandA: brandABrief, brandB: brandBBrief },
    mode,
    pipelineLogger
  );
  const strategy = normalizeStrategy(rawStrategy, brandABrief, brandBBrief, mode);
  const strategyA = strategy.brandA;
  const strategyB = strategy.brandB;
  const useRefactoredCreativeFlow = canUseRefactoredCreativeFlow(strategyA, strategyB);
  const [feedArtDirector, reelDirector, voiceScriptwriter] = useRefactoredCreativeFlow
    ? await Promise.all([
        loadOptionalAgent(dependencies, "feedArtDirector"),
        loadOptionalAgent(dependencies, "reelDirector"),
        loadOptionalAgent(dependencies, "voiceScriptwriter")
      ])
    : [null, null, null];

  pipelineLogger.progress("pipeline", "shared", "Phase 3: running creative direction lanes.", 35);
  const [creativeDirectionA, creativeDirectionB] = await Promise.all([
    runCreativeDirectionLane({
      brand: "brand_a",
      brief: brandABrief,
      opponentBrief: brandBBrief,
      strategy: strategyA,
      mode,
      logger: pipelineLogger,
      feedArtDirector,
      reelDirector,
      voiceScriptwriter
    }),
    runCreativeDirectionLane({
      brand: "brand_b",
      brief: brandBBrief,
      opponentBrief: brandABrief,
      strategy: strategyB,
      mode,
      logger: pipelineLogger,
      feedArtDirector,
      reelDirector,
      voiceScriptwriter
    })
  ]);

  const [baseAssetsA, baseAssetsB] = await (async () => {
    if (useRefactoredCreativeFlow) {
      pipelineLogger.progress("pipeline", "shared", "Phase 4: generating copy, posters, reel scenes, and voiceover.", 55);

      return Promise.all([
        runBrandAssetLane({
          brand: "brand_a",
          brief: brandABrief,
          strategy: strategyA,
          creativeDirection: creativeDirectionA,
          mode,
          logger: pipelineLogger,
          copywriter,
          visualGenerator,
          voiceoverGenerator,
          videoAssembler,
          voice: "coral",
          includeVoiceover: true
        }),
        runBrandAssetLane({
          brand: "brand_b",
          brief: brandBBrief,
          strategy: strategyB,
          creativeDirection: creativeDirectionB,
          mode,
          logger: pipelineLogger,
          copywriter,
          visualGenerator,
          voiceoverGenerator,
          videoAssembler,
          voice: "ash",
          includeVoiceover: true
        })
      ]);
    }

    pipelineLogger.progress("pipeline", "shared", "Phase 4: generating copy and visuals.", 55);
    const copyAPromise = runBrandCopyLane({
      brand: "brand_a",
      brief: brandABrief,
      strategy: strategyA,
      creativeDirection: creativeDirectionA,
      mode,
      logger: pipelineLogger,
      copywriter
    });
    const copyBPromise = runBrandCopyLane({
      brand: "brand_b",
      brief: brandBBrief,
      strategy: strategyB,
      creativeDirection: creativeDirectionB,
      mode,
      logger: pipelineLogger,
      copywriter
    });
    const posterVisualAPromise = runBrandPosterVisualLane({
      brand: "brand_a",
      brief: brandABrief,
      strategy: strategyA,
      creativeDirection: creativeDirectionA,
      mode,
      logger: pipelineLogger,
      visualGenerator
    });
    const posterVisualBPromise = runBrandPosterVisualLane({
      brand: "brand_b",
      brief: brandBBrief,
      strategy: strategyB,
      creativeDirection: creativeDirectionB,
      mode,
      logger: pipelineLogger,
      visualGenerator
    });
    const sceneVisualAPromise = runBrandSceneVisualLane({
      brand: "brand_a",
      brief: brandABrief,
      strategy: strategyA,
      creativeDirection: creativeDirectionA,
      mode,
      logger: pipelineLogger,
      visualGenerator
    });
    const sceneVisualBPromise = runBrandSceneVisualLane({
      brand: "brand_b",
      brief: brandBBrief,
      strategy: strategyB,
      creativeDirection: creativeDirectionB,
      mode,
      logger: pipelineLogger,
      visualGenerator
    });
    const [copyA, copyB, posterVisualA, posterVisualB, sceneVisualA, sceneVisualB] = await Promise.all([
      copyAPromise,
      copyBPromise,
      posterVisualAPromise,
      posterVisualBPromise,
      sceneVisualAPromise,
      sceneVisualBPromise
    ]);

    return [
      {
        copyResult: copyA,
        posterVisualResult: posterVisualA,
        sceneVisualResult: sceneVisualA,
        voiceoverResult: null
      },
      {
        copyResult: copyB,
        posterVisualResult: posterVisualB,
        sceneVisualResult: sceneVisualB,
        voiceoverResult: null
      }
    ];
  })();
  const [assetsA, assetsB] = await (async () => {
    if (useRefactoredCreativeFlow) {
      return [baseAssetsA, baseAssetsB];
    }

    pipelineLogger.progress("pipeline", "shared", "Phase 4: generating voiceovers.", 62);
    const [voiceoverA, voiceoverB] = await Promise.all([
      runVoiceoverLane({
        brand: "brand_a",
        brief: brandABrief,
        creativeDirection: creativeDirectionA,
        mode,
        logger: pipelineLogger,
        voiceoverGenerator,
        voice: "coral"
      }),
      runVoiceoverLane({
        brand: "brand_b",
        brief: brandBBrief,
        creativeDirection: creativeDirectionB,
        mode,
        logger: pipelineLogger,
        voiceoverGenerator,
        voice: "ash"
      })
    ]);

    return [
      {
        ...baseAssetsA,
        voiceoverResult: voiceoverA
      },
      {
        ...baseAssetsB,
        voiceoverResult: voiceoverB
      }
    ];
  })();

  pipelineLogger.progress("pipeline", "shared", "Phase 5: assembling hero reels.", 70);
  const [videoA, videoB] = await Promise.all([
    runHeroReelAssembly({
      brand: "brand_a",
      brief: brandABrief,
      creativeDirection: creativeDirectionA,
      sceneVisualResult: assetsA.sceneVisualResult,
      voiceoverResult: assetsA.voiceoverResult,
      videoAssembler,
      mode,
      logger: pipelineLogger
    }),
    runHeroReelAssembly({
      brand: "brand_b",
      brief: brandBBrief,
      creativeDirection: creativeDirectionB,
      sceneVisualResult: assetsB.sceneVisualResult,
      voiceoverResult: assetsB.voiceoverResult,
      videoAssembler,
      mode,
      logger: pipelineLogger
    })
  ]);

  pipelineLogger.progress("pipeline", "shared", "Phase 6: judging and assembling results.", 85);
  const brandAResult = buildBrandResult({
    brief: brandABrief,
    strategy: strategyA,
    feedDirection: creativeDirectionA.feedDirection,
    copyResult: assetsA.copyResult,
    posterVisualResult: assetsA.posterVisualResult,
    reelDirection: creativeDirectionA.reelDirection,
    voiceScript: creativeDirectionA.voiceScript,
    sceneVisualResult: assetsA.sceneVisualResult,
    voiceoverResult: assetsA.voiceoverResult,
    videoResult: videoA
  });
  const brandBResult = buildBrandResult({
    brief: brandBBrief,
    strategy: strategyB,
    feedDirection: creativeDirectionB.feedDirection,
    copyResult: assetsB.copyResult,
    posterVisualResult: assetsB.posterVisualResult,
    reelDirection: creativeDirectionB.reelDirection,
    voiceScript: creativeDirectionB.voiceScript,
    sceneVisualResult: assetsB.sceneVisualResult,
    voiceoverResult: assetsB.voiceoverResult,
    videoResult: videoB
  });
  const winner = await judge({
    mode,
    brandA: brandAResult,
    brandB: brandBResult
  });

  const totalPipelineTimeMs = (dependencies.now ?? nowMilliseconds)() - startTime;
  const result = {
    jobId,
    mode,
    selectedCompetitor,
    shortlist: competitorShortlist.competitors,
    brandA: brandAResult,
    brandB: brandBResult,
    winner,
    totalPipelineTimeMs
  };

  JOB_RESULTS.set(jobId, result);

  pipelineLogger.progress(
    "pipeline",
    "shared",
    `Pipeline complete in ${totalPipelineTimeMs}ms.`,
    100
  );
  pipelineLogger.complete("pipeline", "shared");

  return result;
}

/**
 * Returns the stored battle results for a job id.
 */
export async function getBattleResults(jobId) {
  const result = JOB_RESULTS.get(jobId);

  if (!result) {
    throw new PipelineError(`No pipeline results found for job ${jobId}.`, {
      agent: "pipeline",
      brand: "shared"
    });
  }

  return result;
}

/**
 * Edits a generated image and returns the updated base64 payload for the UI.
 */
export async function editGeneratedImage(input, logger) {
  const brand = input?.brand ?? "shared";

  try {
    if (
      !logger ||
      typeof logger.progress !== "function" ||
      typeof logger.error !== "function" ||
      typeof logger.complete !== "function"
    ) {
      throw new PipelineError("editGeneratedImage requires a logger instance.", {
        agent: "image-editor",
        brand
      });
    }

    if (!input?.image_base64 || typeof input.image_base64 !== "string") {
      throw new PipelineError("editGeneratedImage requires input.image_base64.", {
        agent: "image-editor",
        brand
      });
    }

    if (!input?.instruction || typeof input.instruction !== "string") {
      throw new PipelineError("editGeneratedImage requires input.instruction.", {
        agent: "image-editor",
        brand
      });
    }

    logger.progress("image-editor", brand, "Editing generated image...", 20);
    const response = await editImage(input.image_base64, input.instruction, {
      agent: "image-editor",
      brand
    });
    const [image] = response.images;

    if (!image?.base64) {
      throw new PipelineError("Image editing did not return an edited asset.", {
        agent: "image-editor",
        brand
      });
    }

    logger.progress("image-editor", brand, "Image edit complete.", 95);
    logger.complete("image-editor", brand);

    return {
      brand,
      image_base64: image.base64,
      data_uri: `data:image/png;base64,${image.base64}`
    };
  } catch (error) {
    const pipelineError =
      error instanceof PipelineError
        ? error
        : new PipelineError("editGeneratedImage failed.", {
            agent: "image-editor",
            brand,
            originalError: error
          });

    if (logger && typeof logger.error === "function") {
      logger.error("image-editor", brand, pipelineError);
    }

    throw pipelineError;
  }
}

/**
 * Judges the battle payload directly without running the rest of the pipeline.
 */
export async function judgeBattle(input, logger) {
  void logger;
  return defaultJudge(input);
}

const pipeline = {
  runBattlePipeline,
  getBattleResults,
  editGeneratedImage,
  judgeBattle
};

export default pipeline;
