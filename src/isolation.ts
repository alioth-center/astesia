export type ModelConfig = {
  provider: string;
  model: string;
  baseUrl: string;
  api: string;
  apiKey: string;
};

export function readModelConfig(path: string): ModelConfig {
  // TODO(skeleton): readModelConfig
  throw new Error("TODO(skeleton): readModelConfig");
}

export function createIsolation(config: ModelConfig): { root: string; env: NodeJS.ProcessEnv } {
  // TODO(skeleton): createIsolation
  throw new Error("TODO(skeleton): createIsolation");
}
