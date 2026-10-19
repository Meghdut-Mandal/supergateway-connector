/**
 * Copy text to the system clipboard, with no native dependencies.
 *
 * Uses the platform's standard tool (the one a user would reach for in a
 * shell): `pbcopy`, `clip`, `wl-copy`, `xclip` or `xsel`. Returns `false`
 * when none is available instead of throwing, so the UI can report it.
 */
import { spawn } from "bun";

/** Clipboard commands to try, in order, for the current platform. */
function candidates(): string[][] {
  switch (process.platform) {
    case "darwin":
      return [["pbcopy"]];
    case "win32":
      return [["clip"]];
    default:
      return [
        ["wl-copy"],
        ["xclip", "-selection", "clipboard"],
        ["xsel", "--clipboard", "--input"],
      ];
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  for (const command of candidates()) {
    try {
      const proc = spawn(command, { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
      proc.stdin.write(text);
      proc.stdin.flush();
      proc.stdin.end();
      const code = await proc.exited;
      if (code === 0) return true;
    } catch {
      // Command missing (ENOENT) or failed; try the next candidate.
    }
  }
  return false;
}
