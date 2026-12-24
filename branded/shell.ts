import "../extension/ui/ui.css";
import "../extension/ui/ui.js";
import "./shell.css";
import type { Shell } from "./app";

type Ui = {
  busy(button: HTMLElement, work: Promise<unknown>): Promise<unknown>;
  toast(text: string, options?: { tone?: string }): void;
  confirm(options: {
    title: string;
    body: string;
    action: string;
    tone?: string;
  }): Promise<boolean>;
};
const { __ui } = globalThis as unknown as {
  __ui: {
    mount(root: HTMLElement, options: { theme: Partial<Shell["theme"]> }): Ui;
  };
};

export const get = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

// Each page carries the brand's name, icon and colors. The icon is only ever
// an image, where Chrome runs no script of it.
export function dress(
  shell?: Pick<Shell, "name" | "icon"> & Partial<Pick<Shell, "theme">>,
) {
  if (shell) document.title = shell.name;
  for (const logo of document.querySelectorAll<HTMLImageElement>(".logo")) {
    logo.hidden = !shell;
    if (shell) logo.src = shell.icon ?? "/icon.svg";
  }
  return __ui.mount(document.body, { theme: shell?.theme ?? {} });
}
