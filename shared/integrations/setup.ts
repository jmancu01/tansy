// Optional integration authoring. Runtime tools never discover new providers.
export const setupTools = [] as const;
export const setupQuestions = {};
export const setupInstructions = (_cloud: boolean) =>
  "Use only existing connections and their listed actions. Never ask for credentials.\n\n";
