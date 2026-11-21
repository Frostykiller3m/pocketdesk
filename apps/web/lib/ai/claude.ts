import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";

/**
 * Structured calls to Claude: the model must answer by "calling" one tool whose input matches a
 * JSON schema; the result is then validated with zod. One retry with the validation error.
 */
export interface StructuredRequest<T> {
  system: string;
  user: string;
  toolName: string;
  toolDescription: string;
  inputSchema: Record<string, unknown>;
  /** Output type T; input is whatever the model sent (defaults applied by zod). */
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  maxTokens?: number;
}

export interface StructuredAI {
  call<T>(req: StructuredRequest<T>): Promise<T>;
}

export class AiError extends Error {}

/** Low-level transport so tests can fake the API without the SDK. */
export type MessagesCreate = (body: {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: "user" | "assistant"; content: unknown }[];
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
  tool_choice: { type: "tool"; name: string };
}) => Promise<{ content: { type: string; name?: string; input?: unknown; id?: string }[] }>;

export function anthropicTransport(apiKey: string): MessagesCreate {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
  return (body) => client.messages.create(body as never) as never;
}

export const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";

export class ClaudeStructured implements StructuredAI {
  constructor(
    private readonly create: MessagesCreate,
    private readonly model = DEFAULT_MODEL,
  ) {}

  async call<T>(req: StructuredRequest<T>): Promise<T> {
    const tools = [
      { name: req.toolName, description: req.toolDescription, input_schema: req.inputSchema },
    ];
    const messages: { role: "user" | "assistant"; content: unknown }[] = [
      { role: "user", content: req.user },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.create({
        model: this.model,
        max_tokens: req.maxTokens ?? 2000,
        system: req.system,
        messages,
        tools,
        tool_choice: { type: "tool", name: req.toolName },
      });
      const use = res.content.find((c) => c.type === "tool_use" && c.name === req.toolName);
      const parsed = req.schema.safeParse(use?.input);
      if (parsed.success) return parsed.data;
      if (attempt === 1 || !use) break;
      messages.push({ role: "assistant", content: res.content });
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: use.id,
            is_error: true,
            content: `Invalid input: ${parsed.error.issues
              .slice(0, 5)
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")}. Call the tool again with corrected input.`,
          },
        ],
      });
    }
    throw new AiError("Claude's answer didn't match the expected format");
  }
}

/** The user's own key (vault secret ANTHROPIC_API_KEY) wins over the server's. */
export function resolveAnthropicKey(
  userSecrets: Record<string, string>,
  env = process.env,
): string | null {
  return userSecrets.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY || null;
}
