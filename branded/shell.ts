import "../extension/ui/ui.css";
import "../extension/ui/ui.js";
import "./shell.css";
import type { Shell } from "./load";

declare const __SHELL__: Shell;
export const shell = __SHELL__;

const { __ui } = globalThis as unknown as {
  __ui: {
    mount(
      root: HTMLElement,
      options: { theme: Shell["theme"] },
    ): { busy(button: HTMLElement, work: Promise<unknown>): Promise<unknown> };
  };
};

export const get = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

// Both pages carry the brand's name, icon and colors.
export function dress() {
  document.title = shell.name;
  for (const logo of document.querySelectorAll<HTMLImageElement>(".logo"))
    logo.src = "/icon.svg";
  return __ui.mount(document.body, { theme: shell.theme });
}
