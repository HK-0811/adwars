import OpenAI, {
  APIConnectionTimeoutError as OpenAITimeoutError,
  APIError as OpenAISDKAPIError,
  RateLimitError as OpenAIRateLimitError
} from "openai";

import { getConfig } from "./config.js";
import { APIError, RateLimitError, TimeoutError } from "./errors.js";

let singletonClient;
const DEFAULT_SETTINGS = {
  models: {
    fast: "gpt-5.4-mini",
    image: "gpt-image-1.5",
    tts: "gpt-4o-mini-tts"
  },
  timeouts: {
    textMs: 60_000,
    imageMs: 120_000,
    speechMs: 60_000
  },
  retries: {
    maxRetries: 3,
    baseDelayMs: 500
  }
};

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function summarizeUsage(usage) {
  if (!usage) {
    return "n/a";
  }

  if (typeof usage.total_tokens === "number") {
    return String(usage.total_tokens);
  }

  if (typeof usage.totalTokens === "number") {
    return String(usage.totalTokens);
  }

  const promptTokens = usage.prompt_tokens ?? usage.input_tokens ?? usage.inputTokens ?? 0;
  const completionTokens =
    usage.completion_tokens ?? usage.output_tokens ?? usage.outputTokens ?? 0;
  const total = promptTokens + completionTokens;

  return total > 0 ? String(total) : "n/a";
}

function logOpenAICall(operation, model, usage, requestId) {
  console.log(
    `[openai] ${operation} model=${model} tokens=${summarizeUsage(usage)} requestId=${requestId ?? "n/a"}`
  );
}

function getRuntimeSettings() {
  try {
    return getConfig();
  } catch (error) {
    if (error?.message?.includes("OPENAI_API_KEY")) {
      return DEFAULT_SETTINGS;
    }

    throw error;
  }
}

function toTypedError(error, { operation, agent, brand, model }) {
  if (error instanceof RateLimitError || error instanceof TimeoutError || error instanceof APIError) {
    return error;
  }

  const errorOptions = {
    agent,
    brand,
    model,
    originalError: error,
    status: error?.status,
    code: error?.code,
    requestId: error?.requestID ?? error?._request_id ?? error?.requestId
  };

  if (error instanceof OpenAIRateLimitError || error?.status === 429) {
    return new RateLimitError(`${operation} hit the OpenAI rate limit.`, errorOptions);
  }

  if (error instanceof OpenAITimeoutError || error?.name === "AbortError") {
    return new TimeoutError(`${operation} timed out while waiting for OpenAI.`, errorOptions);
  }

  if (error instanceof OpenAISDKAPIError || typeof error?.status === "number") {
    return new APIError(`${operation} failed with the OpenAI API.`, errorOptions);
  }

  return new APIError(`${operation} failed before a valid OpenAI response was returned.`, errorOptions);
}

function getRetryDelay(error, attemptNumber, baseDelayMs) {
  const retryAfterHeader = error?.headers?.get?.("retry-after");
  const retryAfterSeconds = Number.parseFloat(retryAfterHeader);

  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return retryAfterSeconds * 1000;
  }

  return baseDelayMs * (2 ** (attemptNumber - 1));
}

async function executeWithRetry(operation, options) {
  const config = getRuntimeSettings();
  const maxRetries = options.maxRetries ?? config.retries.maxRetries;
  const baseDelayMs = options.baseDelayMs ?? config.retries.baseDelayMs;
  const wait = options.wait ?? sleep;
  let attemptNumber = 0;

  while (attemptNumber <= maxRetries) {
    try {
      return await operation();
    } catch (error) {
      const typedError = toTypedError(error, options);

      if (!(typedError instanceof RateLimitError) || attemptNumber >= maxRetries) {
        throw typedError;
      }

      attemptNumber += 1;
      await wait(getRetryDelay(error, attemptNumber, baseDelayMs));
    }
  }

  throw new APIError(`${options.operation} exhausted retry attempts.`, {
    agent: options.agent,
    brand: options.brand,
    model: options.model
  });
}

function extractImageResults(response) {
  const output = Array.isArray(response?.output) ? response.output : [];

  return output
    .filter((item) => item?.type === "image_generation_call" && item?.result)
    .map((item, index) => ({
      index,
      base64: item.result,
      buffer: Buffer.from(item.result, "base64")
    }));
}

/**
 * Creates a new OpenAI SDK client with wrapper-managed retry behavior.
 */
export function createOpenAIClient(options = {}) {
  const OpenAIClass = options.OpenAIClass ?? OpenAI;
  const apiKey = options.apiKey ?? getConfig().openai.apiKey;

  return new OpenAIClass({
    apiKey,
    maxRetries: 0
  });
}

/**
 * Returns a lazily-created singleton OpenAI client for the process.
 */
export function getOpenAIClient() {
  if (!singletonClient) {
    singletonClient = createOpenAIClient();
  }

  return singletonClient;
}

/**
 * Clears the singleton client so tests can control client lifecycle explicitly.
 */
export function resetOpenAIClient() {
  singletonClient = undefined;
}

/**
 * Calls the Chat Completions API with a 60 second timeout and typed retries.
 */
export async function chatCompletion(model, messages, options = {}) {
  if (!model || typeof model !== "string") {
    throw new TypeError("chatCompletion requires a model string.");
  }

  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError("chatCompletion requires a non-empty messages array.");
  }

  const config = getRuntimeSettings();
  const {
    client = getOpenAIClient(),
    agent = "openai-client",
    brand = "shared",
    timeoutMs = config.timeouts.textMs,
    requestOptions = {},
    wait,
    maxRetries,
    baseDelayMs,
    ...requestBody
  } = options;

  const response = await executeWithRetry(
    () =>
      client.chat.completions.create(
        { model, messages, ...requestBody },
        { ...requestOptions, timeout: timeoutMs }
      ),
    {
      operation: "chatCompletion",
      agent,
      brand,
      model,
      wait,
      maxRetries,
      baseDelayMs
    }
  );

  logOpenAICall("chatCompletion", model, response.usage, response._request_id);

  return response;
}

/**
 * Calls the Responses API with a 60 second timeout and typed retries.
 */
export async function createResponse(request, options = {}) {
  if (!request || typeof request !== "object") {
    throw new TypeError("createResponse requires a request object.");
  }

  if (!request.model || typeof request.model !== "string") {
    throw new TypeError("createResponse requires request.model.");
  }

  const config = getRuntimeSettings();
  const {
    client = getOpenAIClient(),
    agent = "openai-client",
    brand = "shared",
    timeoutMs = config.timeouts.textMs,
    requestOptions = {},
    wait,
    maxRetries,
    baseDelayMs
  } = options;

  const response = await executeWithRetry(
    () => client.responses.create(request, { ...requestOptions, timeout: timeoutMs }),
    {
      operation: "createResponse",
      agent,
      brand,
      model: request.model,
      wait,
      maxRetries,
      baseDelayMs
    }
  );

  logOpenAICall("createResponse", request.model, response.usage, response._request_id);

  return response;
}

/**
 * Generates one or more images using the Responses API image generation tool.
 */
export async function generateImage(prompt, options = {}) {
  if (!prompt || typeof prompt !== "string") {
    throw new TypeError("generateImage requires a prompt string.");
  }

  const config = getRuntimeSettings();
  const {
    client = getOpenAIClient(),
    agent = "openai-client",
    brand = "shared",
    timeoutMs = config.timeouts.imageMs,
    requestOptions = {},
    wait,
    maxRetries,
    baseDelayMs,
    responseModel = config.models.fast,
    imageModel = config.models.image,
    ...toolOptions
  } = options;

  const response = await executeWithRetry(
    () =>
      client.responses.create(
        {
          model: responseModel,
          input: prompt,
          tools: [
            {
              type: "image_generation",
              model: imageModel,
              ...toolOptions
            }
          ]
        },
        { ...requestOptions, timeout: timeoutMs }
      ),
    {
      operation: "generateImage",
      agent,
      brand,
      model: imageModel,
      wait,
      maxRetries,
      baseDelayMs
    }
  );
  const images = extractImageResults(response);

  logOpenAICall("generateImage", imageModel, response.usage, response._request_id);

  return {
    response,
    images
  };
}

/**
 * Edits an existing image using the Responses API image generation tool.
 */
export async function editImage(imageBase64, instruction, options = {}) {
  if (!imageBase64 || typeof imageBase64 !== "string") {
    throw new TypeError("editImage requires an imageBase64 string.");
  }

  if (!instruction || typeof instruction !== "string") {
    throw new TypeError("editImage requires an instruction string.");
  }

  const config = getRuntimeSettings();
  const {
    client = getOpenAIClient(),
    agent = "openai-client",
    brand = "shared",
    timeoutMs = config.timeouts.imageMs,
    requestOptions = {},
    wait,
    maxRetries,
    baseDelayMs,
    responseModel = config.models.fast,
    imageModel = config.models.image,
    imageDetail = "auto",
    ...toolOptions
  } = options;

  const response = await executeWithRetry(
    () =>
      client.responses.create(
        {
          model: responseModel,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: instruction
                },
                {
                  type: "input_image",
                  image_url: imageBase64,
                  detail: imageDetail
                }
              ]
            }
          ],
          tools: [
            {
              type: "image_generation",
              model: imageModel,
              action: "edit",
              ...toolOptions
            }
          ]
        },
        { ...requestOptions, timeout: timeoutMs }
      ),
    {
      operation: "editImage",
      agent,
      brand,
      model: imageModel,
      wait,
      maxRetries,
      baseDelayMs
    }
  );
  const images = extractImageResults(response);

  logOpenAICall("editImage", imageModel, response.usage, response._request_id);

  return {
    response,
    images
  };
}

/**
 * Generates speech audio from text using the OpenAI TTS API.
 */
export async function generateSpeech(text, voice, instructions, options = {}) {
  if (!text || typeof text !== "string") {
    throw new TypeError("generateSpeech requires a text string.");
  }

  if (!voice || typeof voice !== "string") {
    throw new TypeError("generateSpeech requires a voice string.");
  }

  const config = getRuntimeSettings();
  const {
    client = getOpenAIClient(),
    agent = "openai-client",
    brand = "shared",
    timeoutMs = config.timeouts.speechMs,
    requestOptions = {},
    wait,
    maxRetries,
    baseDelayMs,
    model = config.models.tts,
    responseFormat = "mp3",
    ...requestBody
  } = options;

  const response = await executeWithRetry(
    () =>
      client.audio.speech.create(
        {
          model,
          voice,
          input: text,
          instructions,
          response_format: responseFormat,
          ...requestBody
        },
        { ...requestOptions, timeout: timeoutMs }
      ),
    {
      operation: "generateSpeech",
      agent,
      brand,
      model,
      wait,
      maxRetries,
      baseDelayMs
    }
  );
  const buffer = Buffer.from(await response.arrayBuffer());

  logOpenAICall("generateSpeech", model, undefined, undefined);

  return {
    response,
    buffer,
    format: responseFormat
  };
}
