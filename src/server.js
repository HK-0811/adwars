import express from "express";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { run as runBrandResearcher } from "./agents/brand-researcher.js";
import { run as runCompetitorFinder } from "./agents/competitor-finder.js";
import {
  editGeneratedImage,
  getBattleResults,
  judgeBattle,
  runBattlePipeline
} from "./pipeline.js";
import { getConfig } from "./utils/config.js";
import { AgentError, PipelineError } from "./utils/errors.js";
import {
  createProgressLogger,
  deleteProgressLogger,
  getProgressLogger
} from "./utils/logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const templatesRoot = path.join(__dirname, "templates");
const publicRoot = path.join(__dirname, "public");
const TEMPLATE_PATHS = {
  home: path.join(templatesRoot, "home.html"),
  competitors: path.join(templatesRoot, "competitors.html"),
  battle: path.join(templatesRoot, "battle.html"),
  results: path.join(templatesRoot, "results.html")
};
const MIME_TYPES = {
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png"
};

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getRuntimeConfig() {
  try {
    return getConfig();
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return {
        port: 3000,
        paths: {
          outputsRoot: path.resolve(process.cwd(), "outputs")
        }
      };
    }

    throw error;
  }
}

export const DEFAULT_PORT = getRuntimeConfig().port;

function resolveMode(mode) {
  return mode === "war" ? "war" : "professional";
}

function createAsyncRoute(handler) {
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

function buildErrorPayload(error) {
  const normalizedError = error instanceof Error ? error : new Error(String(error));

  return {
    error: normalizedError.name,
    message: normalizedError.message,
    timestamp: normalizedError.timestamp ?? new Date().toISOString()
  };
}

function getStatusCode(error) {
  if (typeof error?.status === "number") {
    return error.status;
  }

  if (error instanceof AgentError || error instanceof PipelineError) {
    if (/No pipeline results found/i.test(error.message)) {
      return 404;
    }

    return 400;
  }

  return 500;
}

function getMimeType(filePath, format) {
  const extension = format
    ? `.${String(format).replace(/^\./, "").toLowerCase()}`
    : path.extname(filePath).toLowerCase();

  return MIME_TYPES[extension] ?? "application/octet-stream";
}

function getPublicOutputUrl(outputsRoot, filePath) {
  const relativePath = path.relative(outputsRoot, filePath);

  if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    return null;
  }

  return `/outputs/${relativePath.split(path.sep).join("/")}`;
}

async function serializeAsset(asset, outputsRoot) {
  if (!asset?.output_path || typeof asset.output_path !== "string") {
    return asset;
  }

  const publicUrl = getPublicOutputUrl(outputsRoot, asset.output_path);

  try {
    const buffer = await readFile(asset.output_path);

    return {
      ...asset,
      data_uri: `data:${getMimeType(asset.output_path, asset.format)};base64,${buffer.toString("base64")}`,
      public_url: publicUrl
    };
  } catch (error) {
    return {
      ...asset,
      public_url: publicUrl,
      file_error: error instanceof Error ? error.message : String(error)
    };
  }
}

function indexBy(entries, key) {
  return new Map(
    (Array.isArray(entries) ? entries : [])
      .filter((entry) => entry?.[key])
      .map((entry) => [entry[key], entry])
  );
}

function pickPreferredAsset(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  return entries.find((entry) => entry?.status === "generated") ?? entries[0];
}

function buildLegacyFeedPosters(brandResult, visuals) {
  const concepts = Array.isArray(brandResult?.strategy?.concepts)
    ? brandResult.strategy.concepts.slice(0, 2)
    : [];
  const copyMap = indexBy(brandResult?.copy, "concept_name");
  const visualMap = indexBy(visuals, "concept_name");

  return concepts.map((concept, index) => {
    const conceptName = concept?.concept_name || `Concept ${index + 1}`;
    const copy = copyMap.get(conceptName) ?? null;

    return {
      poster_id: concept?.concept_id ? `${concept.concept_id}-poster` : `poster-${index + 1}`,
      concept_id: concept?.concept_id ?? `concept-${index + 1}`,
      concept_name: conceptName,
      format: "1080x1350",
      platform: "instagram_feed",
      headline:
        copy?.facebook?.headline ??
        copy?.story?.text_overlay ??
        concept?.hook ??
        conceptName,
      subhead: copy?.facebook?.description ?? concept?.cta ?? "",
      layout_direction:
        concept?.visual_direction ??
        brandResult?.brief?.visual_identity?.style ??
        "",
      text_safe_zones: [],
      mocking_angle: concept?.attack_angle ?? "",
      copy,
      image: visualMap.get(conceptName) ?? null
    };
  });
}

function buildLegacyHeroReel(brandResult, videos, voiceovers) {
  const concepts = Array.isArray(brandResult?.strategy?.concepts)
    ? brandResult.strategy.concepts
    : [];
  const preferredVideo = pickPreferredAsset(videos);
  const preferredVoiceover = pickPreferredAsset(voiceovers);
  const conceptName =
    preferredVideo?.concept_name ??
    preferredVoiceover?.concept_name ??
    concepts[0]?.concept_name ??
    null;
  const concept = concepts.find((entry) => entry?.concept_name === conceptName) ?? concepts[0] ?? null;

  if (!concept && !preferredVideo && !preferredVoiceover) {
    return null;
  }

  const voiceover =
    (Array.isArray(voiceovers)
      ? voiceovers.find((entry) => entry?.concept_name === conceptName)
      : null) ?? preferredVoiceover;

  return {
    reel_id: concept?.concept_id ? `${concept.concept_id}-reel` : "hero-reel",
    concept_id: concept?.concept_id ?? null,
    concept_name: conceptName ?? "Hero Reel",
    format: "1080x1920",
    scenes: [],
    narration_script:
      typeof concept?.video_script === "string" ? concept.video_script : concept?.hook ?? "",
    performance_instructions: "",
    voiceover,
    video: preferredVideo ?? null
  };
}

async function serializeFeedPoster(poster, outputsRoot) {
  if (!isRecord(poster)) {
    return poster;
  }

  return {
    ...poster,
    image: await serializeAsset(poster.image, outputsRoot)
  };
}

async function serializeHeroReel(heroReel, outputsRoot) {
  if (!isRecord(heroReel)) {
    return heroReel;
  }

  const [scenes, voiceover, video] = await Promise.all([
    Promise.all(
      (Array.isArray(heroReel.scenes) ? heroReel.scenes : []).map(async (scene) => ({
        ...scene,
        image: await serializeAsset(scene?.image, outputsRoot)
      }))
    ),
    serializeAsset(heroReel.voiceover, outputsRoot),
    serializeAsset(heroReel.video, outputsRoot)
  ]);

  return {
    ...heroReel,
    scenes,
    voiceover,
    video
  };
}

function deriveCompatibilityVisuals(feedPosters) {
  return (Array.isArray(feedPosters) ? feedPosters : [])
    .filter((poster) => isRecord(poster?.image))
    .map((poster, index) => ({
      ...poster.image,
      concept_id: poster.concept_id ?? `concept-${index + 1}`,
      concept_name: poster.concept_name ?? `Concept ${index + 1}`,
      poster_id: poster.poster_id ?? `poster-${index + 1}`
    }));
}

function deriveCompatibilityVoiceovers(heroReel) {
  if (!isRecord(heroReel?.voiceover)) {
    return [];
  }

  return [
    {
      ...heroReel.voiceover,
      concept_id: heroReel.concept_id ?? null,
      concept_name: heroReel.concept_name ?? "Hero Reel",
      reel_id: heroReel.reel_id ?? "hero-reel"
    }
  ];
}

function deriveCompatibilityVideos(heroReel) {
  if (!isRecord(heroReel?.video)) {
    return [];
  }

  return [
    {
      ...heroReel.video,
      concept_id: heroReel.concept_id ?? null,
      concept_name: heroReel.concept_name ?? "Hero Reel",
      reel_id: heroReel.reel_id ?? "hero-reel"
    }
  ];
}

async function serializeBrandResult(brandResult, outputsRoot) {
  if (!brandResult || typeof brandResult !== "object") {
    return brandResult;
  }

  const [serializedVisuals, serializedVideos, serializedVoiceovers, serializedFeedPosters, serializedHeroReel] = await Promise.all([
    Promise.all((brandResult.visuals ?? []).map((asset) => serializeAsset(asset, outputsRoot))),
    Promise.all((brandResult.videos ?? []).map((asset) => serializeAsset(asset, outputsRoot))),
    Promise.all((brandResult.voiceovers ?? []).map((asset) => serializeAsset(asset, outputsRoot))),
    Promise.all((brandResult.feed_posters ?? []).map((poster) => serializeFeedPoster(poster, outputsRoot))),
    serializeHeroReel(brandResult.hero_reel, outputsRoot)
  ]);

  const feedPosters =
    serializedFeedPosters.length > 0
      ? serializedFeedPosters
      : buildLegacyFeedPosters(brandResult, serializedVisuals);
  const legacyHeroReel = buildLegacyHeroReel(brandResult, serializedVideos, serializedVoiceovers);
  const heroReel = serializedHeroReel
    ? {
        ...legacyHeroReel,
        ...serializedHeroReel,
        scenes:
          Array.isArray(serializedHeroReel.scenes) && serializedHeroReel.scenes.length > 0
            ? serializedHeroReel.scenes
            : legacyHeroReel?.scenes ?? [],
        voiceover: serializedHeroReel.voiceover ?? legacyHeroReel?.voiceover ?? null,
        video: serializedHeroReel.video ?? legacyHeroReel?.video ?? null
      }
    : legacyHeroReel;
  const visuals =
    serializedVisuals.length > 0 ? serializedVisuals : deriveCompatibilityVisuals(feedPosters);
  const videos =
    serializedVideos.length > 0 ? serializedVideos : deriveCompatibilityVideos(heroReel);
  const voiceovers =
    serializedVoiceovers.length > 0 ? serializedVoiceovers : deriveCompatibilityVoiceovers(heroReel);

  return {
    ...brandResult,
    feed_posters: feedPosters,
    hero_reel: heroReel,
    visuals,
    videos,
    voiceovers
  };
}

async function serializeBattleResult(result, outputsRoot) {
  return {
    ...result,
    brandA: await serializeBrandResult(result.brandA, outputsRoot),
    brandB: await serializeBrandResult(result.brandB, outputsRoot)
  };
}

function serializeEvent(event) {
  if (!event || typeof event !== "object") {
    return event;
  }

  return {
    ...event,
    error:
      event.error instanceof Error
        ? {
            name: event.error.name,
            message: event.error.message
          }
        : event.error
  };
}

function writeSseEvent(response, payload) {
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function sendTemplate(response, templatePath) {
  response.sendFile(templatePath);
}

function createRequestLogger(handlers) {
  const jobId = `request-${randomUUID()}`;
  const logger = handlers.createProgressLogger(jobId);

  return {
    logger,
    close() {
      if (typeof handlers.deleteProgressLogger === "function") {
        handlers.deleteProgressLogger(jobId);
        return;
      }

      if (typeof logger?.close === "function") {
        logger.close();
      }
    }
  };
}

function buildHandlers(dependencies = {}) {
  return {
    brandResearcher: dependencies.brandResearcher ?? runBrandResearcher,
    competitorFinder: dependencies.competitorFinder ?? runCompetitorFinder,
    runBattlePipeline: dependencies.runBattlePipeline ?? runBattlePipeline,
    getBattleResults: dependencies.getBattleResults ?? getBattleResults,
    editGeneratedImage: dependencies.editGeneratedImage ?? editGeneratedImage,
    judgeBattle: dependencies.judgeBattle ?? judgeBattle,
    createProgressLogger: dependencies.createProgressLogger ?? createProgressLogger,
    getProgressLogger: dependencies.getProgressLogger ?? getProgressLogger,
    deleteProgressLogger: dependencies.deleteProgressLogger ?? deleteProgressLogger,
    pipelineDependencies: dependencies.pipelineDependencies ?? dependencies
  };
}

/**
 * Registers the AdWars HTTP routes on an Express app instance.
 */
export function registerRoutes(app, options = {}) {
  const runtimeConfig = options.runtimeConfig ?? getRuntimeConfig();
  const handlers = options.handlers ?? buildHandlers();

  app.get("/", (_request, response) => {
    sendTemplate(response, TEMPLATE_PATHS.home);
  });

  app.get("/competitors", (_request, response) => {
    sendTemplate(response, TEMPLATE_PATHS.competitors);
  });

  app.get("/battle", (_request, response) => {
    sendTemplate(response, TEMPLATE_PATHS.battle);
  });

  app.get("/results", (_request, response) => {
    sendTemplate(response, TEMPLATE_PATHS.results);
  });

  app.post(
    "/api/research",
    createAsyncRoute(async (request, response) => {
      const brand = request.body?.brand ?? "brand_a";
      const mode = resolveMode(request.body?.mode);
      const { logger, close } = createRequestLogger(handlers);

      try {
        const brief = await handlers.brandResearcher(
          {
            url: request.body?.url,
            brand,
            mode
          },
          mode,
          logger
        );

        response.json(brief);
      } finally {
        close();
      }
    })
  );

  app.post(
    "/api/competitors",
    createAsyncRoute(async (request, response) => {
      const brand = request.body?.brand ?? "brand_a";
      const mode = resolveMode(request.body?.mode);
      const { logger, close } = createRequestLogger(handlers);

      try {
        const shortlist = await handlers.competitorFinder(
          {
            brief: request.body?.brief,
            brand,
            mode
          },
          mode,
          logger
        );

        response.json(shortlist);
      } finally {
        close();
      }
    })
  );

  app.post(
    "/api/battle",
    createAsyncRoute(async (request, response) => {
      const brandAUrl = request.body?.brand_a_url;
      const brandBUrl = request.body?.brand_b_url;
      const mode = resolveMode(request.body?.mode);

      if (!brandAUrl || typeof brandAUrl !== "string") {
        throw new PipelineError("/api/battle requires body.brand_a_url.", {
          agent: "server",
          brand: "shared"
        });
      }

      if (!brandBUrl || typeof brandBUrl !== "string") {
        throw new PipelineError("/api/battle requires body.brand_b_url.", {
          agent: "server",
          brand: "shared"
        });
      }

      const jobId = randomUUID();
      const logger = handlers.createProgressLogger(jobId);
      const pipelineInput = {
        brandAUrl,
        brandBUrl,
        brand_a_url: brandAUrl,
        brand_b_url: brandBUrl,
        mode
      };
      const pipelineDependencies = {
        ...handlers.pipelineDependencies,
        createJobId: () => jobId
      };

      logger.progress("server", "shared", "Battle queued.", 1);

      void Promise.resolve()
        .then(() => handlers.runBattlePipeline(pipelineInput, logger, pipelineDependencies))
        .catch((error) => {
          logger.error("server", "shared", error instanceof Error ? error : new Error(String(error)));
        });

      response.status(202).json({ jobId });
    })
  );

  app.get("/api/progress/:jobId", (request, response) => {
    const { jobId } = request.params;
    const logger = handlers.getProgressLogger(jobId);

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders?.();

    if (!logger) {
      writeSseEvent(response, {
        type: "error",
        timestamp: new Date().toISOString(),
        jobId,
        agent: "server",
        brand: "shared",
        message: `No active job found for ${jobId}.`
      });
      response.end();
      return;
    }

    writeSseEvent(response, {
      type: "connected",
      timestamp: new Date().toISOString(),
      jobId,
      agent: "server",
      brand: "shared",
      message: "SSE connected."
    });

    const sendEvent = (event) => {
      writeSseEvent(response, serializeEvent(event));
    };
    const heartbeat = setInterval(() => {
      response.write(": keep-alive\n\n");
    }, 15_000);
    const unsubscribe = logger.subscribe(sendEvent);

    request.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      response.end();
    });
  });

  app.get(
    "/api/results/:jobId",
    createAsyncRoute(async (request, response) => {
      const result = await handlers.getBattleResults(request.params.jobId);
      const serialized = await serializeBattleResult(result, runtimeConfig.paths.outputsRoot);

      response.json(serialized);
    })
  );

  app.post(
    "/api/edit-image",
    createAsyncRoute(async (request, response) => {
      const { logger, close } = createRequestLogger(handlers);

      try {
        const result = await handlers.editGeneratedImage(
          {
            image_base64: request.body?.image_base64,
            instruction: request.body?.instruction,
            brand: request.body?.brand ?? "shared"
          },
          logger
        );

        response.json(result);
      } finally {
        close();
      }
    })
  );

  app.post(
    "/api/judge",
    createAsyncRoute(async (request, response) => {
      const { logger, close } = createRequestLogger(handlers);

      try {
        const verdict = await handlers.judgeBattle(
          {
            mode: resolveMode(request.body?.mode),
            brandA: request.body?.brand_a_results,
            brandB: request.body?.brand_b_results
          },
          logger
        );

        response.json(verdict);
      } finally {
        close();
      }
    })
  );
}

/**
 * Creates the configured Express application for the AdWars server.
 */
export function createApp({ dependencies = {} } = {}) {
  const app = express();
  const runtimeConfig = getRuntimeConfig();
  const handlers = buildHandlers(dependencies);

  app.use(express.json({ limit: "50mb" }));
  app.use("/ui", express.static(publicRoot));
  app.use("/outputs", express.static(runtimeConfig.paths.outputsRoot));

  registerRoutes(app, {
    runtimeConfig,
    handlers
  });

  app.use((error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    response.status(getStatusCode(error)).json(buildErrorPayload(error));
  });

  return app;
}

/**
 * Starts the AdWars Express server and resolves with the live server instance.
 */
export function startServer({ port = DEFAULT_PORT, dependencies = {} } = {}) {
  const app = createApp({ dependencies });

  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;

      console.log(`AdWars server listening on http://localhost:${actualPort}`);
      resolve({ app, server, port: actualPort });
    });
  });
}

if (process.argv[1] === __filename) {
  startServer().catch((error) => {
    console.error("Failed to start AdWars server.");
    console.error(error);
    process.exitCode = 1;
  });
}

export default startServer;
