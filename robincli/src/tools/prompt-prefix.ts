/**
 * A request as the ordered parts a model maker reads, for each of the three formats.
 *
 * Taken from Kimi Code, packages/testkit/src/model/protocols/ at ff865d2573e2aa7fbf1b9df36ab4a8fc1ebe8eb5, MIT License,
 * Copyright (c) 2026 Moonshot AI (licences/kimi-code.txt). Changed: OpenRouter's `reasoning` and `session_id`, and cache
 * marks in the chat format, which Qwen takes.
 */
import { pickedFields, promptSegment, type PromptPrefix } from "./prompt-cache.ts";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? (value as readonly unknown[]) : [];
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function stringOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value);
}

const SYSTEM_ROLES: ReadonlySet<unknown> = new Set(["system", "developer"]);

function messagesPrefix(body: unknown): PromptPrefix {
  const record = asRecord(body);
  return {
    cacheKey: optionalString(record['session_id']),
    model: optionalString(record['model']),
    segments: [
      promptSegment('params', 'params', pickedFields(record, ['model', 'thinking', 'output_config'])),
      ...asArray(record['tools']).map((tool, index) => promptSegment('tools', `tools[${index}] ${stringOf(asRecord(tool)['name'])}`, withoutCacheMarker(tool))),
      ...contentBlocks(record['system']).map((block, index) => promptSegment('system', `system[${index}]`, withoutCacheMarker(block))),
      ...asArray(record['messages']).flatMap((raw, index) => {
        const message = asRecord(raw);
        const label = `messages[${index}] ${stringOf(message['role'])}`;
        const fromModel = message['role'] === 'assistant';
        return [
          promptSegment('messages', label, { ...message, content: undefined }, fromModel),
          ...contentBlocks(message['content']).map((block, position) => {
            const entry = asRecord(block);
            const resultId = entry['type'] === 'tool_result' ? optionalString(entry['tool_use_id']) : undefined;
            return promptSegment('messages', `${label} content[${position}]`, blockWithoutCacheMarkers(block), fromModel, resultId);
          }),
        ];
      }),
    ],
  };
}

function withoutCacheMarker(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { cache_control: _marker, ...rest } = value as Record<string, unknown>;
  return rest;
}

function blockWithoutCacheMarkers(block: unknown): unknown {
  const rest = asRecord(withoutCacheMarker(block));
  if (rest['type'] !== 'tool_result' || !Array.isArray(rest['content'])) return withoutCacheMarker(block);
  return { ...rest, content: rest['content'].map(withoutCacheMarker) };
}

function contentBlocks(content: unknown): readonly unknown[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : asArray(content);
}

function responsesPrefix(body: unknown): PromptPrefix {
  const record = asRecord(body);
  const input = record['input'];
  const items = typeof input === 'string' ? [{ role: 'user', content: input }] : asArray(input);
  const firstConversational = items.findIndex((item) => !SYSTEM_ROLES.has(asRecord(item)['role']));
  const systemCount = firstConversational === -1 ? items.length : firstConversational;
  const labelOf = (item: unknown, index: number): string => {
    const entry = asRecord(item);
    return `input[${index}] ${stringOf(entry['role'] ?? entry['type'])}`;
  };
  const instructions = record['instructions'];
  return {
    cacheKey: optionalString(record['prompt_cache_key']),
    model: optionalString(record['model']),
    segments: [
      promptSegment('params', 'params', pickedFields(record, ['model', 'reasoning', 'text'])),
      ...(instructions === undefined ? [] : [promptSegment('system', 'instructions', instructions)]),
      ...items.slice(0, systemCount).map((item, index) => promptSegment('system', labelOf(item, index), item)),
      ...asArray(record['tools']).map((tool, index) => promptSegment('tools', `tools[${index}] ${stringOf(asRecord(tool)['name'])}`, tool)),
      ...items.slice(systemCount).map((item, offset) => {
        const entry = asRecord(item);
        const resultId = entry['type'] === 'function_call_output' ? optionalString(entry['call_id']) : undefined;
        return promptSegment('messages', labelOf(item, systemCount + offset), item, isModelOutput(item), resultId);
      }),
    ],
  };
}

function isModelOutput(item: unknown): boolean {
  const entry = asRecord(item);
  const type = stringOf(entry['type']);
  return entry['role'] === 'assistant' || type === 'reasoning' || type.endsWith('_call');
}

function chatPrefix(body: unknown): PromptPrefix {
  const record = asRecord(body);
  const messages = asArray(record['messages']);
  const firstConversational = messages.findIndex((message) => !SYSTEM_ROLES.has(asRecord(message)['role']));
  const systemCount = firstConversational === -1 ? messages.length : firstConversational;
  const labelOf = (message: unknown, index: number): string => `messages[${index}] ${stringOf(asRecord(message)['role'])}`;
  return {
    cacheKey: optionalString(record['prompt_cache_key']),
    model: optionalString(record['model']),
    segments: [
      promptSegment('params', 'params', pickedFields(record, ['model', 'reasoning', 'reasoning_effort', 'thinking', 'response_format'])),
      ...messages.slice(0, systemCount).map((message, index) => promptSegment('system', labelOf(message, index), plainMessage(message))),
      ...asArray(record['tools']).map((tool, index) =>
        promptSegment('tools', `tools[${index}] ${stringOf(asRecord(asRecord(tool)['function'])['name'])}`, withoutCacheMarker(tool)),
      ),
      ...messages
        .slice(systemCount)
        .map((message, offset) => {
          const entry = asRecord(message);
          const resultId = entry['role'] === 'tool' ? optionalString(entry['tool_call_id']) : undefined;
          return promptSegment('messages', labelOf(message, systemCount + offset), plainMessage(message), entry['role'] === 'assistant', resultId);
        }),
    ],
  };
}

function plainMessage(message: unknown): unknown {
  const entry = asRecord(message);
  return { ...entry, content: contentBlocks(entry['content']).map(withoutCacheMarker) };
}

export type Protocol = "anthropic" | "openai" | "openai-responses";
export const protocolOf = (body: Record<string, unknown>): Protocol => (body.input !== undefined ? "openai-responses" : body.max_tokens !== undefined ? "anthropic" : "openai");
export const promptPrefix = (body: Record<string, unknown>): PromptPrefix => ({ anthropic: messagesPrefix, openai: chatPrefix, "openai-responses": responsesPrefix })[protocolOf(body)](body);
