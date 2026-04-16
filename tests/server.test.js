import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";

import { startServer } from "../src/server.js";

async function startTestServer(dependencies = {}) {
  const instance = await startServer({
    port: 0,
    dependencies
  });

  const actualPort = instance.server.address().port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;

  return {
    ...instance,
    baseUrl,
    async close() {
      await new Promise((resolve, reject) => {
        instance.server.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
    }
  };
}

test("server serves the multi-page UI shell", async () => {
  const server = await startTestServer();

  try {
    const [homeResponse, competitorsResponse, battleResponse, resultsResponse] = await Promise.all([
      fetch(`${server.baseUrl}/`),
      fetch(`${server.baseUrl}/competitors`),
      fetch(`${server.baseUrl}/battle`),
      fetch(`${server.baseUrl}/results`)
    ]);
    const [homeHtml, competitorsHtml, battleHtml, resultsHtml] = await Promise.all([
      homeResponse.text(),
      competitorsResponse.text(),
      battleResponse.text(),
      resultsResponse.text()
    ]);

    assert.equal(homeResponse.status, 200);
    assert.equal(competitorsResponse.status, 200);
    assert.equal(battleResponse.status, 200);
    assert.equal(resultsResponse.status, 200);
    assert.match(homeHtml, /AdWars Command/i);
    assert.match(competitorsHtml, /Select The Opponent/i);
    assert.match(battleHtml, /Live Battle Room/i);
    assert.match(resultsHtml, /who won/i);
    assert.match(homeHtml, /\/ui\/app\.js/);
  } finally {
    await server.close();
  }
});

test("api routes delegate to injected handlers and battle starts in background", async () => {
  let battleStarted = false;
  const server = await startTestServer({
    brandResearcher: async () => ({ brand_name: "Zomato" }),
    competitorFinder: async () => ({ competitors: [{ name: "Swiggy", url: "https://www.swiggy.com", why: "Rival" }] }),
    runBattlePipeline: async () => {
      battleStarted = true;
      return { jobId: "job-123" };
    }
  });

  try {
    const researchResponse = await fetch(`${server.baseUrl}/api/research`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.zomato.com", mode: "war" })
    });
    const research = await researchResponse.json();
    assert.equal(research.brand_name, "Zomato");

    const competitorsResponse = await fetch(`${server.baseUrl}/api/competitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ brief: { brand_name: "Zomato", competitors: ["Swiggy"] } })
    });
    const competitors = await competitorsResponse.json();
    assert.equal(competitors.competitors[0].name, "Swiggy");

    const battleResponse = await fetch(`${server.baseUrl}/api/battle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        brand_a_url: "https://www.zomato.com",
        brand_b_url: "https://www.swiggy.com",
        mode: "war"
      })
    });
    const battle = await battleResponse.json();

    assert.equal(battleResponse.status, 202);
    assert.ok(battle.jobId);

    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(battleStarted, true);
  } finally {
    await server.close();
  }
});

test("results route returns data URIs for images and videos", async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "adwars-results-"));
  const imagePath = path.join(tempDir, "concept.png");
  const videoPath = path.join(tempDir, "concept.mp4");

  writeFileSync(imagePath, Buffer.from([1, 2, 3]));
  writeFileSync(videoPath, Buffer.from([4, 5, 6]));

  const server = await startTestServer({
    getBattleResults: async () => ({
      jobId: "job-results",
      brandA: {
        visuals: [{ concept_name: "Concept 1", output_path: imagePath, format: "png" }],
        videos: [{ concept_name: "Concept 1", output_path: videoPath, format: "mp4" }]
      },
      brandB: {
        visuals: [],
        videos: []
      }
    })
  });

  try {
    const response = await fetch(`${server.baseUrl}/api/results/job-results`);
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.match(result.brandA.visuals[0].data_uri, /^data:image\/png;base64,/);
    assert.match(result.brandA.videos[0].data_uri, /^data:video\/mp4;base64,/);
  } finally {
    await server.close();
  }
});
