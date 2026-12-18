/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
type ClaudeConnection = { base_url?: string; protocol?: string; model?: string };

export function isOfficialClaudeEndpoint(provider?: ClaudeConnection): boolean {
  if (!provider?.base_url || (provider.protocol ?? "openai-compatible") !== "openai-compatible")
    return false;
  try {
    const url = new URL(provider.base_url);
    return url.href === "https://api.anthropic.com/v1" || url.href === "https://api.anthropic.com/v1/";
  } catch { return false; }
}

export function isOfficialClaude(provider?: ClaudeConnection): boolean {
  return typeof provider?.model === "string" && /^claude-\S+$/.test(provider.model) && isOfficialClaudeEndpoint(provider);
}

// The native Models and Messages APIs use the existing bearer token and a version header.
// https://platform.claude.com/docs/en/api/models/list
export function claudeModelListHeaders(provider: ClaudeConnection, endpoint: string): Record<string, string> {
  return (endpoint === "/models" || endpoint === "/messages") && isOfficialClaudeEndpoint(provider)
    ? { "anthropic-version": "2026-10-21" }
    : {};
}
