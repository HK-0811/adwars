import test from "node:test";
import assert from "node:assert/strict";

import {
  ProgressLogger,
  createProgressLogger,
  deleteProgressLogger,
  getProgressLogger
} from "../src/utils/logger.js";

test("ProgressLogger emits progress, error, and complete events with timestamps", () => {
  const logger = new ProgressLogger("job-1");
  const events = [];

  logger.on("progress", (event) => events.push(event));
  logger.on("error", (event) => events.push(event));
  logger.on("complete", (event) => events.push(event));

  logger.progress("researcher", "brand_a", "Researching brand", 25);
  logger.error("researcher", "brand_a", new Error("boom"));
  logger.complete("researcher", "brand_a");

  assert.equal(events.length, 3);
  assert.equal(events[0].type, "progress");
  assert.equal(events[1].type, "error");
  assert.equal(events[2].type, "complete");
  assert.ok(events.every((event) => typeof event.timestamp === "string"));
});

test("ProgressLogger writes colored console output based on brand", () => {
  const logger = new ProgressLogger("job-2");
  const originalLog = console.log;
  const messages = [];

  console.log = (message) => {
    messages.push(String(message));
  };

  try {
    logger.progress("researcher", "brand_a", "alpha", 10);
    logger.progress("researcher", "brand_b", "beta", 20);
    logger.progress("strategist", "shared", "gamma", 30);
  } finally {
    console.log = originalLog;
  }

  assert.equal(messages.length, 3);
  assert.match(messages[0], /\u001b\[31m/);
  assert.match(messages[1], /\u001b\[34m/);
  assert.match(messages[2], /\u001b\[33m/);
});

test("logger registry returns the same instance per job id and deletes cleanly", () => {
  const first = createProgressLogger("job-3");
  const second = getProgressLogger("job-3");

  assert.equal(first, second);

  deleteProgressLogger("job-3");

  assert.equal(getProgressLogger("job-3"), undefined);
});
