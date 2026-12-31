/** Per-message agent instructions and read-only calls must survive tool loops, but stop with that message. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { commandIn } from "../tools/invocation.ts";

type Scope = { instructions: string; readOnly: boolean; separate?: boolean };
const reads = new Set(["read", "grep", "find", "ls"]);

export class CommandScope {
  private waiting = new Map<string, Scope>();
  private active?: Scope;

  readonly forMessage = (body: string, instructions: string, readOnly: boolean): void => {
    this.waiting.set(body, { instructions, readOnly, separate: readOnly });
  };

  /** Before the other tool handlers. The list shown to the model alone cannot prevent a write. */
  readonly watch = (pi: ExtensionAPI): void => {
    const clear = () => {
      this.active = undefined;
      this.waiting.clear();
    };
    pi.on("session_start", clear);
    pi.on("agent_settled", clear);
    pi.on("session_shutdown", clear);
    pi.on("message_start", ({ message }) => {
      if (message.role !== "user") return;
      const content = message.content;
      const text = (typeof content === "string" ? content : content.find((part) => part.type === "text")?.text ?? "").trim();
      this.active = this.waiting.get(text);
      this.waiting.delete(text);
      if (/^\/review(?:\s|$)/.test(commandIn(text)?.words ?? "")) this.active = { instructions: "", readOnly: true };
    });
    pi.on("tool_call", ({ toolName }) => {
      if (this.active?.readOnly && !reads.has(toolName)) return { block: true, reason: "This message is read only." };
      return undefined;
    });
  };

  /** After steady has assembled the current tool list. Never change the tools or instructions stored in the chat. */
  readonly apply = (pi: ExtensionAPI): void => {
    pi.on("context_with_system", ({ messages }) => {
      const active = this.active;
      const [head, ...rest] = messages;
      if (!active || head?.role !== "system") return undefined;
      const toolsAdded = active.readOnly ? head.toolsAdded?.filter((tool) => reads.has(tool.name)) : head.toolsAdded;
      const lead = { ...head, toolsAdded };
      if (active.separate) {
        const at = rest.findLastIndex((message) => message.role === "user");
        return { messages: [{ ...lead, content: "Read the project and answer the task. You can only read files.", sections: { agent: active.instructions } }, ...rest.slice(Math.max(0, at))] };
      }
      if (active.instructions) lead.sections = { ...head.sections, agent: active.instructions };
      return { messages: [lead, ...rest] };
    });
  };
}
