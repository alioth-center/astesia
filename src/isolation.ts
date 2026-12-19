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
  try { raw = readFileSync(path, "utf8"); } catch { throw new Error("无法读取模型配置"); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("模型配置不是合法 JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("模型配置必须是 JSON 对象");
  }
  const fields = ["provider", "model", "baseUrl", "api", "apiKey"] as const;
  const record = parsed as Record<string, unknown>;
  const invalid = fields.filter((key) => typeof record[key] !== "string" || !record[key]);
  if (invalid.length > 0) throw new Error(`模型配置字段无效: ${invalid.join(", ")}`);
  const { provider, model, baseUrl, api, apiKey } = parsed as ModelConfig;
  return { provider, model, baseUrl, api, apiKey };
}

export function createIsolation(config: ModelConfig): { root: string; env: NodeJS.ProcessEnv } {
  const { provider, model, baseUrl, api, apiKey } = config;
  const models = { providers: { [provider]: { baseUrl, api, apiKey, models: [{ id: model }] } } };
  const settings = { defaultProvider: provider, defaultModel: model, enableInstallTelemetry: false };
  const root = mkdtempSync(resolve(tmpdir(), "astesia-pi-"));
  const agentDir = join(root, "agent"), tmpDir = join(root, "tmp");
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
