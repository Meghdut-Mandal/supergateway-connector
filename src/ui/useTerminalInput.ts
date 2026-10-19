/**
 * Raw terminal input: keyboard + mouse.
 *
 * Ink has no mouse support, so we enable SGR mouse reporting ourselves and
 * parse the escape sequences off stdin. Keyboard is parsed here too (rather
 * than via `useInput`) so the two never fight over the same sequences.
 */
import { useEffect, useRef } from "react";
import { useStdin, useStdout } from "ink";

const ENABLE_MOUSE = "\u001b[?1000h\u001b[?1006h";
const DISABLE_MOUSE = "\u001b[?1000l\u001b[?1006l";

/** Terminal detection that works whether `stdout` is a WriteStream or a pipe. */
function isTty(stream: NodeJS.WritableStream | undefined): boolean {
  return Boolean((stream as { isTTY?: boolean } | undefined)?.isTTY);
}

const MOUSE_RE = /\u001b\[<(\d+);(\d+);(\d+)([Mm])/g;

export type KeyName =
  | "up"
  | "down"
  | "left"
  | "right"
  | "pageup"
  | "pagedown"
  | "home"
  | "end"
  | "enter"
  | "space"
  | "escape"
  | "tab"
  | "backspace"
  | "ctrl-c"
  | "char";

export interface KeyEvent {
  name: KeyName;
  char?: string;
}

export interface TerminalInputHandlers {
  onKey?: (event: KeyEvent) => void;
  /** Button-1 press at 1-based column/row. */
  onClick?: (x: number, y: number) => void;
  /** Wheel: -1 = up, 1 = down. */
  onWheel?: (direction: -1 | 1) => void;
}

export function useTerminalInput(handlers: TerminalInputHandlers) {
  const { stdin, setRawMode, isRawModeSupported } = useStdin();
  const { stdout } = useStdout();
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const interactive = isTty(stdout);
    if (interactive) {
      if (isRawModeSupported) setRawMode(true);
      stdout?.write(ENABLE_MOUSE);
    }
    return () => {
      if (interactive) {
        stdout?.write(DISABLE_MOUSE);
        if (isRawModeSupported) setRawMode(false);
      }
    };
  }, [stdin, stdout, setRawMode, isRawModeSupported]);

  useEffect(() => {
    if (!stdin || !isTty(stdout)) return;
    const onData = (chunk: Buffer | string) => {
      const handlers = handlersRef.current;
      let text = typeof chunk === "string" ? chunk : chunk.toString("utf8");

      // 1. Mouse events.
      text = text.replace(MOUSE_RE, (_match, code: string, x: string, y: string, kind: string) => {
        const button = Number(code);
        const column = Number(x);
        const row = Number(y);
        if (kind === "M") {
          if (button === 64) handlers.onWheel?.(-1);
          else if (button === 65) handlers.onWheel?.(1);
          else if ((button & 3) === 0 && button < 64) handlers.onClick?.(column, row);
        }
        return "";
      });

      // 2. Keyboard.
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === "\u001b") {
          const rest = text.slice(i + 1);
          const seq = matchEscape(rest);
          if (seq) {
            handlers.onKey?.({ name: seq.name as KeyName });
            i += seq.length;
            continue;
          }
          handlers.onKey?.({ name: "escape" });
          continue;
        }
        if (ch === "\u0003") {
          handlers.onKey?.({ name: "ctrl-c" });
          continue;
        }
        if (ch === "\r" || ch === "\n") {
          handlers.onKey?.({ name: "enter" });
          continue;
        }
        if (ch === "\t") {
          handlers.onKey?.({ name: "tab" });
          continue;
        }
        if (ch === "\u007f" || ch === "\b") {
          handlers.onKey?.({ name: "backspace" });
          continue;
        }
        if (ch === " ") {
          handlers.onKey?.({ name: "space", char: " " });
          continue;
        }
        if (ch >= " ") handlers.onKey?.({ name: "char", char: ch });
      }
    };

    stdin.on("data", onData);
    return () => {
      stdin.off("data", onData);
    };
  }, [stdin, stdout]);
}

const ESCAPES: Array<[string, KeyName]> = [
  ["[A", "up"],
  ["[B", "down"],
  ["[C", "right"],
  ["[D", "left"],
  ["[H", "home"],
  ["[F", "end"],
  ["[1~", "home"],
  ["[4~", "end"],
  ["[5~", "pageup"],
  ["[6~", "pagedown"],
  ["OA", "up"],
  ["OB", "down"],
  ["OC", "right"],
  ["OD", "left"],
];

function matchEscape(rest: string): { name: KeyName; length: number } | undefined {
  for (const [seq, name] of ESCAPES) {
    if (rest.startsWith(seq)) return { name, length: seq.length };
  }
  return undefined;
}
