// Only a build with an authoring module offers a setup command.
export const commandName: string = "";
export function connectCommand(_draft: string): string | undefined {
  return undefined;
}
