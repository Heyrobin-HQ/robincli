/**
 * A checkpoint per turn: what the agent changed and the conversation from before it, so /undo puts both back. Only a
 * file that is still as the agent left it is restored; one changed since is left alone and named. Local snapshots in
 * memory, not a version history.
 */
import type { AgentMessage } from "../agent-turn.ts";
import type { ChangeOp } from "./tools.ts";
import { FsError, type Workspace } from "./workspace.ts";

export type Checkpoint = { prompt: string; messagesBefore: AgentMessage[]; ops: ChangeOp[] };

export class Checkpoints {
  private readonly turns: Checkpoint[] = [];
  private current: Checkpoint | null = null;

  start(prompt: string, messagesBefore: AgentMessage[]): void {
    this.current = { prompt, messagesBefore: [...messagesBefore], ops: [] };
  }

  record(op: ChangeOp): void {
    this.current?.ops.push(op);
  }

  /** Ends the turn: kept when it changed something or ran at all, so /undo can also take back a turn's words. */
  end(): void {
    if (this.current) this.turns.push(this.current);
    this.current = null;
    if (this.turns.length > 50) this.turns.shift();
  }

  get changed(): ChangeOp[] {
    return [...this.turns.flatMap((turn) => turn.ops), ...(this.current?.ops ?? [])];
  }

  last(): Checkpoint | null {
    return this.turns.at(-1) ?? null;
  }

  pop(): Checkpoint | null {
    return this.turns.pop() ?? null;
  }

  clear(): void {
    this.turns.length = 0;
    this.current = null;
  }
}

async function current(ws: Workspace, path: string): Promise<{ content: string; crlf: boolean } | null> {
  try {
    const file = await ws.read(path);
    return file.encoding === "utf8" ? { content: file.content, crlf: file.crlf } : { content: "\u0000binary", crlf: false };
  } catch (error) {
    if (error instanceof FsError && error.code === "not_found") return null;
    throw error;
  }
}

/** Takes back a turn's changes, newest first. */
export async function undoChanges(ws: Workspace, ops: readonly ChangeOp[]): Promise<{ restored: string[]; kept: string[] }> {
  const restored: string[] = [];
  const kept: string[] = [];
  for (const op of [...ops].reverse()) {
    try {
      if (op.type === "write") {
        const now = await current(ws, op.path);
        if (now?.content !== op.after) {
          kept.push(`${op.path} (changed since)`);
          continue;
        }
        if (op.before === null) await ws.remove(op.path);
        else await ws.write(op.path, op.before, { mtimeMs: (await ws.read(op.path)).mtimeMs, crlf: now.crlf });
        restored.push(op.path);
      } else if (op.type === "move") {
        if (!(await ws.exists(op.to)) || (await ws.exists(op.from))) {
          kept.push(`${op.to} (moved or changed since)`);
          continue;
        }
        await ws.move(op.to, op.from);
        restored.push(`${op.to} → ${op.from}`);
      } else {
        for (const file of op.files) {
          if (await ws.exists(file.path)) {
            kept.push(`${file.path} (exists again)`);
            continue;
          }
          await ws.write(file.path, file.content, { mtimeMs: null, crlf: false });
          restored.push(file.path);
        }
        if (!op.complete) kept.push(`${op.path} (some of its files were too large to keep)`);
      }
    } catch (error) {
      kept.push(`${op.type === "move" ? op.to : op.path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  return { restored, kept };
}
