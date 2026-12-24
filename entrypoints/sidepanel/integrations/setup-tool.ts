import type { ToolReply } from "../../../shared/protocol";
import type { SetupHelpers, ToolContext } from "../tools";

export async function setupTool(
  _name: string,
  _input: Record<string, unknown>,
  _context: ToolContext,
  _helpers: SetupHelpers,
): Promise<ToolReply | undefined> {
  return undefined;
}
