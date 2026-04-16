import test from "node:test";
import assert from "node:assert/strict";

import {
  AgentError,
  APIError,
  PipelineError,
  RateLimitError,
  TimeoutError
} from "../src/utils/errors.js";

test("PipelineError captures metadata and renders a readable string", () => {
  const originalError = new Error("disk full");
  const error = new PipelineError("Unable to persist output", {
    agent: "video-assembler",
    brand: "brand_a",
    originalError
  });

  assert.equal(error.agent, "video-assembler");
  assert.equal(error.brand, "brand_a");
  assert.equal(error.originalError, originalError);
  assert.ok(error.timestamp);
  assert.match(error.toString(), /PipelineError/);
  assert.match(error.toString(), /video-assembler/);
  assert.match(error.toString(), /brand_a/);
});

test("AgentError and APIError preserve cause-specific fields", () => {
  const agentError = new AgentError("Bad input", {
    agent: "copywriter",
    brand: "brand_b",
    originalError: new Error("invalid concept")
  });
  const apiError = new APIError("OpenAI call failed", {
    agent: "brand-researcher",
    brand: "shared",
    model: "gpt-5.4-mini",
    status: 500,
    requestId: "req_123"
  });

  assert.equal(agentError.name, "AgentError");
  assert.equal(apiError.model, "gpt-5.4-mini");
  assert.equal(apiError.status, 500);
  assert.equal(apiError.requestId, "req_123");
});

test("RateLimitError and TimeoutError identify retryable API failures", () => {
  const rateLimitError = new RateLimitError("Too many requests", {
    agent: "visual-generator",
    brand: "brand_a",
    model: "gpt-image-1.5",
    status: 429
  });
  const timeoutError = new TimeoutError("Request timed out", {
    agent: "voiceover-generator",
    brand: "brand_b",
    model: "gpt-4o-mini-tts"
  });

  assert.equal(rateLimitError.name, "RateLimitError");
  assert.equal(rateLimitError.status, 429);
  assert.equal(rateLimitError.retryable, true);
  assert.equal(timeoutError.name, "TimeoutError");
  assert.equal(timeoutError.retryable, true);
});
