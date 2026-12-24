export type InferenceInput = { prompt: string; system?: string };
export type InferenceContext = {
  settings: {
    provider?: string;
    account?: string;
    model?: string;
    cloud?: { url: string; token: string };
    apiKey?: string;
    apiModel?: string;
    baseUrl?: string;
  };
  signal?: AbortSignal;
};
