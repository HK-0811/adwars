import test from "node:test";
import assert from "node:assert/strict";

import { createProgressLogger } from "../src/utils/logger.js";
import { getBattleResults, runBattlePipeline } from "../src/pipeline.js";

function deferred() {
  let resolve;
  const promise = new Promise((resolver) => {
    resolve = resolver;
  });

  return { promise, resolve };
}

test("runBattlePipeline executes sequential and parallel phases in the expected order", async () => {
  const logger = createProgressLogger("pipeline-test");
  const phase3Barrier = deferred();
  const phase4Barrier = deferred();
  const events = [];

  const dependencies = {
    now: (() => {
      let value = 1_000;
      return () => {
        value += 25;
        return value;
      };
    })(),
    createJobId: () => "job-test",
    brandResearcher: async ({ url, brand }, mode) => {
      events.push(`research:${brand}:${url}:${mode}`);
      return {
        brand_name: brand === "brand_a" ? "Zomato" : "Swiggy",
        competitors: ["Swiggy"],
        visual_identity: { primary_colors: ["#fff"], mood: "Bold", style: "Clean" },
        strengths: ["Speed"],
        war_ammo: { weaknesses: [], common_complaints: [], funny_takes: [], meme_angles: [] }
      };
    },
    competitorFinder: async ({ brief }) => {
      events.push(`competitors:${brief.brand_name}`);
      return {
        competitors: [{ name: "Swiggy", url: "https://www.swiggy.com", why: "Direct rival" }]
      };
    },
    waitForCompetitorSelection: async ({ competitors }) => {
      events.push(`wait:${competitors[0].name}`);
      return competitors[0];
    },
    warStrategist: async () => {
      events.push("strategist");
      return {
        brandA: {
          brand: "Zomato",
          opponent: "Swiggy",
          mode: "war",
          concepts: [
            { concept_name: "A1", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" },
            { concept_name: "A2", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" }
          ]
        },
        brandB: {
          brand: "Swiggy",
          opponent: "Zomato",
          mode: "war",
          concepts: [
            { concept_name: "B1", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" },
            { concept_name: "B2", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" }
          ]
        },
        brand_a: null,
        brand_b: null
      };
    },
    copywriter: async ({ brand }) => {
      events.push(`copy:start:${brand}`);
      await phase3Barrier.promise;
      events.push(`copy:end:${brand}`);
      return { brand, copy: [] };
    },
    visualGenerator: async ({ brand }) => {
      events.push(`visual:start:${brand}`);
      await phase3Barrier.promise;
      events.push(`visual:end:${brand}`);
      return {
        brand,
        assets: [
          {
            concept_name: brand === "brand_a" ? "A1" : "B1",
            output_path: `${brand}\\visual_1.png`,
            status: "generated"
          },
          {
            concept_name: brand === "brand_a" ? "A2" : "B2",
            output_path: `${brand}\\visual_2.png`,
            status: "generated"
          }
        ]
      };
    },
    voiceoverGenerator: async ({ brand }) => {
      events.push(`voice:start:${brand}`);
      await phase4Barrier.promise;
      events.push(`voice:end:${brand}`);
      return {
        brand,
        voiceovers: [
          {
            concept_name: brand === "brand_a" ? "A1" : "B1",
            output_path: `${brand}\\voice_1.mp3`,
            status: "generated"
          },
          {
            concept_name: brand === "brand_a" ? "A2" : "B2",
            output_path: `${brand}\\voice_2.mp3`,
            status: "generated"
          }
        ]
      };
    },
    videoAssembler: async ({ brand_name }) => {
      events.push(`video:${brand_name}`);
      return [];
    },
    judge: async () => {
      events.push("judge");
      return { winner: "Zomato", reasoning: "Sharper attack ads." };
    }
  };

  const pipelinePromise = runBattlePipeline(
    {
      brandAUrl: "https://www.zomato.com",
      mode: "war"
    },
    logger,
    dependencies
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events.slice(0, 7), [
    "research:brand_a:https://www.zomato.com:war",
    "competitors:Zomato",
    "wait:Swiggy",
    "research:brand_b:https://www.swiggy.com:war",
    "strategist",
    "copy:start:brand_a",
    "copy:start:brand_b"
  ]);
  assert.ok(events.includes("visual:start:brand_a"));
  assert.ok(events.includes("visual:start:brand_b"));
  assert.equal(events.includes("voice:start:brand_a"), false);

  phase3Barrier.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(events.includes("voice:start:brand_a"));
  assert.ok(events.includes("voice:start:brand_b"));
  assert.equal(events.includes("video:Zomato"), false);

  phase4Barrier.resolve();
  const result = await pipelinePromise;

  assert.ok(events.includes("video:Zomato"));
  assert.ok(events.includes("video:Swiggy"));
  assert.ok(events.includes("judge"));
  assert.equal(result.jobId, "job-test");
  assert.equal(result.winner.winner, "Zomato");
  assert.equal(typeof result.totalPipelineTimeMs, "number");

  const stored = await getBattleResults("job-test");
  assert.equal(stored.jobId, "job-test");
});

test("runBattlePipeline uses feed posters and hero reel payloads in the refactored creative flow", async () => {
  const logger = createProgressLogger("pipeline-refactor-test");
  const calls = {
    feed: [],
    reel: [],
    script: [],
    copy: [],
    visuals: [],
    voice: [],
    video: []
  };

  const dependencies = {
    now: (() => {
      let value = 2_000;
      return () => {
        value += 50;
        return value;
      };
    })(),
    createJobId: () => "job-refactor",
    brandResearcher: async ({ brand }) => ({
      brand_name: brand === "brand_a" ? "Zomato" : "Swiggy",
      competitors: ["Swiggy"],
      visual_identity: { primary_colors: ["#fff"], mood: "Bold", style: "Clean" },
      strengths: ["Speed"],
      war_ammo: { weaknesses: [], common_complaints: [], funny_takes: [], meme_angles: [] }
    }),
    competitorFinder: async () => ({
      competitors: [{ name: "Swiggy", url: "https://www.swiggy.com", why: "Direct rival" }]
    }),
    waitForCompetitorSelection: async ({ competitors }) => competitors[0],
    warStrategist: async () => ({
      brandA: {
        brand: "Zomato",
        opponent: "Swiggy",
        mode: "war",
        concepts: [
          {
            concept_id: "zomato_1",
            concept_name: "A1",
            hook: "A1 hook",
            attack_angle: "A1 angle",
            roast_target: "Swiggy",
            cta: "Order Zomato",
            why_it_works: "A1 works"
          },
          {
            concept_id: "zomato_2",
            concept_name: "A2",
            hook: "A2 hook",
            attack_angle: "A2 angle",
            roast_target: "Swiggy",
            cta: "Switch now",
            why_it_works: "A2 works"
          }
        ]
      },
      brandB: {
        brand: "Swiggy",
        opponent: "Zomato",
        mode: "war",
        concepts: [
          {
            concept_id: "swiggy_1",
            concept_name: "B1",
            hook: "B1 hook",
            attack_angle: "B1 angle",
            roast_target: "Zomato",
            cta: "Open Swiggy",
            why_it_works: "B1 works"
          },
          {
            concept_id: "swiggy_2",
            concept_name: "B2",
            hook: "B2 hook",
            attack_angle: "B2 angle",
            roast_target: "Zomato",
            cta: "Switch now",
            why_it_works: "B2 works"
          }
        ]
      }
    }),
    feedArtDirector: async ({ brand, concepts }) => {
      calls.feed.push({ brand, concepts });
      return {
        posters: concepts.map((concept, index) => ({
          poster_id: `${brand}_poster_${index + 1}`,
          concept_id: concept.concept_id,
          concept_name: concept.concept_name,
          format: "1080x1350",
          platform: "instagram_feed",
          headline: `${concept.concept_name} headline`,
          subhead: `${concept.concept_name} subhead`,
          layout_direction: `${concept.concept_name} layout`,
          text_safe_zones: ["top clear", "bottom clear"],
          mocking_angle: `${concept.concept_name} mocking angle`,
          visual_prompt: `${concept.concept_name} visual prompt`
        }))
      };
    },
    reelDirector: async ({ brand, concepts }) => {
      calls.reel.push({ brand, concepts });
      const heroConcept = concepts[0];
      return {
        hero_reel: {
          reel_id: `${brand}_reel_1`,
          concept_id: heroConcept.concept_id,
          concept_name: heroConcept.concept_name,
          format: "1080x1920",
          scenes: [
            {
              scene_id: "scene_1",
              duration_seconds: 5,
              shot_purpose: "set up",
              camera_framing: "close-up",
              visual_prompt: "scene 1 prompt",
              on_screen_text: "scene 1 text",
              transition: "wipe left"
            },
            {
              scene_id: "scene_2",
              duration_seconds: 5,
              shot_purpose: "escalate",
              camera_framing: "split-screen",
              visual_prompt: "scene 2 prompt",
              on_screen_text: "scene 2 text",
              transition: "slide left"
            },
            {
              scene_id: "scene_3",
              duration_seconds: 5,
              shot_purpose: "close",
              camera_framing: "hero shot",
              visual_prompt: "scene 3 prompt",
              on_screen_text: "scene 3 text",
              transition: "hard cut"
            }
          ]
        }
      };
    },
    voiceScriptwriter: async ({ brand, hero_reel }) => {
      calls.script.push({ brand, hero_reel });
      return {
        reel_id: hero_reel.reel_id,
        concept_id: hero_reel.concept_id,
        concept_name: hero_reel.concept_name,
        narration_script: `${brand} narration`,
        performance_instructions: `${brand} instructions`
      };
    },
    copywriter: async (input) => {
      calls.copy.push(input);
      return {
        copy: input.feed_posters.map((poster) => ({
          poster_id: poster.poster_id,
          concept_id: poster.concept_id,
          concept_name: poster.concept_name,
          instagram: { caption: `${poster.concept_name} ig`, hashtags: ["#test"] },
          facebook: {
            headline: `${poster.concept_name} fb`,
            primary_text: `${poster.concept_name} primary`,
            description: `${poster.concept_name} desc`
          },
          story: { text_overlay: `${poster.concept_name} story`, cta_text: "Order now" },
          twitter: `${poster.concept_name} tweet`
        })),
        feed_posters: input.feed_posters.map((poster) => ({
          ...poster,
          copy: {
            instagram: { caption: `${poster.concept_name} ig`, hashtags: ["#test"] },
            facebook: {
              headline: `${poster.concept_name} fb`,
              primary_text: `${poster.concept_name} primary`,
              description: `${poster.concept_name} desc`
            },
            story: { text_overlay: `${poster.concept_name} story`, cta_text: "Order now" },
            twitter: `${poster.concept_name} tweet`
          }
        }))
      };
    },
    visualGenerator: async (input) => {
      calls.visuals.push(input);

      if (Array.isArray(input.feed_posters)) {
        return {
          assets: input.feed_posters.map((poster) => ({
            poster_id: poster.poster_id,
            concept_id: poster.concept_id,
            concept_name: poster.concept_name,
            output_path: `${poster.poster_id}.png`,
            status: "generated",
            format: "png"
          }))
        };
      }

      return {
        assets: [],
        reel_scenes: input.hero_reel.scenes.map((scene) => ({
          scene_id: scene.scene_id,
          concept_id: input.hero_reel.concept_id,
          concept_name: `${input.hero_reel.concept_name} ${scene.scene_id}`,
          output_path: `${scene.scene_id}.png`,
          status: "generated",
          format: "png"
        }))
      };
    },
    voiceoverGenerator: async (input) => {
      calls.voice.push(input);
      return {
        voiceovers: [
          {
            reel_id: input.hero_reel.reel_id,
            concept_id: input.hero_reel.concept_id,
            concept_name: input.hero_reel.concept_name,
            output_path: `${input.hero_reel.reel_id}.mp3`,
            status: "generated",
            format: "mp3"
          }
        ],
        hero_reel: {
          ...input.hero_reel,
          voiceover: {
            output_path: `${input.hero_reel.reel_id}.mp3`,
            status: "generated",
            format: "mp3"
          }
        }
      };
    },
    videoAssembler: async (input) => {
      calls.video.push(input);
      return {
        reel_id: input.hero_reel.reel_id,
        concept_id: input.hero_reel.concept_id,
        output_path: `${input.hero_reel.reel_id}.mp4`,
        status: "generated",
        format: "mp4"
      };
    },
    judge: async () => ({ winner: "Zomato", reasoning: "Sharper attack ads." })
  };

  const result = await runBattlePipeline(
    {
      brandAUrl: "https://www.zomato.com",
      mode: "war"
    },
    logger,
    dependencies
  );

  assert.equal(calls.feed.length, 2);
  assert.equal(calls.reel.length, 2);
  assert.equal(calls.script.length, 2);
  assert.equal(calls.copy.length, 2);
  assert.ok(calls.copy.every((input) => Array.isArray(input.feed_posters)));
  assert.ok(calls.copy.every((input) => !input.concepts));
  assert.equal(calls.visuals.length, 4);
  assert.equal(calls.visuals.filter((input) => Array.isArray(input.feed_posters)).length, 2);
  assert.equal(calls.visuals.filter((input) => input.hero_reel).length, 2);
  assert.ok(calls.voice.every((input) => input.hero_reel?.narration_script));
  assert.ok(calls.video.every((input) => input.hero_reel?.voiceover?.output_path));
  assert.equal(result.brandA.feed_posters.length, 2);
  assert.equal(result.brandA.hero_reel.scenes.length, 3);
  assert.equal(result.brandA.hero_reel.video.status, "generated");
  assert.equal(result.brandB.hero_reel.video.status, "generated");
});
