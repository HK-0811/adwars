import test from "node:test";
import assert from "node:assert/strict";
import OpenAI, {
  APIConnectionTimeoutError as OpenAITimeoutError,
  RateLimitError as OpenAIRateLimitError
} from "openai";

import {
  chatCompletion,
  createResponse,
  createOpenAIClient,
  editImage,
  generateImage,
  generateSpeech,
  getOpenAIClient,
  resetOpenAIClient
} from "../src/utils/openai-client.js";
import { APIError, RateLimitError, TimeoutError } from "../src/utils/errors.js";
import { resetConfig } from "../src/utils/config.js";

test("createOpenAIClient configures the SDK with maxRetries disabled for wrapper-managed retrying", () => {
  class FakeOpenAI {
    constructor(options) {
      this.options = options;
    }
  }

  const client = createOpenAIClient({
    apiKey: "test-key",
    OpenAIClass: FakeOpenAI
  });

  assert.equal(client.options.apiKey, "test-key");
  assert.equal(client.options.maxRetries, 0);
});

test("getOpenAIClient returns a singleton instance", () => {
  resetConfig();
  resetOpenAIClient();
  process.env.OPENAI_API_KEY = "singleton-key";

  const first = getOpenAIClient();
  const second = getOpenAIClient();

  assert.equal(first, second);
  assert.ok(first instanceof OpenAI);
});

test("chatCompletion passes timeout, logs usage, and returns the SDK response", async () => {
  const calls = [];
  const originalLog = console.log;
  const messages = [];
  console.log = (entry) => messages.push(String(entry));

  const client = {
    chat: {
      completions: {
        create: async (payload, requestOptions) => {
          calls.push({ payload, requestOptions });
          return {
            usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
            choices: [{ message: { content: "ok" } }],
            _request_id: "req_chat"
          };
        }
      }
    }
  };

  try {
    const response = await chatCompletion(
      "gpt-5.4-mini",
      [{ role: "user", content: "Hello" }],
      { client }
    );

    assert.equal(response.choices[0].message.content, "ok");
    assert.equal(calls[0].requestOptions.timeout, 60000);
    assert.match(messages.join("\n"), /gpt-5.4-mini/);
    assert.match(messages.join("\n"), /18/);
  } finally {
    console.log = originalLog;
  }
});

test("chatCompletion retries rate limits three times before succeeding", async () => {
  let attempts = 0;
  const client = {
    chat: {
      completions: {
        create: async () => {
          attempts += 1;
          if (attempts < 4) {
            throw new OpenAIRateLimitError(
              429,
              { message: "Too many requests" },
              "Too many requests",
              new Headers()
            );
          }

          return {
            usage: { total_tokens: 4 },
            choices: [{ message: { content: "success" } }],
            _request_id: "req_retry"
          };
        }
      }
    }
  };

  const response = await chatCompletion(
    "gpt-5.4-mini",
    [{ role: "user", content: "Retry me" }],
    { client, wait: async () => {} }
  );

  assert.equal(attempts, 4);
  assert.equal(response.choices[0].message.content, "success");
});

test("generateImage extracts base64 results and uses the image timeout", async () => {
  const client = {
    responses: {
      create: async (_payload, requestOptions) => {
        assert.equal(requestOptions.timeout, 120000);
        return {
          usage: { total_tokens: 20 },
          output: [
            { type: "message", id: "msg_1" },
            { type: "image_generation_call", result: "ZmFrZS1pbWFnZQ==" }
          ],
          _request_id: "req_image"
        };
      }
    }
  };

  const response = await generateImage("Create a poster", { client });

  assert.equal(response.images.length, 1);
  assert.equal(response.images[0].base64, "ZmFrZS1pbWFnZQ==");
});

test("generateSpeech returns a buffer and uses the speech timeout", async () => {
  const client = {
    audio: {
      speech: {
        create: async (_payload, requestOptions) => {
          assert.equal(requestOptions.timeout, 60000);
          return {
            arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
          };
        }
      }
    }
  };

  const response = await generateSpeech("Hello", "coral", "confident", { client });

  assert.deepEqual(response.buffer, Buffer.from([1, 2, 3]));
});

test("editImage sends an input image through the Responses API and returns base64 output", async () => {
  const client = {
    responses: {
      create: async (payload, requestOptions) => {
        assert.equal(requestOptions.timeout, 120000);
        assert.equal(payload.tools[0].action, "edit");
        assert.equal(payload.input[0].content[1].type, "input_image");
        return {
          usage: { total_tokens: 21 },
          output: [{ type: "image_generation_call", result: "ZmFrZS1lZGl0" }],
          _request_id: "req_edit"
        };
      }
    }
  };

  const response = await editImage("data:image/png;base64,ZmFrZQ==", "Make it meaner", { client });

  assert.equal(response.images[0].base64, "ZmFrZS1lZGl0");
});

test("createResponse passes timeout through to the Responses API and returns output_text", async () => {
  const client = {
    responses: {
      create: async (payload, requestOptions) => {
        assert.equal(payload.model, "gpt-5.4-mini");
        assert.equal(requestOptions.timeout, 60000);
        return {
          usage: { total_tokens: 12 },
          output_text: "{\"ok\":true}",
          output: [],
          _request_id: "req_response"
        };
      }
    }
  };

  const response = await createResponse(
    {
      model: "gpt-5.4-mini",
      input: "Return JSON"
    },
    { client }
  );

  assert.equal(response.output_text, "{\"ok\":true}");
});

test("wrapper failures are converted into typed errors", async () => {
  const timeoutClient = {
    chat: {
      completions: {
        create: async () => {
          throw new OpenAITimeoutError({ message: "timed out" });
        }
      }
    }
  };
  const genericClient = {
    audio: {
      speech: {
        create: async () => {
          throw new Error("upstream failure");
        }
      }
    }
  };

  await assert.rejects(
    () =>
      chatCompletion("gpt-5.4-mini", [{ role: "user", content: "hello" }], {
        client: timeoutClient
      }),
    (error) => error instanceof TimeoutError
  );

  await assert.rejects(
    () => generateSpeech("Hello", "coral", "confident", { client: genericClient }),
    (error) => error instanceof APIError && !(error instanceof RateLimitError)
  );
});
