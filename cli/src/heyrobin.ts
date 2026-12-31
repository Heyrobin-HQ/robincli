/** The heyrobin command by itself, with the agent on HeyRobin's server. */
import { runAgentTurn } from "./agent-turn.ts";
import { type App, HEYROBIN } from "./http.ts";

export const WITH_AGENT: App = { ...HEYROBIN, agent: runAgentTurn };
