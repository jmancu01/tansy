import { generateText, type LanguageModel } from "ai";
import { z } from "zod";
import type { InferenceInput } from "../../shared/inference";

export const inferenceSchema = z.strictObject({
  kind: z.literal("inference"),
  prompt: z.string().min(1),
  system: z.string().optional(),
});

// The caller has authenticated the request and selected the server model.
export async function infer(
  { model, signal }: { model: LanguageModel; signal: AbortSignal },
  { prompt, system }: InferenceInput,
): Promise<string> {
  signal.throwIfAborted();
  const result = await generateText({
    model,
    instructions: system || "Answer concisely.",
    prompt,
    maxRetries: 0,
    maxOutputTokens: 8192,
    abortSignal: signal,
  });
  if (
    result.finishReason !== "stop" ||
    !result.text.trim() ||
    result.toolCalls.length
  )
    throw new Error("Incomplete answer.");
  return result.text;
}
