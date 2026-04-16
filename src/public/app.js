const ROUTES = {
  home: "/",
  competitors: "/competitors",
  battle: "/battle",
  results: "/results"
};

const STORAGE_KEY = "adwars.multi-page.state";
const PAGE = document.body.dataset.page || "home";
const STAGES = [
  { key: "researcher", agent: "brand-researcher", icon: "radar", label: "Research" },
  { key: "strategist", agent: "war-strategist", icon: "neurology", label: "Strategy" },
  { key: "copywriter", agent: "copywriter", icon: "edit_square", label: "Copy" },
  { key: "visuals", agent: "visual-generator", icon: "imagesmode", label: "Visuals" },
  { key: "voiceover", agent: "voiceover-generator", icon: "mic", label: "Voiceover" },
  { key: "video", agent: "video-assembler", icon: "movie", label: "Video" }
];
const AGENT_STAGE_ALIASES = new Map([
  ...STAGES.map((stage) => [stage.agent, stage.key]),
  ["feed-art-director", "visuals"],
  ["reel-director", "video"],
  ["voice-scriptwriter", "copywriter"]
]);

function createEmptyStageState() {
  return Object.fromEntries(
    STAGES.map((stage) => [
      stage.key,
      {
        percent: 0,
        message: "Standing by.",
        complete: false
      }
    ])
  );
}

function defaultStoredState() {
  return {
    brandUrl: "",
    brandABrief: null,
    competitors: [],
    selectedCompetitor: null,
    mode: "war",
    jobId: null,
    latestVerdict: null
  };
}

function loadStoredState() {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);

    if (!raw) {
      return defaultStoredState();
    }

    const parsed = JSON.parse(raw);

    return {
      ...defaultStoredState(),
      ...parsed
    };
  } catch (_error) {
    return defaultStoredState();
  }
}

const storedState = loadStoredState();
const runtimeState = {
  eventSource: null,
  sharedFeed: [],
  sharedMessage: "Awaiting the first strike...",
  progress: {
    brand_a: createEmptyStageState(),
    brand_b: createEmptyStageState()
  },
  results: null,
  resultsView: {
    activeBrand: "brandA",
    expandedCopyCardId: null
  },
  editor: {
    open: false,
    posterId: null
  }
};

function saveStoredState() {
  window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(storedState));
}

function resetBattleRuntime() {
  storedState.jobId = null;
  storedState.latestVerdict = null;
  runtimeState.sharedFeed = [];
  runtimeState.sharedMessage = "Awaiting the first strike...";
  runtimeState.progress.brand_a = createEmptyStageState();
  runtimeState.progress.brand_b = createEmptyStageState();
  runtimeState.results = null;
  saveStoredState();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeMode(mode) {
  return mode === "war" ? "war" : "professional";
}

function modeLabel(mode) {
  return normalizeMode(mode) === "war" ? "War" : "Professional";
}

function humanizeLabel(value) {
  return String(value ?? "")
    .split(/[_-]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function brandNameFromBrief(brief, fallback) {
  return brief?.brand_name || fallback;
}

function brandColors(brief) {
  const colors = Array.isArray(brief?.visual_identity?.primary_colors)
    ? brief.visual_identity.primary_colors.filter(Boolean)
    : [];

  return colors.length > 0 ? colors : ["#ff5357", "#ffdb3c", "#2a2a2a"];
}

function buildMap(entries, key) {
  return new Map(
    (Array.isArray(entries) ? entries : [])
      .filter((entry) => entry?.[key])
      .map((entry) => [entry[key], entry])
  );
}

function getAssetSource(asset) {
  if (!asset || typeof asset !== "object") {
    return null;
  }

  return asset.data_uri || asset.public_url || null;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "content-type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  if (!response.ok) {
    let payload = null;

    try {
      payload = await response.json();
    } catch (_error) {
      payload = null;
    }

    throw new Error(payload?.message || `Request failed with status ${response.status}.`);
  }

  return response.json();
}

function delay(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function redirectTo(route) {
  window.location.assign(route);
}

function closeEventSource() {
  if (runtimeState.eventSource) {
    runtimeState.eventSource.close();
    runtimeState.eventSource = null;
  }
}

function getBannerElements() {
  return {
    banner: document.getElementById("global-banner"),
    text: document.getElementById("global-banner-text"),
    meta: document.getElementById("global-banner-meta")
  };
}

function showBanner(message, meta = "", tone = "info") {
  const elements = getBannerElements();

  if (!elements.banner || !elements.text || !elements.meta) {
    return;
  }

  elements.banner.dataset.visible = "true";
  elements.banner.dataset.tone = tone;
  elements.text.textContent = message;
  elements.meta.textContent = meta;
}

function hideBanner() {
  const elements = getBannerElements();

  if (!elements.banner) {
    return;
  }

  elements.banner.dataset.visible = "false";
}

function setButtonBusy(button, busy, busyLabel) {
  if (!button) {
    return;
  }

  if (!button.dataset.defaultLabel) {
    button.dataset.defaultLabel = button.textContent || "";
  }

  button.disabled = busy;
  button.textContent = busy ? busyLabel : button.dataset.defaultLabel;
}

function setShellState(pageKey, { phase, context, mode } = {}) {
  const navItems = document.querySelectorAll(".tactical-nav-item");
  const phasePill = document.getElementById("topbar-phase-pill");
  const modePill = document.getElementById("topbar-mode-pill");
  const contextPill = document.getElementById("topbar-context-pill");

  navItems.forEach((item) => {
    item.classList.toggle("is-active", item.dataset.nav === pageKey);
  });

  if (phasePill) {
    phasePill.textContent = phase || "Phase 01: Command";
  }

  if (modePill) {
    modePill.textContent = mode || `${modeLabel(storedState.mode)} Doctrine`;
  }

  if (contextPill) {
    contextPill.textContent = context || "Awaiting Target";
  }
}

function formatEventTime(value) {
  if (!value) {
    return "LIVE";
  }

  const timestamp = new Date(value);

  if (Number.isNaN(timestamp.getTime())) {
    return "LIVE";
  }

  return timestamp.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function renderBrandCard(brief) {
  if (!brief) {
    return `
      <div class="empty-state">
        <div>
          <div class="eyebrow">No Brand Loaded</div>
          <p>Run research from the command page first.</p>
        </div>
      </div>
    `;
  }

  const products = Array.isArray(brief.key_products) ? brief.key_products.slice(0, 4) : [];
  const website = brief.website_url || brief.source_url || storedState.brandUrl || "";

  return `
    <div class="eyebrow">Challenger 01</div>
    <h3>${escapeHtml(brief.brand_name)}</h3>
    <p class="tagline">${escapeHtml(brief.tagline || "No tagline found.")}</p>
    <div class="chip-row">
      ${website ? `<span class="chip chip-url">${escapeHtml(website)}</span>` : ""}
      <span class="chip">${escapeHtml(brief.industry || "Industry pending")}</span>
      <span class="chip">${escapeHtml(brief.visual_identity?.mood || brief.brand_voice || "Mood pending")}</span>
    </div>
    <div class="color-strip">
      ${brandColors(brief)
        .map((color) => `<span class="color-swatch" style="background:${escapeHtml(color)};"></span>`)
        .join("")}
    </div>
    <div class="brand-meta">
      <div class="meta-row">
        <span class="meta-label">Audience</span>
        <span class="meta-value">${escapeHtml(brief.target_audience || "Unknown")}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">Brand Voice</span>
        <span class="meta-value">${escapeHtml(brief.brand_voice || "Unknown")}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">Core Products</span>
        <div class="chip-row">
          ${products.length > 0 ? products.map((product) => `<span class="chip">${escapeHtml(product)}</span>`).join("") : `<span class="chip">Product scan pending</span>`}
        </div>
      </div>
    </div>
  `;
}

function renderCompetitorCards() {
  const competitors = Array.isArray(storedState.competitors) ? storedState.competitors : [];

  if (competitors.length === 0) {
    return `
      <article class="competitor-card panel">
        <div class="eyebrow">Target Queue</div>
        <h3>No rivals loaded</h3>
        <p class="why">Go back to the command page and research a brand first.</p>
      </article>
    `;
  }

  return competitors
    .map((competitor, index) => {
      const isSelected =
        storedState.selectedCompetitor &&
        storedState.selectedCompetitor.url === competitor.url &&
        storedState.selectedCompetitor.name === competitor.name;

      return `
        <article class="competitor-card panel" data-selected="${isSelected}">
          <div class="eyebrow">Target ${index + 1}</div>
          <h3>${escapeHtml(competitor.name)}</h3>
          <p class="why">${escapeHtml(competitor.why || "Competitive rationale pending.")}</p>
          <div class="chip-row">
            <span class="chip chip-url">${escapeHtml(competitor.url || "URL pending")}</span>
            <button class="button button-ghost select-competitor" data-index="${index}" type="button">
              ${isSelected ? "Target Locked" : "Select Target"}
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderStages(stageState) {
  return STAGES.map((stage) => {
    const item = stageState?.[stage.key] || {
      percent: 0,
      message: "Standing by.",
      complete: false
    };
    const percent = Math.max(0, Math.min(100, Number(item.percent) || 0));
    const status = item.complete ? "Complete" : percent > 0 ? "In Progress" : "Standing By";

    return `
      <div class="stage-item">
        <div class="stage-head">
          <div class="stage-title">
            <span class="material-symbols-outlined" aria-hidden="true">${escapeHtml(stage.icon)}</span>
            <strong>${escapeHtml(stage.label)}</strong>
          </div>
          <span>${percent}%</span>
        </div>
        <div class="tiny">${status}</div>
        <div class="progress-bar"><span style="width:${percent}%"></span></div>
        <div class="stage-message">${escapeHtml(item.message || "Standing by.")}</div>
      </div>
    `;
  }).join("");
}

function renderFeed(events) {
  const recent = (Array.isArray(events) ? events : []).slice(0, 10);

  if (recent.length === 0) {
    return `<div class="feed-item"><div class="feed-message">No live events yet. Command feed is standing by.</div></div>`;
  }

  return recent
    .map(
      (event) => `
        <div class="feed-item">
          <div class="feed-head">
            <span>${escapeHtml(humanizeLabel(event.agent || "shared"))}</span>
            <span class="tiny">${escapeHtml(`${humanizeLabel(event.brand || "shared")} / ${formatEventTime(event.timestamp)}`)}</span>
          </div>
          <div class="feed-message">${escapeHtml(event.message || "")}</div>
        </div>
      `
    )
    .join("");
}

function formatInstagram(copy) {
  if (!copy?.instagram) {
    return "Copy pending.";
  }

  const hashtags = Array.isArray(copy.instagram.hashtags) ? copy.instagram.hashtags.join(" ") : "";

  return [copy.instagram.caption, hashtags].filter(Boolean).join("\n\n");
}

function formatFacebook(copy) {
  if (!copy?.facebook) {
    return "Copy pending.";
  }

  return [
    `Headline: ${copy.facebook.headline || ""}`,
    `Primary text: ${copy.facebook.primary_text || ""}`,
    `Description: ${copy.facebook.description || ""}`
  ].join("\n\n");
}

function formatStory(copy) {
  if (!copy?.story) {
    return "Copy pending.";
  }

  return [
    `Text overlay: ${copy.story.text_overlay || ""}`,
    `CTA: ${copy.story.cta_text || ""}`
  ].join("\n\n");
}

function formatTwitter(copy) {
  return copy?.twitter || "Copy pending.";
}

function getCopyPlatforms(copy) {
  return [
    { key: "instagram", label: "Instagram", value: formatInstagram(copy) },
    { key: "facebook", label: "Facebook", value: formatFacebook(copy) },
    { key: "story", label: "Story", value: formatStory(copy) },
    { key: "twitter", label: "Twitter / X", value: formatTwitter(copy) }
  ];
}

function buildLegacyFeedPosters(brandResult) {
  const concepts = Array.isArray(brandResult?.strategy?.concepts)
    ? brandResult.strategy.concepts.slice(0, 2)
    : [];
  const copyMap = buildMap(brandResult?.copy, "concept_name");
  const visualMap = buildMap(brandResult?.visuals, "concept_name");

  return concepts.map((concept, index) => {
    const conceptName = concept?.concept_name || `Concept ${index + 1}`;
    const copy = copyMap.get(conceptName) ?? null;

    return {
      poster_id: concept?.concept_id ? `${concept.concept_id}-poster` : `poster-${index + 1}`,
      concept_id: concept?.concept_id ?? `concept-${index + 1}`,
      concept_name: conceptName,
      format: "1080x1350",
      platform: "instagram_feed",
      headline: copy?.facebook?.headline ?? copy?.story?.text_overlay ?? concept?.hook ?? conceptName,
      subhead: copy?.facebook?.description ?? concept?.cta ?? "",
      layout_direction: concept?.visual_direction ?? brandResult?.brief?.visual_identity?.style ?? "",
      mocking_angle: concept?.attack_angle ?? "",
      copy,
      image: visualMap.get(conceptName) ?? null
    };
  });
}

function buildLegacyHeroReel(brandResult) {
  const concepts = Array.isArray(brandResult?.strategy?.concepts) ? brandResult.strategy.concepts : [];
  const concept = concepts[0] ?? null;
  const preferredVideo = Array.isArray(brandResult?.videos) ? brandResult.videos[0] : null;
  const preferredVoiceover = Array.isArray(brandResult?.voiceovers) ? brandResult.voiceovers[0] : null;

  if (!concept && !preferredVideo && !preferredVoiceover) {
    return null;
  }

  return {
    reel_id: concept?.concept_id ? `${concept.concept_id}-reel` : "hero-reel",
    concept_id: concept?.concept_id ?? null,
    concept_name: concept?.concept_name ?? "Hero Reel",
    format: "1080x1920",
    scenes: [],
    narration_script: typeof concept?.video_script === "string" ? concept.video_script : concept?.hook ?? "",
    performance_instructions: "",
    voiceover: preferredVoiceover,
    video: preferredVideo
  };
}

function getBrandCreativeBundle(brandResult) {
  return {
    feedPosters:
      Array.isArray(brandResult?.feed_posters) && brandResult.feed_posters.length > 0
        ? brandResult.feed_posters
        : buildLegacyFeedPosters(brandResult),
    heroReel: brandResult?.hero_reel ?? buildLegacyHeroReel(brandResult)
  };
}

function buildCopyPanels(cardId, copy) {
  const platforms = getCopyPlatforms(copy);
  const isExpanded = runtimeState.resultsView.expandedCopyCardId === cardId;

  return `
    <div class="action-row">
      <button class="button button-ghost toggle-copy" data-card-id="${escapeHtml(cardId)}" type="button">
        ${isExpanded ? "Hide Copy Library" : "Open Copy Library"}
      </button>
    </div>
    <div class="copy-stack" data-card-id="${escapeHtml(cardId)}" ${isExpanded ? "" : "hidden"}>
      <div class="tab-row">
        ${platforms
          .map(
            (platform, index) => `
              <button
                class="tab-button"
                data-card-id="${escapeHtml(cardId)}"
                data-platform="${escapeHtml(platform.key)}"
                data-active="${index === 0 ? "true" : "false"}"
                type="button"
              >
                ${escapeHtml(platform.label)}
              </button>
            `
          )
          .join("")}
      </div>
      ${platforms
        .map(
          (platform, index) => `
            <div class="copy-pane" data-card-id="${escapeHtml(cardId)}" data-platform="${escapeHtml(platform.key)}" ${index === 0 ? "" : "hidden"}>
              <div class="copy-pane-head">
                <strong>Payload / ${escapeHtml(platform.label)}</strong>
                <button class="button button-ghost copy-button" type="button">Copy Text</button>
              </div>
              <pre class="copy-content">${escapeHtml(platform.value)}</pre>
            </div>
          `
        )
        .join("")}
    </div>
  `;
}

function buildFeedPosterCards(brandResult, brandKey) {
  const { feedPosters } = getBrandCreativeBundle(brandResult);
  const conceptById = buildMap(brandResult?.strategy?.concepts, "concept_id");
  const conceptByName = buildMap(brandResult?.strategy?.concepts, "concept_name");
  const copyMap = buildMap(brandResult?.copy, "concept_name");

  if (feedPosters.length === 0) {
    return `
      <article class="asset-card">
        <div class="asset-title">
          <h4>Feed Posters Pending</h4>
          <p>The 4:5 poster lane will populate once the visual assets finish rendering.</p>
        </div>
      </article>
    `;
  }

  return feedPosters
    .map((poster, index) => {
      const cardId = `${brandKey}::${poster?.poster_id ?? index}`;
      const isCopyOpen = runtimeState.resultsView.expandedCopyCardId === cardId;
      const concept =
        conceptById.get(poster?.concept_id) ??
        conceptByName.get(poster?.concept_name) ??
        null;
      const copy = poster?.copy ?? copyMap.get(poster?.concept_name) ?? null;
      const imageSource = getAssetSource(poster?.image);

      return `
        <article class="asset-card${isCopyOpen ? " is-copy-open" : ""}" data-poster-id="${escapeHtml(cardId)}">
          <div class="asset-card-head">
            <div class="asset-title">
              <div class="eyebrow">Feed Poster ${index + 1}</div>
              <h4 data-poster-title="true">${escapeHtml(poster?.headline || poster?.concept_name || `Poster ${index + 1}`)}</h4>
              <p>${escapeHtml(poster?.subhead || concept?.hook || "Poster execution ready for deployment.")}</p>
            </div>
            <span class="badge">${escapeHtml(poster?.format || "1080x1350")}</span>
          </div>
          ${
            imageSource
              ? `
                <button class="concept-image-button edit-poster" data-poster-id="${escapeHtml(cardId)}" type="button">
                  <img
                    class="poster-image"
                    src="${escapeHtml(imageSource)}"
                    data-image-base64="${escapeHtml(imageSource)}"
                    alt="${escapeHtml(poster?.concept_name || `Poster ${index + 1}`)} feed poster"
                  >
                </button>
              `
              : `<div class="media-placeholder">Feed poster pending or failed.</div>`
          }
          <div class="chip-row">
            <span class="chip">${escapeHtml(poster?.mocking_angle || concept?.attack_angle || "Attack angle pending")}</span>
            <span class="chip">${escapeHtml(poster?.layout_direction || "Layout pass pending")}</span>
            <span class="chip">${escapeHtml(concept?.cta || "CTA pending")}</span>
            ${
              imageSource
                ? `<button class="button button-ghost edit-poster" data-poster-id="${escapeHtml(cardId)}" type="button">Refine Poster</button>`
                : ""
            }
          </div>
          ${buildCopyPanels(cardId, copy)}
          <details>
            <summary>Strategic Angle</summary>
            <p>${escapeHtml(concept?.why_it_works || poster?.mocking_angle || "Strategic rationale unavailable.")}</p>
          </details>
        </article>
      `;
    })
    .join("");
}

function buildSceneCards(heroReel) {
  const scenes = Array.isArray(heroReel?.scenes) ? heroReel.scenes : [];

  if (scenes.length === 0) {
    return `<div class="media-placeholder">Scene frames will appear here once the reel assets are ready.</div>`;
  }

  return `
    <div class="scene-grid">
      ${scenes
        .map((scene, index) => {
          const sceneSource = getAssetSource(scene?.image);

          return `
            <article class="scene-card">
              ${
                sceneSource
                  ? `<img class="scene-thumb" src="${escapeHtml(sceneSource)}" alt="${escapeHtml(scene?.shot_purpose || `Scene ${index + 1}`)}">`
                  : `<div class="media-placeholder">Scene ${index + 1} pending.</div>`
              }
              <div class="tiny">Shot ${index + 1}${scene?.duration_seconds ? ` / ${escapeHtml(scene.duration_seconds)}s` : ""}</div>
              <strong>${escapeHtml(scene?.shot_purpose || scene?.camera_framing || `Scene ${index + 1}`)}</strong>
              <p class="scene-copy">${escapeHtml(scene?.voiceover_line || scene?.on_screen_text || scene?.transition || "Scene brief pending.")}</p>
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

function buildHeroReelCard(brandResult) {
  const { heroReel } = getBrandCreativeBundle(brandResult);
  const conceptById = buildMap(brandResult?.strategy?.concepts, "concept_id");
  const conceptByName = buildMap(brandResult?.strategy?.concepts, "concept_name");

  if (!heroReel) {
    return `
      <article class="asset-card">
        <div class="asset-card-head">
          <div class="asset-title">
            <div class="eyebrow">Hero Reel</div>
            <h4>Reel Pending</h4>
            <p>No motion payload has landed yet.</p>
          </div>
          <span class="badge">1080x1920</span>
        </div>
        <div class="video-placeholder">Hero reel pending or skipped.</div>
      </article>
    `;
  }

  const concept =
    conceptById.get(heroReel?.concept_id) ??
    conceptByName.get(heroReel?.concept_name) ??
    null;
  const videoSource = getAssetSource(heroReel?.video);
  const voiceSource = getAssetSource(heroReel?.voiceover);
  const sceneCount = Array.isArray(heroReel?.scenes) ? heroReel.scenes.length : 0;

  return `
    <article class="asset-card reel-focus-card">
      <div class="asset-card-head">
        <div class="asset-title">
          <div class="eyebrow">Hero Reel</div>
          <h4>${escapeHtml(heroReel?.concept_name || concept?.concept_name || "Primary attack film")}</h4>
          <p>${escapeHtml(concept?.hook || heroReel?.performance_instructions || "Hero reel selected for motion deployment.")}</p>
        </div>
        <span class="badge">${escapeHtml(heroReel?.format || "1080x1920")}</span>
      </div>
      ${
        videoSource
          ? `
            <video class="video-player" src="${escapeHtml(videoSource)}" controls playsinline preload="metadata"></video>
          `
          : `<div class="video-placeholder">Hero reel pending or skipped.</div>`
      }
      <div class="chip-row">
        <span class="chip">${escapeHtml(sceneCount ? `${sceneCount} scenes` : "Scenes pending")}</span>
        <span class="chip">${escapeHtml(concept?.attack_angle || "Strategic angle pending")}</span>
        <span class="chip">${escapeHtml(concept?.cta || "CTA pending")}</span>
      </div>
      <div class="results-lanes">
        <details>
          <summary>Voice Script</summary>
          <p>${escapeHtml(heroReel?.narration_script || "Narration pending.")}</p>
        </details>
        ${
          heroReel?.performance_instructions
            ? `
              <details>
                <summary>Direction Notes</summary>
                <p>${escapeHtml(heroReel.performance_instructions)}</p>
              </details>
            `
            : ""
        }
        ${
          voiceSource
            ? `
              <details>
                <summary>Audio Preview</summary>
                <audio class="audio-player" controls src="${escapeHtml(voiceSource)}"></audio>
              </details>
            `
            : ""
        }
        <details>
          <summary>Shot Breakdown</summary>
          ${buildSceneCards(heroReel)}
        </details>
      </div>
    </article>
  `;
}

function renderResultsTabs(results) {
  const container = document.getElementById("results-brand-tabs");

  if (!container || !results) {
    return;
  }

  const tabs = [
    {
      key: "brandA",
      label: results.brandA?.brief?.brand_name || "Brand A"
    },
    {
      key: "brandB",
      label: results.brandB?.brief?.brand_name || "Brand B"
    }
  ];

  container.innerHTML = tabs
    .map(
      (tab) => `
        <button
          class="results-brand-tab"
          data-brand-tab="${escapeHtml(tab.key)}"
          data-active="${runtimeState.resultsView.activeBrand === tab.key ? "true" : "false"}"
          type="button"
        >
          ${escapeHtml(tab.label)}
        </button>
      `
    )
    .join("");
}

function renderResultsBrand(container, title, brandKey, brandResult, opponentResult) {
  if (!container) {
    return;
  }

  if (!brandResult?.brief) {
    container.innerHTML = `
      <div class="empty-state">
        <div>
          <div class="eyebrow">${escapeHtml(title)}</div>
          <p>Results not deployed yet.</p>
        </div>
      </div>
    `;
    return;
  }

  const { feedPosters, heroReel } = getBrandCreativeBundle(brandResult);
  const copyCount = Array.isArray(brandResult?.copy) ? brandResult.copy.length : feedPosters.length;
  const reelSceneCount = Array.isArray(heroReel?.scenes) ? heroReel.scenes.length : 0;

  container.innerHTML = `
    <div class="brand-headline">
      <div>
        <div class="eyebrow">${escapeHtml(title)}</div>
        <h3>${escapeHtml(brandResult.brief.brand_name)}</h3>
        <p class="brand-subtitle">
          ${escapeHtml(brandResult.brief.tagline || "")}
          ${brandResult.brief.brand_name && opponentResult?.brief?.brand_name ? ` / VS ${escapeHtml(opponentResult.brief.brand_name)}` : ""}
        </p>
      </div>
      <div class="chip-row">
        <span class="chip">${escapeHtml(brandResult.brief.industry || "Industry")}</span>
        <span class="chip">${escapeHtml(brandResult.brief.visual_identity?.mood || "Mood")}</span>
      </div>
    </div>
    <div class="color-strip">
      ${brandColors(brandResult.brief)
        .map((color) => `<span class="color-swatch" style="background:${escapeHtml(color)};"></span>`)
        .join("")}
    </div>
    <div class="results-summary-strip">
      <article class="results-summary-card">
        <div class="eyebrow">Poster Count</div>
        <strong>${escapeHtml(String(feedPosters.length || 0))}</strong>
        <p>Feed executions ready for 4:5 placement and poster review.</p>
      </article>
      <article class="results-summary-card">
        <div class="eyebrow">Hero Reel</div>
        <strong>${escapeHtml(reelSceneCount ? `${reelSceneCount} shots` : "Pending")}</strong>
        <p>Short-form motion cut with voiceover, scene frames, and playback.</p>
      </article>
      <article class="results-summary-card">
        <div class="eyebrow">Copy Library</div>
        <strong>${escapeHtml(String(copyCount || 0))}</strong>
        <p>Platform copy stays hidden until you open a selected poster.</p>
      </article>
    </div>
    <div class="results-showcase">
      <section class="results-lane reel-focus-lane">
        <div class="lane-head">
          <div class="lane-title">
            <h4>Hero Reel</h4>
            <p>Primary motion cut with narration, audio preview, and scene breakdown in one focused review block.</p>
          </div>
          <span class="chip">9:16 Reel</span>
        </div>
        ${buildHeroReelCard(brandResult)}
      </section>
      <section class="results-lane poster-arsenal-lane">
        <div class="lane-head">
          <div class="lane-title">
            <h4>Feed Posters</h4>
            <p>Compact poster review with on-demand copy drawers so the page stays readable.</p>
          </div>
          <span class="chip">2 x 4:5</span>
        </div>
        <div class="poster-grid">
          ${buildFeedPosterCards(brandResult, brandKey)}
        </div>
      </section>
    </div>
  `;
}

function renderVerdict(verdict) {
  const container = document.getElementById("verdict-card");

  if (!container) {
    return;
  }

  if (!verdict) {
    container.innerHTML = `
      <h3>Deployment analysis pending.</h3>
      <p>Once both sides are ready, the system will score creativity, effectiveness, and brand fit to pick a winner.</p>
    `;
    return;
  }

  container.innerHTML = `
    <h3>Winner: ${escapeHtml(verdict.winner || "Undecided")}</h3>
    <p>${escapeHtml(verdict.reasoning || "No reasoning returned.")}</p>
  `;
}

function toggleCopyTab(button) {
  const cardId = button.dataset.cardId;
  const platform = button.dataset.platform;

  document.querySelectorAll(`.tab-button[data-card-id="${cardId}"]`).forEach((item) => {
    item.dataset.active = item === button ? "true" : "false";
  });

  document.querySelectorAll(`.copy-pane[data-card-id="${cardId}"]`).forEach((pane) => {
    pane.hidden = pane.dataset.platform !== platform;
  });
}

async function copyPaneContent(button) {
  const pane = button.closest(".copy-pane");
  const content = pane?.querySelector(".copy-content")?.textContent || "";

  if (!content) {
    return;
  }

  try {
    await navigator.clipboard.writeText(content);
    showBanner("Copied to clipboard.", "Use it in your socials or slide deck.", "success");
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Clipboard access failed.", "Try again.", "error");
  }
}

function openEditor(posterId) {
  const modal = document.getElementById("image-editor-modal");
  const previewImage = document.getElementById("editor-preview-image");
  const title = document.getElementById("editor-title");
  const instruction = document.getElementById("image-edit-instruction");
  const image = document.querySelector(`[data-poster-id="${posterId}"] img[data-image-base64]`);
  const label = document.querySelector(`[data-poster-id="${posterId}"] [data-poster-title="true"]`);
  const base64 = image?.dataset.imageBase64 || image?.getAttribute("src");

  if (!modal || !previewImage || !title || !instruction || !base64 || !image) {
    showBanner("This feed poster has no editable image yet.", "Wait for poster generation to finish.", "error");
    return;
  }

  runtimeState.editor.open = true;
  runtimeState.editor.posterId = posterId;
  modal.dataset.open = "true";
  modal.setAttribute("aria-hidden", "false");
  previewImage.src = image.src;
  title.textContent = label?.textContent || "Refining selected feed poster";
  instruction.value = "";
}

function closeEditor() {
  const modal = document.getElementById("image-editor-modal");
  const instruction = document.getElementById("image-edit-instruction");

  runtimeState.editor.open = false;
  runtimeState.editor.posterId = null;

  if (modal) {
    modal.dataset.open = "false";
    modal.setAttribute("aria-hidden", "true");
  }

  if (instruction) {
    instruction.value = "";
  }
}

function updateEditedPosterSource(posterId, nextSource) {
  const [brandKey, posterRef] = String(posterId || "").split("::");
  const resultKey = brandKey === "brandA" ? "brandA" : brandKey === "brandB" ? "brandB" : null;
  const brandResult = resultKey ? runtimeState.results?.[resultKey] : null;
  const posters = Array.isArray(brandResult?.feed_posters) ? brandResult.feed_posters : [];
  const poster =
    posters.find((entry, index) => String(entry?.poster_id ?? index) === posterRef) ?? null;

  if (!poster) {
    return;
  }

  poster.image = {
    ...(poster.image || {}),
    data_uri: nextSource,
    public_url: null
  };
}

async function applyImageEdit() {
  const button = document.getElementById("edit-image-button");
  const input = document.getElementById("image-edit-instruction");
  const posterId = runtimeState.editor.posterId;
  const image = posterId
    ? document.querySelector(`[data-poster-id="${posterId}"] img[data-image-base64]`)
    : null;
  const imageBase64 = image?.dataset.imageBase64 || image?.getAttribute("src");
  const instruction = input?.value.trim() || "";

  if (!posterId || !imageBase64) {
    showBanner("Pick an image first.", "The editor needs a source asset.", "error");
    return;
  }

  if (!instruction) {
    showBanner("Write an edit instruction first.", "The editor needs creative direction.", "error");
    return;
  }

  setButtonBusy(button, true, "Editing...");

  try {
    const result = await fetchJson("/api/edit-image", {
      method: "POST",
      body: JSON.stringify({
        image_base64: imageBase64,
        instruction
      })
    });
    const nextSource = result.data_uri || `data:image/png;base64,${result.image_base64}`;
    const previewImage = document.getElementById("editor-preview-image");

    image.src = nextSource;
    image.dataset.imageBase64 = nextSource;

    if (previewImage) {
      previewImage.src = nextSource;
    }

    updateEditedPosterSource(posterId, nextSource);
    showBanner("Poster updated.", "The feed poster now reflects your art direction.", "success");
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Image edit failed.", "Image edit failed.", "error");
  } finally {
    setButtonBusy(button, false, "");
  }
}

function attachResultsDelegation() {
  document.addEventListener("click", (event) => {
    const brandTab = event.target.closest(".results-brand-tab");
    const tabButton = event.target.closest(".tab-button");
    const copyButton = event.target.closest(".copy-button");
    const toggleCopyButton = event.target.closest(".toggle-copy");
    const editButton = event.target.closest(".edit-poster");

    if (brandTab?.dataset.brandTab) {
      runtimeState.resultsView.activeBrand = brandTab.dataset.brandTab === "brandB" ? "brandB" : "brandA";
      runtimeState.resultsView.expandedCopyCardId = null;
      renderResultsPage();
      return;
    }

    if (tabButton) {
      toggleCopyTab(tabButton);
      return;
    }

    if (copyButton) {
      void copyPaneContent(copyButton);
      return;
    }

    if (toggleCopyButton?.dataset.cardId) {
      runtimeState.resultsView.expandedCopyCardId =
        runtimeState.resultsView.expandedCopyCardId === toggleCopyButton.dataset.cardId
          ? null
          : toggleCopyButton.dataset.cardId;
      renderResultsPage();
      return;
    }

    if (editButton?.dataset.posterId) {
      openEditor(editButton.dataset.posterId);
    }
  });
}

function renderCompetitorsPage() {
  const brandCard = document.getElementById("brand-a-card");
  const competitorList = document.getElementById("competitor-list");
  const brandChip = document.getElementById("brand-a-name-chip");
  const modeChip = document.getElementById("selected-mode-chip");
  const selectedTarget = storedState.selectedCompetitor?.name || "No target selected";

  if (brandCard) {
    brandCard.innerHTML = renderBrandCard(storedState.brandABrief);
  }

  if (competitorList) {
    competitorList.innerHTML = renderCompetitorCards();
  }

  if (brandChip) {
    brandChip.textContent = brandNameFromBrief(storedState.brandABrief, "Brand A");
  }

  if (modeChip) {
    modeChip.textContent = `Doctrine: ${modeLabel(storedState.mode)}`;
  }

  setShellState("competitors", {
    phase: "Phase 02: Rival Lock",
    mode: `${modeLabel(storedState.mode)} Doctrine`,
    context: selectedTarget
  });
}

async function handleResearch() {
  const input = document.getElementById("brand-url");
  const button = document.getElementById("find-competitors-button");
  const url = input?.value.trim() || "";

  if (!url) {
    showBanner("Paste a brand URL first.", "Command is waiting for a target.", "error");
    return;
  }

  setButtonBusy(button, true, "Researching...");
  showBanner("Researching the brand and finding rivals...", url, "info");

  try {
    const brief = await fetchJson("/api/research", {
      method: "POST",
      body: JSON.stringify({
        url,
        mode: "war",
        brand: "brand_a"
      })
    });
    const shortlist = await fetchJson("/api/competitors", {
      method: "POST",
      body: JSON.stringify({
        brief,
        brand: "brand_a",
        mode: "war"
      })
    });

    storedState.brandUrl = url;
    storedState.brandABrief = brief;
    storedState.competitors = Array.isArray(shortlist.competitors) ? shortlist.competitors : [];
    storedState.selectedCompetitor = storedState.competitors[0] || null;
    storedState.mode = "war";
    storedState.jobId = null;
    storedState.latestVerdict = null;
    saveStoredState();

    redirectTo(ROUTES.competitors);
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Research failed.", "Research route failed.", "error");
  } finally {
    setButtonBusy(button, false, "");
  }
}

function selectCompetitor(index) {
  const competitor = storedState.competitors[index];

  if (!competitor) {
    return;
  }

  storedState.selectedCompetitor = competitor;
  saveStoredState();
  renderCompetitorsPage();
  showBanner("Target locked.", competitor.name, "success");
}

async function startBattle(mode) {
  const warButton = document.getElementById("launch-war-button");
  const professionalButton = document.getElementById("launch-professional-button");

  if (!storedState.brandUrl || !storedState.selectedCompetitor?.url) {
    showBanner("Choose a competitor first.", "The battle cannot start without a rival.", "error");
    return;
  }

  storedState.mode = normalizeMode(mode);
  storedState.latestVerdict = null;
  saveStoredState();

  setButtonBusy(warButton, mode === "war", "Launching...");
  setButtonBusy(professionalButton, mode === "professional", "Launching...");

  try {
    const payload = await fetchJson("/api/battle", {
      method: "POST",
      body: JSON.stringify({
        brand_a_url: storedState.brandUrl,
        brand_b_url: storedState.selectedCompetitor.url,
        mode: storedState.mode
      })
    });

    storedState.jobId = payload.jobId;
    saveStoredState();
    redirectTo(ROUTES.battle);
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Battle failed.", "Battle route failed.", "error");
    setButtonBusy(warButton, false, "");
    setButtonBusy(professionalButton, false, "");
  }
}

function renderBattlePage() {
  const brandAStages = document.getElementById("brand-a-stages");
  const brandBStages = document.getElementById("brand-b-stages");
  const sharedFeed = document.getElementById("shared-feed");
  const callout = document.getElementById("war-room-callout");
  const jobChip = document.getElementById("job-chip");
  const modeChip = document.getElementById("live-mode-chip");
  const brandATitle = document.getElementById("live-brand-a-name");
  const brandBTitle = document.getElementById("live-brand-b-name");

  if (brandAStages) {
    brandAStages.innerHTML = renderStages(runtimeState.progress.brand_a);
  }

  if (brandBStages) {
    brandBStages.innerHTML = renderStages(runtimeState.progress.brand_b);
  }

  if (sharedFeed) {
    sharedFeed.innerHTML = renderFeed(runtimeState.sharedFeed);
  }

  if (callout) {
    callout.textContent = runtimeState.sharedMessage;
  }

  if (jobChip) {
    jobChip.textContent = storedState.jobId ? `Operation ${storedState.jobId.slice(0, 8)}` : "Operation pending";
  }

  if (modeChip) {
    modeChip.textContent = `Doctrine: ${modeLabel(storedState.mode)}`;
  }

  if (brandATitle) {
    brandATitle.textContent = brandNameFromBrief(storedState.brandABrief, "Brand A");
  }

  if (brandBTitle) {
    brandBTitle.textContent = storedState.selectedCompetitor?.name || "Brand B";
  }

  setShellState("battle", {
    phase: "Phase 03: Battle Telemetry",
    mode: `${modeLabel(storedState.mode)} Doctrine`,
    context: storedState.jobId ? `Operation ${storedState.jobId.slice(0, 8)}` : "Awaiting Target"
  });
}

function handleProgressEvent(event) {
  if (event.brand === "shared") {
    runtimeState.sharedMessage = event.message || runtimeState.sharedMessage;
    runtimeState.sharedFeed.unshift({
      agent: event.agent,
      brand: event.brand,
      message: event.message,
      timestamp: event.timestamp
    });
    runtimeState.sharedFeed = runtimeState.sharedFeed.slice(0, 12);
  }

  if (event.brand === "brand_a" || event.brand === "brand_b") {
    const stageKey = AGENT_STAGE_ALIASES.get(event.agent);

    if (stageKey) {
      runtimeState.progress[event.brand][stageKey] = {
        percent: event.type === "complete" ? 100 : Number(event.percent) || runtimeState.progress[event.brand][stageKey].percent,
        message: event.message || runtimeState.progress[event.brand][stageKey].message,
        complete: event.type === "complete"
      };
    }
  }

  if (event.type === "error") {
    showBanner(event.message || "Battle failed.", `Agent: ${event.agent || "unknown"}`, "error");
  }

  renderBattlePage();

  if (event.agent === "pipeline" && event.type === "complete") {
    closeEventSource();
    showBanner("Campaign payload ready.", "Redirecting to deployment analysis...", "success");
    window.setTimeout(() => {
      redirectTo(ROUTES.results);
    }, 900);
  }
}

function openProgressStream(jobId) {
  if (typeof window.EventSource === "undefined") {
    showBanner("EventSource is not supported in this browser.", "Live battle stream unavailable.", "error");
    return;
  }

  closeEventSource();
  runtimeState.eventSource = new EventSource(`/api/progress/${jobId}`);
  runtimeState.eventSource.onmessage = (messageEvent) => {
    try {
      handleProgressEvent(JSON.parse(messageEvent.data));
    } catch (error) {
      console.error("Failed to parse progress event.", error);
    }
  };
  runtimeState.eventSource.onerror = () => {
    showBanner("The live progress stream disconnected.", "You can still continue to the results page once the job finishes.", "error");
  };
}

async function loadResultsWithRetry(jobId, attempts = 8) {
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchJson(`/api/results/${jobId}`);
    } catch (error) {
      lastError = error;
      await delay(900);
    }
  }

  throw lastError || new Error("Results were not ready in time.");
}

function renderResultsPage() {
  if (!runtimeState.results) {
    return;
  }

  const results = runtimeState.results;
  const resultsBrandA = document.getElementById("results-brand-a");
  const resultsBrandB = document.getElementById("results-brand-b");
  const verdict = storedState.latestVerdict || results.winner || null;
  const activeBrandResult = runtimeState.resultsView.activeBrand === "brandB" ? results.brandB : results.brandA;
  const activeBrandName = brandNameFromBrief(activeBrandResult?.brief, "Campaign Payload");

  renderResultsTabs(results);
  renderResultsBrand(resultsBrandA, "Brand A", "brandA", results.brandA, results.brandB);
  renderResultsBrand(resultsBrandB, "Brand B", "brandB", results.brandB, results.brandA);
  if (resultsBrandA) {
    resultsBrandA.hidden = runtimeState.resultsView.activeBrand !== "brandA";
  }
  if (resultsBrandB) {
    resultsBrandB.hidden = runtimeState.resultsView.activeBrand !== "brandB";
  }
  renderVerdict(verdict);

  setShellState("results", {
    phase: "Phase 04: Campaign Payload",
    mode: `${modeLabel(storedState.mode)} Doctrine`,
    context: activeBrandName
  });
}

async function runJudge() {
  const button = document.getElementById("judge-battle-button");

  if (!runtimeState.results?.brandA || !runtimeState.results?.brandB) {
    showBanner("Run a battle first.", "There is nothing to judge yet.", "error");
    return;
  }

  setButtonBusy(button, true, "Judging...");

  try {
    const verdict = await fetchJson("/api/judge", {
      method: "POST",
      body: JSON.stringify({
        mode: storedState.mode,
        brand_a_results: runtimeState.results.brandA,
        brand_b_results: runtimeState.results.brandB
      })
    });

    storedState.latestVerdict = verdict;
    saveStoredState();
    renderVerdict(verdict);
    showBanner("Fresh verdict ready.", `Winner: ${verdict.winner}`, "success");
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Judge route failed.", "Judge route failed.", "error");
  } finally {
    setButtonBusy(button, false, "");
  }
}

function initHomePage() {
  const brandUrl = document.getElementById("brand-url");
  const button = document.getElementById("find-competitors-button");

  setShellState("home", {
    phase: "Phase 01: Target Acquisition",
    mode: `${modeLabel(storedState.mode)} Doctrine`,
    context: storedState.jobId ? `Operation ${storedState.jobId.slice(0, 8)}` : "Awaiting Target"
  });

  if (brandUrl && storedState.brandUrl) {
    brandUrl.value = storedState.brandUrl;
  }

  document.querySelectorAll("[data-example-url]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (brandUrl) {
        brandUrl.value = chip.dataset.exampleUrl || "";
      }

      hideBanner();
    });
  });

  button?.addEventListener("click", handleResearch);
  showBanner("System armed.", "Paste a brand URL to start the operation.", "success");
}

function initCompetitorsPage() {
  if (!storedState.brandABrief || !Array.isArray(storedState.competitors) || storedState.competitors.length === 0) {
    redirectTo(ROUTES.home);
    return;
  }

  storedState.selectedCompetitor = storedState.selectedCompetitor || storedState.competitors[0] || null;
  saveStoredState();
  renderCompetitorsPage();

  document.getElementById("competitor-list")?.addEventListener("click", (event) => {
    const button = event.target.closest(".select-competitor");

    if (!button) {
      return;
    }

    selectCompetitor(Number(button.dataset.index));
  });

  document.getElementById("launch-war-button")?.addEventListener("click", () => {
    void startBattle("war");
  });
  document.getElementById("launch-professional-button")?.addEventListener("click", () => {
    void startBattle("professional");
  });

  showBanner("Target shortlist ready.", storedState.selectedCompetitor?.name || "Select a rival to continue.", "success");
}

function initBattlePage() {
  if (!storedState.jobId) {
    redirectTo(ROUTES.competitors);
    return;
  }

  renderBattlePage();
  openProgressStream(storedState.jobId);

  document.getElementById("view-results-button")?.addEventListener("click", () => {
    redirectTo(ROUTES.results);
  });

  showBanner("Battle telemetry live.", "The command feed is streaming agent progress in real time.", "success");
  window.addEventListener("beforeunload", closeEventSource);
}

async function initResultsPage() {
  if (!storedState.jobId) {
    redirectTo(ROUTES.home);
    return;
  }

  try {
    showBanner("Loading campaign payload...", `Operation ${storedState.jobId.slice(0, 8)}`, "info");
    runtimeState.results = await loadResultsWithRetry(storedState.jobId);
    runtimeState.resultsView.activeBrand = "brandA";
    runtimeState.resultsView.expandedCopyCardId = null;
    renderResultsPage();
    showBanner("Results are ready.", "Review both campaigns, refine posters, and run the verdict.", "success");
  } catch (error) {
    showBanner(error instanceof Error ? error.message : "Results failed to load.", "Results are not ready yet.", "error");
    return;
  }

  attachResultsDelegation();
  document.getElementById("judge-battle-button")?.addEventListener("click", () => {
    void runJudge();
  });
  document.getElementById("edit-image-button")?.addEventListener("click", () => {
    void applyImageEdit();
  });
  document.getElementById("close-editor-button")?.addEventListener("click", closeEditor);
  document.getElementById("editor-cancel-button")?.addEventListener("click", closeEditor);
  document.getElementById("image-editor-modal")?.addEventListener("click", (event) => {
    if (event.target === document.getElementById("image-editor-modal")) {
      closeEditor();
    }
  });
}

function boot() {
  switch (PAGE) {
    case "competitors":
      initCompetitorsPage();
      return;
    case "battle":
      initBattlePage();
      return;
    case "results":
      void initResultsPage();
      return;
    default:
      initHomePage();
  }
}

boot();
