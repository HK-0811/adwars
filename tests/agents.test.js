import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { AgentError } from "../src/utils/errors.js";
import { run as runBrandResearcher } from "../src/agents/brand-researcher.js";
import { run as runCompetitorFinder } from "../src/agents/competitor-finder.js";
import { run as runWarStrategist } from "../src/agents/war-strategist.js";
import { run as runFeedArtDirector } from "../src/agents/feed-art-director.js";
import { run as runReelDirector } from "../src/agents/reel-director.js";
import { run as runVoiceScriptwriter } from "../src/agents/voice-scriptwriter.js";
import { run as runCopywriter } from "../src/agents/copywriter.js";
import { run as runVisualGenerator } from "../src/agents/visual-generator.js";
import { run as runVoiceoverGenerator } from "../src/agents/voiceover-generator.js";
import { run as runVideoAssembler } from "../src/agents/video-assembler.js";

function createLogger() {
  return {
    events: [],
    progress(agent, brand, message, percent) {
      this.events.push({ type: "progress", agent, brand, message, percent });
    },
    error(agent, brand, error) {
      this.events.push({ type: "error", agent, brand, error });
    },
    complete(agent, brand) {
      this.events.push({ type: "complete", agent, brand });
    }
  };
}

test("brand researcher validates input and returns a brief schema", async () => {
  const logger = createLogger();
  const calls = [];
  const result = await runBrandResearcher(
    { url: "https://www.zomato.com", brand: "brand_a" },
    "war",
    logger,
    {
      createResponse: async (request) => {
        calls.push(request);

        if (calls.length === 1) {
          return {
            output_text: JSON.stringify({
              brand_name: "Zomato",
              tagline: "Better food for more people",
              industry: "Food Delivery",
              target_audience: "Urban millennials and Gen-Z, 18-35",
              brand_voice: "Witty, casual, meme-friendly",
              key_products: ["Food delivery", "Dining out", "Zomato Gold"],
              competitors: ["Swiggy", "EatSure", "Uber Eats"],
              strengths: ["Strong brand recall", "Viral social presence"]
            })
          };
        }

        if (calls.length === 2) {
          return {
            output_text: JSON.stringify({
              primary_colors: ["#E23744", "#FFFFFF", "#2D2D2D"],
              style: "Bold, playful",
              mood: "Fun, energetic"
            })
          };
        }

        return {
          output_text: JSON.stringify({
            weaknesses: ["High delivery fees"],
            common_complaints: ["Late deliveries"],
            funny_takes: ["Notification spam memes"],
            meme_angles: ["Their own Twitter roasts everything"]
          })
        };
      }
    }
  );

  assert.equal(result.brand_name, "Zomato");
  assert.deepEqual(result.visual_identity.primary_colors, ["#E23744", "#FFFFFF", "#2D2D2D"]);
  assert.deepEqual(result.war_ammo.common_complaints, ["Late deliveries"]);
  assert.equal(calls.length, 3);
  assert.ok(logger.events.some((event) => event.message?.includes("Researching Zomato")));
  assert.ok(logger.events.some((event) => event.message?.includes("Analyzing visual identity")));
  assert.ok(logger.events.some((event) => event.message?.includes("Gathering war ammo")));

  await assert.rejects(
    () => runBrandResearcher({ url: "" }, "war", logger),
    (error) => error instanceof AgentError
  );
});

test("competitor finder returns the top competitors schema", async () => {
  const logger = createLogger();
  const result = await runCompetitorFinder(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        competitors: ["Swiggy", "EatSure", "Uber Eats"]
      }
    },
    "professional",
    logger,
    {
      createResponse: async () => ({
        output_text: JSON.stringify({
          competitors: [
            {
              name: "Swiggy",
              url: "https://www.swiggy.com",
              why: "Direct rival in food delivery."
            },
            {
              name: "EatSure",
              url: "https://www.eatsure.com",
              why: "A growing food ordering alternative."
            },
            {
              name: "Uber Eats",
              url: "https://www.ubereats.com",
              why: "A major global delivery competitor."
            }
          ]
        })
      })
    }
  );

  assert.equal(result.competitors.length, 3);
  assert.equal(result.competitors[0].name, "Swiggy");
  assert.equal(result.competitors[0].url, "https://www.swiggy.com");
  assert.equal(typeof result.competitors[0].why, "string");
});

test("war strategist returns concept collections for both brands", async () => {
  const logger = createLogger();
  const requests = [];
  const result = await runWarStrategist(
    {
      brandA: {
        brand_name: "Zomato",
        strengths: ["Strong brand recall"],
        war_ammo: { weaknesses: ["Notification spam"], common_complaints: [], funny_takes: [], meme_angles: [] }
      },
      brandB: {
        brand_name: "Swiggy",
        strengths: ["Fast delivery positioning"],
        war_ammo: { weaknesses: ["App glitches"], common_complaints: [], funny_takes: [], meme_angles: [] }
      }
    },
    "war",
    logger,
    {
      createResponse: async (request) => {
        requests.push(request);

        return {
          output_text: JSON.stringify({
            brandA: {
              brand: "Zomato",
              opponent: "Swiggy",
              mode: "war",
              concepts: [
                {
                  concept_name: "Notification King",
                  hook: "You hate our notifications. You'd hate missing our deals more.",
                  attack_angle: "Turns a known weakness into a flex against Swiggy.",
                  roast_target: "Swiggy's weaker engagement",
                  cta: "Turn notifications on.",
                  why_it_works: "Self-aware humor converts criticism into FOMO."
                },
                {
                  concept_name: "Late Fee Revenge",
                  hook: "If you're waiting anyway, wait for the better app.",
                  attack_angle: "Frames Swiggy as slower and less rewarding.",
                  roast_target: "Swiggy's reliability perception",
                  cta: "Order with Zomato now.",
                  why_it_works: "Sharp comparison ties speed to brand choice."
                }
              ]
            },
            brandB: {
              brand: "Swiggy",
              opponent: "Zomato",
              mode: "war",
              concepts: [
                {
                  concept_name: "Mute Button",
                  hook: "Great food doesn't need 47 notifications.",
                  attack_angle: "Mocks Zomato's notification reputation while claiming cleaner UX.",
                  roast_target: "Zomato's notification spam",
                  cta: "Open Swiggy instead.",
                  why_it_works: "Turns annoyance into a premium product story."
                },
                {
                  concept_name: "Service Over Sorry",
                  hook: "Apologies don't feed people.",
                  attack_angle: "Targets Zomato customer service pain points.",
                  roast_target: "Zomato complaint handling",
                  cta: "Switch to Swiggy.",
                  why_it_works: "Connects service trust to a concrete buying decision."
                }
              ]
            }
          })
        };
      }
    }
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "gpt-5.4");
  assert.equal(requests[0].temperature, 0.9);
  assert.match(JSON.stringify(requests[0].input), /world's most savage competitive advertising strategist/i);
  assert.equal(result.brandA.mode, "war");
  assert.equal(result.brandB.mode, "war");
  assert.equal(result.brandA.concepts.length, 2);
  assert.equal(result.brandB.concepts.length, 2);
  assert.equal(result.brand_a, result.brandA);
  assert.equal(result.brand_b, result.brandB);
  assert.ok(result.brandA.concepts.every((concept) => typeof concept.concept_id === "string" && concept.concept_id));
  assert.ok(result.brandB.concepts.every((concept) => typeof concept.concept_id === "string" && concept.concept_id));
  assert.ok(result.brandA.concepts.every((concept) => !("video_script" in concept)));
  assert.ok(result.brandB.concepts.every((concept) => !("video_script" in concept)));
  assert.ok(logger.events.some((event) => event.message?.includes("Generating concepts for both brands")));

  await assert.rejects(
    () =>
      runWarStrategist(
        {
          brandA: { brand_name: "Zomato" },
          brandB: { brand_name: "Swiggy" }
        },
        "war",
        logger,
        {
          createResponse: async () => ({
            output_text: JSON.stringify({
              brandA: { brand: "Zomato", opponent: "Swiggy", mode: "war", concepts: [] },
              brandB: { brand: "Swiggy", opponent: "Zomato", mode: "war", concepts: [] }
            })
          })
        }
      ),
    (error) => error instanceof AgentError
  );
});

test("feed art director maps two strategic concepts into two poster briefs", async () => {
  const logger = createLogger();
  const result = await runFeedArtDirector(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        visual_identity: {
          primary_colors: ["#E23744", "#FFFFFF"],
          mood: "Bold"
        }
      },
      strategy: {
        concepts: [
          {
            concept_id: "zomato_1_notification_king",
            concept_name: "Notification King",
            hook: "You hate our notifications. You'd hate missing our deals more.",
            attack_angle: "Turn a weakness into a flex.",
            roast_target: "Swiggy",
            cta: "Turn notifications on.",
            why_it_works: "Self-aware humor converts criticism into FOMO."
          },
          {
            concept_id: "zomato_2_late_fee_revenge",
            concept_name: "Late Fee Revenge",
            hook: "If you're waiting anyway, wait for the better app.",
            attack_angle: "Frame Swiggy as slower and less rewarding.",
            roast_target: "Swiggy",
            cta: "Order with Zomato now.",
            why_it_works: "Sharp comparison ties speed to choice."
          }
        ]
      }
    },
    "war",
    logger,
    {
      createResponse: async () => ({
        output_text: JSON.stringify({
          posters: [
            {
              concept_id: "zomato_1_notification_king",
              headline: "Loud. Useful. Winning.",
              subhead: "Our pings beat their silence.",
              layout_direction: "Phone close-up on the left, offer stack on the right.",
              text_safe_zones: ["top 15% clear", "bottom 20% clear"],
              mocking_angle: "Turn Swiggy's quiet app into a punchline.",
              visual_prompt: "A flood of irresistible Zomato deals dwarfing a lifeless rival app."
            },
            {
              concept_id: "zomato_2_late_fee_revenge",
              headline: "Still waiting?",
              subhead: "Switch to the app that gets there first.",
              layout_direction: "Split-screen speed race with a bold central timer.",
              text_safe_zones: ["top 12% clear", "bottom 22% clear"],
              mocking_angle: "Make Swiggy's delay feel embarrassing.",
              visual_prompt: "A dramatic race where Zomato bursts ahead and the rival stalls."
            }
          ]
        })
      })
    }
  );

  assert.equal(result.posters.length, 2);
  assert.equal(result.posters[0].format, "1080x1350");
  assert.equal(result.posters[0].platform, "instagram_feed");
  assert.equal(result.posters[0].concept_id, "zomato_1_notification_king");
  assert.ok(result.posters[0].poster_id.includes("zomato_1_notification_king"));
  assert.ok(logger.events.some((event) => event.message?.includes("feed posters")));
});

test("reel director expands one concept into a 1080x1920 hero reel", async () => {
  const logger = createLogger();
  const result = await runReelDirector(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        visual_identity: {
          primary_colors: ["#E23744", "#FFFFFF"],
          mood: "Bold"
        }
      },
      strategy: {
        concepts: [
          {
            concept_id: "zomato_1_notification_king",
            concept_name: "Notification King",
            hook: "You hate our notifications. You'd hate missing our deals more.",
            attack_angle: "Turn a weakness into a flex.",
            roast_target: "Swiggy",
            cta: "Turn notifications on.",
            why_it_works: "Self-aware humor converts criticism into FOMO."
          },
          {
            concept_id: "zomato_2_late_fee_revenge",
            concept_name: "Late Fee Revenge",
            hook: "If you're waiting anyway, wait for the better app.",
            attack_angle: "Frame Swiggy as slower and less rewarding.",
            roast_target: "Swiggy",
            cta: "Order with Zomato now.",
            why_it_works: "Sharp comparison ties speed to choice."
          }
        ]
      }
    },
    "war",
    logger,
    {
      createResponse: async () => ({
        output_text: JSON.stringify({
          concept_id: "zomato_2_late_fee_revenge",
          creative_rationale: "The speed story gives the cleanest setup-payoff arc for a vertical reel.",
          scenes: [
            {
              duration_seconds: 5,
              shot_purpose: "Set up the hunger problem.",
              camera_framing: "Close-up on a frustrated diner staring at a delayed ETA.",
              visual_prompt: "A vertical phone screen with a slipping delivery ETA and impatient energy.",
              on_screen_text: "ETA keeps moving.",
              transition: "smash cut"
            },
            {
              duration_seconds: 5,
              shot_purpose: "Escalate the comparison.",
              camera_framing: "Split-screen race shot.",
              visual_prompt: "Zomato surges forward while the rival spinner freezes.",
              on_screen_text: "Hunger does not wait.",
              transition: "wipe left"
            },
            {
              duration_seconds: 5,
              shot_purpose: "Land the brand payoff.",
              camera_framing: "Hero door-delivery shot.",
              visual_prompt: "A steaming order arrives with bold Zomato branding and relief.",
              on_screen_text: "Switch to speed.",
              transition: "hard cut"
            }
          ]
        })
      })
    }
  );

  assert.equal(result.hero_reel.format, "1080x1920");
  assert.equal(result.hero_reel.platform, "instagram_reel");
  assert.equal(result.hero_reel.concept_id, "zomato_2_late_fee_revenge");
  assert.equal(result.hero_reel.scenes.length, 3);
  assert.equal(result.hero_reel.total_duration_seconds, 15);
  assert.ok(logger.events.some((event) => event.message?.includes("hero reel")));
});

test("voice scriptwriter returns clean narration without production markup", async () => {
  const logger = createLogger();
  const result = await runVoiceScriptwriter(
    {
      brand: "brand_a",
      brand_name: "Zomato",
      hero_reel: {
        reel_id: "zomato_2_late_fee_revenge_hero_reel",
        concept_id: "zomato_2_late_fee_revenge",
        concept_name: "Late Fee Revenge",
        scenes: [
          {
            scene_id: "scene_1",
            duration_seconds: 5,
            shot_purpose: "Set up",
            camera_framing: "Close-up",
            visual_prompt: "Delayed ETA",
            on_screen_text: "ETA keeps moving.",
            transition: "smash cut"
          },
          {
            scene_id: "scene_2",
            duration_seconds: 5,
            shot_purpose: "Escalate",
            camera_framing: "Split-screen",
            visual_prompt: "Speed race",
            on_screen_text: "Hunger does not wait.",
            transition: "wipe left"
          },
          {
            scene_id: "scene_3",
            duration_seconds: 5,
            shot_purpose: "Payoff",
            camera_framing: "Hero shot",
            visual_prompt: "Fast arrival",
            on_screen_text: "Switch to speed.",
            transition: "hard cut"
          }
        ]
      }
    },
    "war",
    logger,
    {
      createResponse: async () => ({
        output_text: JSON.stringify({
          narration_script:
            "When the ETA starts fiction-writing, stop waiting. Zomato shows up hot, fast, and right on cue.",
          performance_instructions:
            "Deliver it with dry amusement at the start, then hit the final line like a confident closer."
        })
      })
    }
  );

  assert.match(result.narration_script, /Zomato/i);
  assert.doesNotMatch(result.narration_script, /Scene\s+\d|Visual:|Voiceover:/i);
  assert.match(result.performance_instructions, /confident/i);
  assert.ok(logger.events.some((event) => event.message?.includes("hero reel voice script")));
});

test("copywriter returns schema-shaped copy for each concept", async () => {
  const logger = createLogger();
  const requests = [];
  const result = await runCopywriter(
    {
      brand: "brand_a",
      brief: { brand_name: "Zomato" },
      concepts: [
        {
          concept_name: "Notification King",
          roast_target: "Swiggy",
          hook: "You hate our notifications. You'd hate missing our deals more."
        }
      ]
    },
    "war",
    logger,
    {
      createResponse: async (request) => {
        requests.push(request);

        return {
          output_text: JSON.stringify({
            copy: [
              {
                concept_name: "Notification King",
                instagram: {
                  caption: "Zomato sends more useful pings than Swiggy sends actual excitement.",
                  hashtags: ["#Zomato", "#SwiggyWho"]
                },
                facebook: {
                  headline: "You hate our notifications?",
                  primary_text: "Cool. Swiggy users hate missing real deals even more.",
                  description: "Turn on Zomato and save."
                },
                story: {
                  text_overlay: "Swiggy stays quiet. We sell out.",
                  cta_text: "Order now"
                },
                twitter: "Swiggy whispers. Zomato wins loud. 🔔"
              }
            ]
          })
        };
      }
    }
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "gpt-5.4-mini");
  assert.equal(requests[0].temperature, 0.8);
  assert.match(JSON.stringify(requests[0].input), /Swiggy/);
  assert.equal("poster_id" in requests[0].text.format.schema.properties.copy.items.properties, false);
  assert.equal("concept_id" in requests[0].text.format.schema.properties.copy.items.properties, false);
  assert.equal(result.copy.length, 1);
  assert.match(result.copy[0].instagram.caption, /Swiggy/);
  assert.equal(typeof result.copy[0].facebook.headline, "string");
});

test("visual generator saves images and continues when one concept fails", async () => {
  const logger = createLogger();
  const generatedPrompts = [];
  const savedImages = [];
  const result = await runVisualGenerator(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        visual_identity: {
          primary_colors: ["#E23744", "#FFFFFF"],
          mood: "Fun, energetic"
        }
      },
      concepts: [
        {
          concept_name: "Notification King",
          visual_direction: "A chaotic deal storm",
          hook: "Loud but useful",
          roast_target: "Swiggy"
        },
        {
          concept_name: "Late Fee Revenge",
          visual_direction: "A delivery race",
          hook: "Fast wins",
          roast_target: "Swiggy"
        }
      ]
    },
    "war",
    logger,
    {
      generateImage: async (prompt) => {
        generatedPrompts.push(prompt);

        if (prompt.includes("A delivery race")) {
          throw new Error("image generation failed");
        }

        return {
          images: [{ base64: "ZmFrZS1pbWFnZQ==" }]
        };
      },
      writeBase64Image: async (base64, outputPath) => {
        savedImages.push({ base64, outputPath });
        return outputPath;
      }
    }
  );

  assert.ok(generatedPrompts.length >= 2);
  assert.match(generatedPrompts[0], /competitive attack ad/i);
  assert.equal(savedImages.length, 1);
  assert.equal(result.assets.length, 2);
  assert.equal(result.assets[0].status, "generated");
  assert.equal(result.assets[1].status, "failed");
  assert.ok(logger.events.some((event) => event.type === "error"));
});

test("visual generator retries a failed concept and can still produce all posters", async () => {
  const logger = createLogger();
  const savedImages = [];
  const attempts = new Map();
  const result = await runVisualGenerator(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        visual_identity: {
          primary_colors: ["#E23744", "#FFFFFF"],
          mood: "Fun, energetic"
        }
      },
      concepts: [
        {
          concept_name: "Notification King",
          visual_direction: "A chaotic deal storm",
          hook: "Loud but useful",
          roast_target: "Swiggy"
        },
        {
          concept_name: "Late Fee Revenge",
          visual_direction: "A delivery race",
          hook: "Fast wins",
          roast_target: "Swiggy"
        }
      ]
    },
    "war",
    logger,
    {
      generateImage: async (prompt) => {
        const key = prompt.includes("A chaotic deal storm") ? "king" : "revenge";
        const nextCount = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, nextCount);

        if (key === "king" && nextCount === 1) {
          throw new Error("temporary image rejection");
        }

        return {
          images: [{ base64: "ZmFrZS1pbWFnZQ==" }]
        };
      },
      writeBase64Image: async (base64, outputPath) => {
        savedImages.push({ base64, outputPath });
        return outputPath;
      }
    }
  );

  assert.equal(attempts.get("king"), 2);
  assert.equal(attempts.get("revenge"), 1);
  assert.equal(savedImages.length, 2);
  assert.equal(result.assets.length, 2);
  assert.equal(result.assets[0].status, "generated");
  assert.equal(result.assets[1].status, "generated");
});

test("visual generator returns feed posters and hero reel scene assets for the new contract", async () => {
  const logger = createLogger();
  const savedImages = [];
  const result = await runVisualGenerator(
    {
      brand: "brand_a",
      brief: {
        brand_name: "Zomato",
        visual_identity: {
          primary_colors: ["#E23744", "#FFFFFF"],
          mood: "Bold"
        }
      },
      feed_posters: [
        {
          poster_id: "poster_1",
          concept_id: "concept_1",
          concept_name: "Notification King",
          headline: "Loud. Useful. Winning.",
          subhead: "Our pings beat their silence.",
          layout_direction: "Phone left, offers right.",
          text_safe_zones: ["top 15% clear", "bottom 20% clear"],
          visual_prompt: "A flood of Zomato deals dwarfing a lifeless rival app.",
          mocking_angle: "Turn Swiggy's quiet app into a punchline.",
          roast_target: "Swiggy"
        },
        {
          poster_id: "poster_2",
          concept_id: "concept_2",
          concept_name: "Late Fee Revenge",
          headline: "Still waiting?",
          subhead: "Switch to the app that gets there first.",
          layout_direction: "Split-screen speed race.",
          text_safe_zones: ["top 12% clear", "bottom 22% clear"],
          visual_prompt: "A dramatic race where Zomato bursts ahead and the rival stalls.",
          mocking_angle: "Make delay feel embarrassing.",
          roast_target: "Swiggy"
        }
      ],
      hero_reel: {
        reel_id: "hero_reel_1",
        concept_id: "concept_2",
        concept_name: "Late Fee Revenge",
        scenes: [
          {
            scene_id: "scene_1",
            duration_seconds: 5,
            shot_purpose: "Set up",
            camera_framing: "Close-up",
            visual_prompt: "Delayed ETA on a phone with tension in frame.",
            on_screen_text: "ETA keeps moving.",
            transition: "smash cut",
            roast_target: "Swiggy"
          },
          {
            scene_id: "scene_2",
            duration_seconds: 5,
            shot_purpose: "Escalate",
            camera_framing: "Split-screen",
            visual_prompt: "A race where Zomato surges and the rival stalls.",
            on_screen_text: "Hunger does not wait.",
            transition: "wipe left",
            roast_target: "Swiggy"
          },
          {
            scene_id: "scene_3",
            duration_seconds: 5,
            shot_purpose: "Payoff",
            camera_framing: "Hero shot",
            visual_prompt: "A steaming order arrives at the door with dramatic relief.",
            on_screen_text: "Switch to speed.",
            transition: "hard cut",
            roast_target: "Swiggy"
          }
        ]
      }
    },
    "war",
    logger,
    {
      generateImage: async () => ({
        images: [{ base64: "ZmFrZS1pbWFnZQ==" }]
      }),
      writeBase64Image: async (base64, outputPath) => {
        savedImages.push({ base64, outputPath });
        return outputPath;
      },
      execSync: () => {}
    }
  );

  assert.equal(savedImages.length, 5);
  assert.equal(result.assets.length, 2);
  assert.equal(result.feed_posters.length, 2);
  assert.equal(result.feed_posters[0].image.width, 1080);
  assert.equal(result.feed_posters[0].image.height, 1350);
  assert.equal(result.hero_reel.scenes.length, 3);
  assert.equal(result.hero_reel.scenes[0].image.width, 1080);
  assert.equal(result.hero_reel.scenes[0].image.height, 1920);
  assert.equal(result.reel_scenes.length, 3);
});

test("voiceover generator creates one mp3 per concept with mode-aware instructions", async () => {
  const logger = createLogger();
  const writes = [];
  const speechCalls = [];
  const result = await runVoiceoverGenerator(
    {
      brand: "brand_a",
      brand_name: "Zomato",
      voice: "coral",
      concepts: [
        { concept_name: "Notification King", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" },
        { concept_name: "Late Fee Revenge", video_script: "Scene 1\nVisual: A\nVoiceover: A\nScene 2\nVisual: B\nVoiceover: B\nScene 3\nVisual: C\nVoiceover: C" }
      ]
    },
    "war",
    logger,
    {
      generateSpeech: async (text, voice, instructions) => {
        speechCalls.push({ text, voice, instructions });
        return { buffer: Buffer.from([1, 2, 3]), format: "mp3" };
      },
      writeBuffer: async (buffer, outputPath) => {
        writes.push({ buffer, outputPath });
        return outputPath;
      }
    }
  );

  assert.equal(speechCalls.length, 2);
  assert.equal(speechCalls[0].voice, "coral");
  assert.match(speechCalls[0].instructions, /savage comedian roasting a rival brand/i);
  assert.equal(writes.length, 2);
  assert.equal(result.voiceovers.length, 2);
  assert.equal(result.voiceovers[0].format, "mp3");
});

test("voiceover generator creates one hero reel mp3 from clean narration", async () => {
  const logger = createLogger();
  const writes = [];
  const speechCalls = [];
  const result = await runVoiceoverGenerator(
    {
      brand: "brand_a",
      brand_name: "Zomato",
      voice: "coral",
      hero_reel: {
        reel_id: "hero_reel_1",
        concept_id: "concept_2",
        concept_name: "Late Fee Revenge",
        narration_script: "When the ETA starts fiction-writing, switch to Zomato.",
        performance_instructions: "Dry opening, punch the last line.",
        scenes: []
      }
    },
    "war",
    logger,
    {
      generateSpeech: async (text, voice, instructions) => {
        speechCalls.push({ text, voice, instructions });
        return { buffer: Buffer.from([1, 2, 3]), format: "mp3" };
      },
      writeBuffer: async (buffer, outputPath) => {
        writes.push({ buffer, outputPath });
        return outputPath;
      }
    }
  );

  assert.equal(speechCalls.length, 1);
  assert.equal(speechCalls[0].text, "When the ETA starts fiction-writing, switch to Zomato.");
  assert.match(speechCalls[0].instructions, /dry opening/i);
  assert.equal(writes.length, 1);
  assert.equal(result.hero_reel.voiceover.format, "mp3");
});

test("video assembler invokes ffmpeg and skips failed renders without throwing", async () => {
  const logger = createLogger();
  const commands = [];
  const result = await runVideoAssembler(
    {
      brand: "brand_a",
      image_paths: ["X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\visuals\\concept_1.png"],
      voiceover_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\voiceovers\\concept_1.mp3",
      brand_name: "Zomato",
      concept_name: "Notification King"
    },
    "war",
    logger,
    {
      execSync: (file, args) => {
        commands.push({ file, args });
      }
    }
  );

  assert.equal(commands.length, 1);
  assert.equal(commands[0].file, "ffmpeg");
  assert.ok(commands[0].args.includes("-filter_complex_script"));
  assert.ok(commands[0].args.some((arg) => /notification_king_filter\.txt/.test(arg)));
  assert.equal(result.status, "generated");
  assert.equal(result.format, "mp4");

  const skipped = await runVideoAssembler(
    {
      brand: "brand_a",
      image_paths: ["X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\visuals\\concept_1.png"],
      voiceover_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\voiceovers\\concept_1.mp3",
      brand_name: "Zomato",
      concept_name: "Broken Render"
    },
    "war",
    logger,
    {
      execSync: () => {
        throw new Error("ffmpeg exploded");
      }
    }
  );

  assert.equal(skipped.status, "skipped");
  assert.ok(logger.events.some((event) => event.type === "error"));
});

test("video assembler retries without text overlay when the branded overlay render fails", async () => {
  const logger = createLogger();
  const commands = [];
  const result = await runVideoAssembler(
    {
      brand: "brand_a",
      image_paths: ["X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\visuals\\concept_1.png"],
      voiceover_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\voiceovers\\concept_1.mp3",
      brand_name: "Zomato",
      concept_name: "Overlay Fallback"
    },
    "war",
    logger,
    {
      execSync: (file, args) => {
        commands.push({ file, args });

        if (commands.length === 1) {
          throw new Error("Fontconfig error: Cannot load default config file");
        }
      }
    }
  );

  assert.equal(commands.length, 2);
  assert.ok(commands[0].args.some((arg) => /overlay_fallback_filter\.txt/.test(arg)));
  assert.ok(commands[1].args.some((arg) => /overlay_fallback_filter_fallback\.txt/.test(arg)));
  assert.equal(result.status, "generated");
});

test("video assembler builds a hero reel from multiple scene images", async () => {
  const logger = createLogger();
  const commands = [];
  const filterScripts = [];
  const result = await runVideoAssembler(
    {
      brand: "brand_a",
      brand_name: "Zomato",
      hero_reel: {
        reel_id: "hero_reel_1",
        concept_id: "concept_2",
        concept_name: "Late Fee Revenge",
        voiceover: {
          output_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\reel_voice\\hero_reel_1.mp3"
        },
        scenes: [
          {
            scene_id: "scene_1",
            duration_seconds: 5,
            transition: "smash cut",
            on_screen_text: "ETA keeps moving.",
            image: {
              output_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\reel_scenes\\hero_reel_1_scene_1.png"
            }
          },
          {
            scene_id: "scene_2",
            duration_seconds: 5,
            transition: "wipe left",
            on_screen_text: "Hunger does not wait.",
            image: {
              output_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\reel_scenes\\hero_reel_1_scene_2.png"
            }
          },
          {
            scene_id: "scene_3",
            duration_seconds: 5,
            transition: "hard cut",
            on_screen_text: "Switch to speed.",
            image: {
              output_path: "X:\\Projects\\Codex-hackathon\\outputs\\brand_a\\reel_scenes\\hero_reel_1_scene_3.png"
            }
          }
        ]
      }
    },
    "war",
    logger,
    {
      execSync: (file, args) => {
        commands.push({ file, args });
        const filterIndex = args.indexOf("-filter_complex_script");

        if (filterIndex >= 0 && args[filterIndex + 1]) {
          filterScripts.push(readFileSync(args[filterIndex + 1], "utf8"));
        }
      }
    }
  );

  assert.equal(commands.length, 1);
  assert.equal(commands[0].file, "ffmpeg");
  assert.ok(commands[0].args.includes("-loop"));
  assert.ok(commands[0].args.some((arg) => /hero_reel_1_filter\.txt/.test(arg)));
  assert.ok(filterScripts[0].includes(";\n"));
  assert.ok(filterScripts[0].includes(`fps=30,format=yuv420p,settb=AVTB`));
  assert.equal(filterScripts[0].includes("zoompan"), false);
  assert.equal(result.status, "generated");
  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.aspect_ratio, "9:16");
});
