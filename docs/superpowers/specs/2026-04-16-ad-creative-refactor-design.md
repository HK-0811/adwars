# AdWars Creative Refactor Design

Date: 2026-04-16
Status: Draft for user review
Scope: Refactor the creative pipeline so AdWars produces two Instagram feed posters and one hero reel per brand using separate creative agents for strategy, feed art direction, reel direction, and voice scripting.

## Goal

Replace the current concept-centric creative flow, where one concept object drives poster art, voiceover, and video assembly, with a production-style pipeline that separates:

- campaign strategy
- feed poster direction
- reel direction
- spoken voice script

The new system should make the output feel like real competitive advertising rather than a motion poster built from a single image and a literal reading of scene labels.

## Approved Product Decisions

- Deliver both feed and reel outputs as separate artifacts.
- Feed posters are optimized for Instagram feed at `1080x1350` (`4:5`).
- Reels are optimized for Instagram vertical video at `1080x1920` (`9:16`).
- Each brand produces:
  - `2` feed posters
  - `1` hero reel
- The two feed posters map one-to-one to the two strategic concepts for that brand.
- The hero reel is selected from one of those two strategic concepts and expands that concept into a shot-based execution.
- The hero reel is built from `3-4` distinct scene visuals, not from zooming a single poster.
- Voiceover must speak a clean narration script and must not read `Scene 1`, `Scene 2`, `Visual:`, or other production markup aloud.
- Implementation should use multiple parallel worker agents where practical.

## Current Problems

The current system couples too many responsibilities into one strategist concept:

- `war-strategist` produces both strategic concept data and a `video_script`.
- `visual-generator` produces one square still per concept.
- `voiceover-generator` reads the raw `video_script`.
- `video-assembler` converts one still plus one MP3 into a slideshow-style MP4.

This leads to three quality failures:

1. Feed posters and reels share the same creative input even though they need different composition rules.
2. Reels are assembled from one poster instead of from distinct shots.
3. Spoken narration is contaminated by scene-structure text meant for production rather than performance.

## Target Architecture

### Creative Layers

1. `war-strategist`
Purpose:
- Create campaign-level competitive concepts for both brands.

Output:
- `2` strategic concepts per brand
- Each concept includes only strategic fields needed across downstream lanes
- Each concept gets a stable `concept_id`

2. `feed-art-director`
Purpose:
- Turn each strategic concept into a feed-specific execution brief.

Output per poster:
- `poster_id`
- `concept_id`
- `format: 1080x1350`
- `platform: instagram_feed`
- `headline`
- `subhead`
- `layout_direction`
- `text_safe_zones`
- `visual_prompt`
- `mocking_angle`

3. `reel-director`
Purpose:
- Select one hero concept per brand and expand it into a multi-shot reel plan.

Output:
- `reel_id`
- `concept_id`
- `format: 1080x1920`
- `3-4` scenes
- Each scene includes:
  - `scene_id`
  - `duration_seconds`
  - `shot_purpose`
  - `camera_framing`
  - `visual_prompt`
  - `on_screen_text`
  - `transition`

4. `voice-scriptwriter`
Purpose:
- Convert the hero reel plan into spoken copy that is timing-aware and performance-ready.

Output:
- `narration_script`
- `performance_instructions`
- optional per-line timing cues or beat grouping if needed for TTS pacing

### Production Layers

5. `copywriter`
Purpose:
- Generate social copy for the two feed poster executions.

6. `visual-generator`
Purpose:
- Generate `1080x1350` feed poster images and `1080x1920` reel scene images from explicit asset briefs.

7. `voiceover-generator`
Purpose:
- Generate one hero reel voiceover per brand from `narration_script`, not from scene markup.

8. `video-assembler`
Purpose:
- Assemble one real hero reel per brand from `scene_images[]`, `narration audio`, overlays, timings, and transitions.

## Target Data Contract

Each brand result should move from loose top-level arrays to an explicit creative bundle.

```js
{
  brief,
  strategy: {
    concepts: [
      {
        concept_id,
        concept_name,
        hook,
        attack_angle,
        roast_target,
        cta,
        why_it_works
      }
    ]
  },
  feed_posters: [
    {
      poster_id,
      concept_id,
      concept_name,
      format: "1080x1350",
      platform: "instagram_feed",
      headline,
      subhead,
      layout_direction,
      text_safe_zones,
      mocking_angle,
      copy,
      image: {
        status,
        output_path,
        public_url,
        data_uri,
        format,
        width,
        height
      }
    }
  ],
  hero_reel: {
    reel_id,
    concept_id,
    concept_name,
    format: "1080x1920",
    scenes: [
      {
        scene_id,
        duration_seconds,
        shot_purpose,
        camera_framing,
        visual_prompt,
        on_screen_text,
        transition,
        image: {
          status,
          output_path,
          public_url,
          data_uri,
          format,
          width,
          height
        }
      }
    ],
    narration_script,
    performance_instructions,
    voiceover: {
      status,
      output_path,
      public_url,
      data_uri,
      format
    },
    video: {
      status,
      output_path,
      public_url,
      data_uri,
      format
    }
  }
}
```

## Compatibility Strategy

The refactor should not break the web app in one jump.

During migration, the pipeline should continue to expose compatibility fields derived from the new structure:

- `visuals[]`
- `videos[]`
- `voiceovers[]`

These compatibility fields are transitional only and should be generated from:

- `feed_posters[].image` for `visuals[]`
- `hero_reel.voiceover`
- `hero_reel.video`

`hero_reel.scenes[].image` should remain nested under `hero_reel` and should not be flattened into `visuals[]`, because the legacy UI treats `visuals[]` as poster-style assets rather than reel production frames.

This allows the server and UI to be migrated in stages while tests remain green.

## Pipeline Design

### Phase 1: Research

No change to:
- `brand-researcher`
- `competitor-finder`

### Phase 2: Strategy

`war-strategist` creates the campaign strategy only.

Per brand:
- `2` strategic concepts
- each concept receives a stable `concept_id`
- each concept feeds exactly one feed poster execution
- remove downstream production-specific responsibilities from the strategist output

### Phase 3: Creative Direction

Run in parallel after strategy:

- `feed-art-director` for Brand A
- `feed-art-director` for Brand B
- `reel-director` for Brand A
- `reel-director` for Brand B
- `voice-scriptwriter` for Brand A
- `voice-scriptwriter` for Brand B

Constraint:
- `voice-scriptwriter` depends on `reel-director`, so either:
  - run it after reel direction, or
  - keep it inside the reel-direction workstream as a second stage

Recommended execution:
- parallel by brand
- sequential within each brand's reel lane

### Phase 4: Asset Generation

Run in parallel:

- feed poster copy generation for both brands
- feed poster image generation for both brands
- reel scene image generation for both brands
- hero reel voiceover generation for both brands

### Phase 5: Reel Assembly

Run in parallel:

- hero reel assembly for Brand A
- hero reel assembly for Brand B

### Phase 6: Judge + Presentation

Judge should consume:
- feed poster executions
- hero reel outputs
- brand briefs

UI should render:
- `2` feed poster cards per brand
- `1` hero reel card per brand

## File and Module Changes

### New Agent Files

- `src/agents/feed-art-director.js`
- `src/agents/reel-director.js`
- `src/agents/voice-scriptwriter.js`

### Existing Files To Refactor

- `src/agents/war-strategist.js`
- `src/agents/copywriter.js`
- `src/agents/visual-generator.js`
- `src/agents/voiceover-generator.js`
- `src/agents/video-assembler.js`
- `src/pipeline.js`
- `src/server.js`
- `src/templates/app.html`

### Tests To Refactor

- `tests/agents.test.js`
- `tests/pipeline.test.js`
- `tests/server.test.js`

## Responsibilities By Module

### `war-strategist`

Must stop emitting:
- final poster directions
- spoken script
- production markup meant for TTS

Must start emitting:
- `concept_id`
- cleaner strategic concept contract

### `copywriter`

Must move to feed-first copy generation.

Recommended scope:
- generate copy for feed poster cards only
- keep reel spoken copy out of this agent

### `visual-generator`

Must become typed by asset role.

It should support:
- feed poster generation at `1080x1350`
- reel scene generation at `1080x1920`

It should no longer assume:
- one image per strategist concept
- square-only output

### `voiceover-generator`

Must consume:
- `narration_script`
- `performance_instructions`

It must not consume:
- raw scene breakdown text

### `video-assembler`

Must consume:
- `scene_images[]`
- `scene durations`
- `transitions`
- `on-screen text`
- `hero voiceover`

It must no longer consume:
- one poster image as the only visual source

## Frontend Design Impact

The UI currently assumes one concept card contains both:
- one still image
- one final video

That assumption must be removed.

New results rendering:

- `Brand A`
  - Feed Poster 1 card
  - Feed Poster 2 card
  - Hero Reel card
- `Brand B`
  - Feed Poster 1 card
  - Feed Poster 2 card
  - Hero Reel card

Image editor scope:
- editable only for feed posters
- not attached to hero reel cards in this phase

Copy tabs:
- remain on feed poster cards
- hero reel cards should instead emphasize:
  - reel concept name
  - narration excerpt
  - scene summary
  - playable video

## Error Handling

The refactor should improve isolation between creative lanes.

Required behavior:

- feed poster failures should not kill hero reel generation
- voiceover failure should not invalidate successfully generated feed posters
- one scene image failure should degrade or skip the hero reel only, not the full brand result
- compatibility fields should reflect partial success accurately

Per-lane failure strategy:

- `feed_posters[]`
  - each poster can fail independently
- `hero_reel.scenes[]`
  - scene failures should be visible per scene
- `hero_reel.voiceover`
  - failure should mark reel as incomplete
- `hero_reel.video`
  - failure should not erase upstream assets

## Output Persistence

Current persistence is inconsistent and not job-scoped.

Recommended target:

- continue current directory structure in the first pass to limit blast radius
- add consistent subfolders per asset type
- prefer stable IDs over index-based or concept-name-only naming

Example:

```text
outputs/
  brand_a/
    feed_posters/
      poster_<id>.png
    reel_scenes/
      reel_<id>_scene_<id>.png
    reel_voice/
      reel_<id>.mp3
    reels/
      reel_<id>.mp4
```

Job-scoped outputs are desirable, but that is not required in the first implementation pass unless it becomes necessary for correctness.

## Testing Strategy

### Contract Tests

Add tests for:
- strategist concept contract with `concept_id`
- feed art direction schema
- reel direction schema
- voice script schema

### Agent Tests

Add tests proving:
- `voice-scriptwriter` output is clean spoken copy
- `voiceover-generator` no longer speaks scene labels
- `visual-generator` can generate both poster and reel-scene assets
- `video-assembler` consumes multiple scene images

### Pipeline Tests

Add tests proving:
- joins happen by `concept_id`
- feed poster and reel lanes succeed/fail independently
- one hero reel is produced per brand
- two feed posters are produced per brand

### Server/UI Tests

Add tests proving:
- `/api/results` serializes nested poster and reel assets
- poster images still include `data_uri` for editing
- UI can render separate poster and reel cards

## Parallel Subagent Execution Plan

Implementation should use separate worker agents with disjoint ownership.

### Worker 1: Creative Contract

Owns:
- `src/agents/war-strategist.js`
- `src/agents/feed-art-director.js`
- `src/agents/reel-director.js`
- `src/agents/voice-scriptwriter.js`

### Worker 2: Generation + Assembly

Owns:
- `src/agents/copywriter.js`
- `src/agents/visual-generator.js`
- `src/agents/voiceover-generator.js`
- `src/agents/video-assembler.js`
- `src/pipeline.js`

### Worker 3: Server + UI

Owns:
- `src/server.js`
- `src/templates/app.html`

### Worker 4: Tests

Owns:
- `tests/agents.test.js`
- `tests/pipeline.test.js`
- `tests/server.test.js`

Integration sequencing:

1. tests introduce red contract expectations
2. creative contract lands
3. generation pipeline lands
4. server and UI consume the new structure
5. compatibility fields removed only after everything else is stable

## Out of Scope For This Refactor

- switching to an external true video-generation API
- replacing ffmpeg with a new rendering stack
- redesigning research agents
- changing the user's approved deliverable count
- solving job-scoped persistence unless required for correctness

## Open Constraints

- The implementation should preserve the current demo flow and SSE progress reporting.
- The system should remain resilient to partial asset generation failures.
- Existing image editing should continue to work for poster assets.

## Acceptance Criteria

The refactor is successful when:

- each brand produces exactly `2` feed posters at `1080x1350`
- each brand produces exactly `1` hero reel at `1080x1920`
- the hero reel is assembled from `3-4` distinct scene visuals
- TTS speaks clean narration instead of production labels
- feed posters and reels are represented separately in the API and UI
- partial failure in one lane does not collapse the other lane
- the updated tests cover the new contract and pass
