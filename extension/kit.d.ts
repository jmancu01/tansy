export const I: Record<
  | "gear"
  | "more"
  | "retry"
  | "search"
  | "plug"
  | "check"
  | "chip"
  | "clock"
  | "code"
  | "copy"
  | "down"
  | "edit"
  | "left"
  | "page"
  | "plus"
  | "right"
  | "side"
  | "spark"
  | "stop"
  | "text"
  | "tool"
  | "up"
  | "x",
  string
>;
export const sp: { mark: (size: number) => string };
export const claudeMark: (size: number) => string;
export const gptMark: (size: number) => string;
export const vercelMark: (size: number) => string;
