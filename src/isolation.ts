import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type ModelConfig = {
  provider: string;
  model: string;
  baseUrl: string;
  api: string;
  apiKey: string;
};

export function readModelConfig(path: string): ModelConfig {
  let raw: string;
  try { raw = readFileSync(path, "utf8"); } catch { throw new Error("failed to read model config"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("model config is not valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("model config must be a JSON object");
  }
  const fields = ["provider", "model", "baseUrl", "api", "apiKey"] as const;
  const record = parsed as Record<string, unknown>;
  const invalid = fields.filter((key) => typeof record[key] !== "string" || !record[key]);
  if (invalid.length > 0) throw new Error(`invalid model config fields: ${invalid.join(", ")}`);
  return parsed as ModelConfig;
}

export function createIsolation(config: ModelConfig): { root: string; env: NodeJS.ProcessEnv } {
  const { provider, model, baseUrl, api, apiKey } = config;
  const models = { providers: { [provider]: { baseUrl, api, apiKey, models: [{ id: model }] } } };
  const settings = { defaultProvider: provider, defaultModel: model, enableInstallTelemetry: false };
  const root = mkdtempSync(resolve(tmpdir(), "astesia-pi-"));
  const agentDir = join(root, "agent");
  const tmpDir = join(root, "tmp");
  try {
    mkdirSync(agentDir, { mode: 0o700 });
    mkdirSync(tmpDir, { mode: 0o700 });
    writeFileSync(join(agentDir, "models.json"), JSON.stringify(models), { mode: 0o600 });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings), { mode: 0o600 });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return { root, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, TMPDIR: tmpDir, PI_OFFLINE: "1" } };
}
