class BaseAdWarsError extends Error {
  constructor(name, message, options = {}) {
    super(message);

    this.name = name;
    this.agent = options.agent ?? "shared";
    this.brand = options.brand ?? "shared";
    this.originalError = options.originalError;
    this.timestamp = options.timestamp ?? new Date().toISOString();
    this.status = options.status;
    this.code = options.code;
    this.model = options.model;
    this.requestId = options.requestId;
    this.retryable = options.retryable ?? false;
    this.cause = options.originalError;
  }

  toString() {
    const details = [
      `${this.name}: ${this.message}`,
      `agent=${this.agent}`,
      `brand=${this.brand}`
    ];

    if (this.model) {
      details.push(`model=${this.model}`);
    }

    if (typeof this.status === "number") {
      details.push(`status=${this.status}`);
    }

    if (this.requestId) {
      details.push(`requestId=${this.requestId}`);
    }

    if (this.originalError?.message) {
      details.push(`cause=${this.originalError.message}`);
    }

    details.push(`timestamp=${this.timestamp}`);

    return details.join(" | ");
  }
}

/**
 * Represents a pipeline-level failure with consistent metadata for diagnosis.
 */
export class PipelineError extends BaseAdWarsError {
  constructor(message, options = {}) {
    super("PipelineError", message, options);
  }
}

/**
 * Represents a failure inside a specific agent execution.
 */
export class AgentError extends PipelineError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "AgentError";
  }
}

/**
 * Represents a failure returned by the OpenAI API or SDK transport layer.
 */
export class APIError extends PipelineError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "APIError";
    this.model = options.model;
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
    this.retryable = options.retryable ?? false;
  }
}

/**
 * Represents an API failure caused by OpenAI rate limiting.
 */
export class RateLimitError extends APIError {
  constructor(message, options = {}) {
    super(message, { ...options, retryable: true });
    this.name = "RateLimitError";
  }
}

/**
 * Represents a request that exceeded the configured timeout.
 */
export class TimeoutError extends APIError {
  constructor(message, options = {}) {
    super(message, { ...options, retryable: true });
    this.name = "TimeoutError";
  }
}
