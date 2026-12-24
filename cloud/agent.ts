import { timingSafeEqual } from "node:crypto";
import {
  jsonSchema,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { z } from "zod";
import { infer as inferApp, inferenceSchema } from "./inference";
import { cloudPrompt } from "../shared/agent-prompt";
import { browserTools } from "../shared/browser-tools";
import { imageTypes, maxImages } from "../shared/protocol";
import {
  maxBodyBytes,
  maxCalls,
  maxSteps,
  type CloudCall,
  type CloudEvent,
  type CloudRequest,
} from "../shared/cloud";

const image = z.strictObject({
  mimeType: z.enum(imageTypes),
  data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const call = z.strictObject({
  id: z.string().min(1).max(256),
  name: z.enum(browserTools.map((t) => t.name)),
  input: z.record(z.string(), z.unknown()),
});
const requestSchema = z
  .strictObject({
    messages: z
      .array(
        z.strictObject({
          role: z.enum(["user", "assistant"]),
          text: z.string(),
          images: z.array(image).max(maxImages).optional(),
        }),
      )
      .min(1)
      .max(41),
    steps: z
      .array(
        z.strictObject({
          text: z.string(),
          calls: z
            .array(
              call.extend({
                reply: z.strictObject({
                  isError: z.boolean().optional(),
                  content: z
                    .array(
                      z.discriminatedUnion("type", [
                        z.strictObject({
                          type: z.literal("text"),
                          text: z.string(),
                        }),
                        image.extend({ type: z.literal("image") }),
                      ]),
                    )
                    .max(16),
                }),
              }),
            )
            .min(1)
            .max(maxCalls),
        }),
      )
      .max(maxSteps - 1),
  })
  .refine((r) => r.messages.at(-1)?.role === "user");

// One stateless inference per request. Only Chrome can execute tools and
// grant permission, and it may wait for the user between requests.
const tools: ToolSet = Object.fromEntries(
  browserTools.map(({ name, description, inputSchema }) => [
    name,
    tool({
      description,
      inputSchema: jsonSchema<Record<string, unknown>>(inputSchema),
      strict: false,
    }),
  ]),
);

function prompt({ messages, steps }: CloudRequest) {
  const result: ModelMessage[] = messages.map(({ role, text, images }) =>
    role === "assistant"
      ? { role, content: text }
      : {
          role,
          content: [
            ...(images ?? []).map(({ data, mimeType }) => ({
              type: "file" as const,
              data,
              mediaType: mimeType,
            })),
            { type: "text", text },
          ],
        },
  );
  for (const { text, calls } of steps) {
    result.push({
      role: "assistant",
      content: [
        ...(text ? [{ type: "text" as const, text }] : []),
        ...calls.map(({ id, name, input }) => ({
          type: "tool-call" as const,
          toolCallId: id,
          toolName: name,
          input,
        })),
      ],
    });
    result.push({
      role: "tool",
      content: calls.map(({ id, name, reply }) => ({
        type: "tool-result",
        toolCallId: id,
        toolName: name,
        output: reply.isError
          ? {
              type: "error-text",
              value: reply.content
                .map((p) => (p.type === "text" ? p.text : ""))
                .join("\n"),
            }
          : {
              type: "content",
              value: reply.content.map((p) =>
                p.type === "text"
                  ? p
                  : {
                      type: "file",
                      mediaType: p.mimeType,
                      data: { type: "data", data: p.data },
                    },
              ),
            },
      })),
    });
  }
  return result;
}

async function* infer(
  request: CloudRequest,
  model: LanguageModel,
  abortSignal: AbortSignal,
): AsyncGenerator<CloudEvent> {
  const result = streamText({
    model,
    instructions: cloudPrompt,
    messages: prompt(request),
    tools,
    maxRetries: 0,
    maxOutputTokens: 8192,
    abortSignal,
    onError() {}, // Provider errors may contain private request data.
  });
  const calls: CloudCall[] = [];
  let cost: number | undefined;
  let hasText = false;
  for await (const part of result.stream) {
    switch (part.type) {
      case "text-delta":
        if (part.text.trim()) hasText = true;
        yield { type: "delta", text: part.text };
        break;
      case "tool-call":
        if (part.invalid || part.providerExecuted || calls.length >= maxCalls)
          throw new Error("Invalid tool call.");
        calls.push(
          call.parse({
            id: part.toolCallId,
            name: part.toolName,
            input: part.input,
          }),
        );
        break;
      case "finish-step": {
        const amount = part.providerMetadata?.gateway?.cost;
        if (
          (typeof amount === "number" || typeof amount === "string") &&
          Number.isFinite(Number(amount))
        )
          cost = Number(amount);
        break;
      }
      case "finish":
        if (part.finishReason === "length") {
          yield {
            type: "error",
            message:
              "The model reached its output limit. Try a smaller change.",
          };
        } else if (
          (part.finishReason === "stop" ||
            part.finishReason === "tool-calls") &&
          (calls.length || hasText)
        ) {
          yield { type: "done", calls, cost };
        } else throw new Error("Incomplete reply.");
        return;
      case "abort":
      case "error":
        throw new Error("Generation failed.");
    }
  }
  throw new Error("Incomplete stream.");
}

export async function agent(
  request: Request,
  token: string | undefined,
  model: LanguageModel | undefined,
) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!token || token.length < 32 || !model)
    return new Response(null, { status: 503 });
  const expected = Buffer.from("Bearer " + token);
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    return new Response(null, { status: 401 });
  if (
    !request.headers.get("content-type")?.startsWith("application/json") ||
    !request.body
  )
    return new Response(null, { status: 400 });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let input: CloudRequest | z.infer<typeof inferenceSchema>;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(value);
    }
    input = z
      .union([inferenceSchema, requestSchema])
      .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    return new Response(null, { status: 400 });
  }
  const cancel = new AbortController();
  const signal = AbortSignal.any([
    request.signal,
    cancel.signal,
    AbortSignal.timeout(120_000),
  ]);
  if ("kind" in input) {
    try {
      const text = await inferApp({ model, signal }, input);
      return Response.json(
        { text },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch {
      return new Response(null, { status: signal.aborted ? 504 : 502 });
    }
  }
  const events = infer(input, model, signal);
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await events.next();
        if (cancel.signal.aborted) return;
        if (done) controller.close();
        else controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
      } catch {
        if (!cancel.signal.aborted) {
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                type: "error",
                message:
                  "Tansy Cloud could not complete the request. Check the server model and Gateway access.",
              }) + "\n",
            ),
          );
          controller.close();
          cancel.abort();
        }
      }
    },
    cancel() {
      cancel.abort();
      return events.return(undefined).then(() => {});
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
    },
  });
}
