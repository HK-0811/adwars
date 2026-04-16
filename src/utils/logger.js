import { EventEmitter } from "node:events";

const RESET = "\u001b[0m";
const BRAND_COLORS = {
  brand_a: "\u001b[31m",
  brand_b: "\u001b[34m",
  shared: "\u001b[33m"
};
const loggerRegistry = new Map();

function getColor(brand) {
  return BRAND_COLORS[brand] ?? BRAND_COLORS.shared;
}

function timestamp() {
  return new Date().toISOString();
}

function formatMessage({ timestamp: eventTimestamp, agent, brand, message, percent, type }) {
  const color = getColor(brand);
  const percentLabel = typeof percent === "number" ? ` ${percent}%` : "";

  return `${color}[${eventTimestamp}] [${brand}] [${agent}] [${type}]${percentLabel} ${message}${RESET}`;
}

/**
 * Emits structured pipeline events and mirrors them to the console.
 */
export class ProgressLogger extends EventEmitter {
  constructor(jobId) {
    super();
    this.jobId = jobId;
  }

  emitProgressEvent(eventName, payload) {
    this.emit("event", payload);

    if (eventName !== "error" || this.listenerCount("error") > 0) {
      this.emit(eventName, payload);
    }
  }

  /**
   * Emits a progress event for an agent milestone.
   */
  progress(agent, brand, message, percent) {
    const payload = {
      type: "progress",
      timestamp: timestamp(),
      jobId: this.jobId,
      agent,
      brand,
      message,
      percent
    };

    this.emitProgressEvent("progress", payload);
    console.log(formatMessage(payload));

    return payload;
  }

  /**
   * Emits an error event for an agent failure.
   */
  error(agent, brand, error) {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    const payload = {
      type: "error",
      timestamp: timestamp(),
      jobId: this.jobId,
      agent,
      brand,
      message: normalizedError.message,
      error: normalizedError
    };

    this.emitProgressEvent("error", payload);
    console.log(formatMessage(payload));

    return payload;
  }

  /**
   * Emits a completion event for an agent.
   */
  complete(agent, brand) {
    const payload = {
      type: "complete",
      timestamp: timestamp(),
      jobId: this.jobId,
      agent,
      brand,
      message: "Complete"
    };

    this.emitProgressEvent("complete", payload);
    console.log(formatMessage(payload));

    return payload;
  }

  /**
   * Subscribes a listener to all emitted events.
   */
  subscribe(listener) {
    this.on("event", listener);

    return () => this.unsubscribe(listener);
  }

  /**
   * Removes a listener created with subscribe().
   */
  unsubscribe(listener) {
    this.off("event", listener);
  }

  /**
   * Removes listeners and drops the logger from the registry.
   */
  close() {
    this.removeAllListeners();

    if (loggerRegistry.get(this.jobId) === this) {
      loggerRegistry.delete(this.jobId);
    }
  }
}

/**
 * Creates or returns a shared logger instance for a job id.
 */
export function createProgressLogger(jobId) {
  const existingLogger = loggerRegistry.get(jobId);

  if (existingLogger) {
    return existingLogger;
  }

  const logger = new ProgressLogger(jobId);
  loggerRegistry.set(jobId, logger);

  return logger;
}

/**
 * Returns the registered logger for a job id, if one exists.
 */
export function getProgressLogger(jobId) {
  return loggerRegistry.get(jobId);
}

/**
 * Removes a logger from the registry and closes it.
 */
export function deleteProgressLogger(jobId) {
  const logger = loggerRegistry.get(jobId);

  if (!logger) {
    return;
  }

  logger.close();
}
