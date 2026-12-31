/** What the person picked. Their model and effort stay picked; a plan's default only fills in what they left open. */
import { readFileSync } from "node:fs";
import { writeWhole } from "../files.ts";
import type { Level } from "./defaults.ts";
import { keepsNothing, type Profile } from "./profiles.ts";

const RECENT = 3;
type Picks = { model?: string; recent?: string[]; efforts: Record<string, Level> };

function read(file: string): Picks {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Picks>;
    const recent = Array.isArray(raw.recent) ? [...new Set(raw.recent.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(0, RECENT) : undefined;
    return { ...(typeof raw.model === "string" ? { model: raw.model } : {}), ...(recent?.length ? { recent } : {}), efforts: raw.efforts && typeof raw.efforts === "object" ? raw.efforts : {} };
  } catch {
    return { efforts: {} };
  }
}

export class Choices {
  private picks: Picks;
  /** What was picked since this program started. */
  private last: string | undefined;
  private readonly file: string;
  private readonly keep: boolean;

  /** Without `keep` a pick holds for this chat only. */
  constructor(file: string, keep = true) {
    this.file = file;
    this.keep = keep;
    this.picks = read(file);
  }

  get hasModel(): boolean {
    return this.picks.model !== undefined;
  }

  get recent(): readonly string[] {
    return this.picks.recent ?? (this.picks.model ? [this.picks.model] : []);
  }

  /** The picked model while HeyRobin still serves it and `isOffered` to this account, else the plan's. One that keeps nothing never gives way like that: the chat says what it needs. */
  model(profiles: readonly Profile[], planModel: string, isOffered: (profile: Profile) => boolean = () => true): string {
    const picked = profiles.find(({ id }) => id === this.picks.model);
    if (picked && (keepsNothing(picked.id) || isOffered(picked))) return picked.id;
    if (profiles.some(({ id }) => id === planModel)) return planModel;
    // The usual model has left the list. Pi would take the first one there is, which is the dearest.
    const cheapest = profiles.filter((profile) => profile.order !== null && !keepsNothing(profile.id) && isOffered(profile)).sort((a, b) => a.price.output - b.price.output)[0];
    return cheapest?.id ?? planModel;
  }

  /** What the person wants a new chat on, if they ever said so. `isNamed`: they named a model when they started this program, which counts until they pick one in it. */
  wish(isNamed: boolean): string | undefined {
    return this.last ?? (isNamed ? undefined : this.picks.model);
  }

  effort(profile: Profile): Level | null {
    const picked = this.picks.efforts[profile.id];
    return picked && profile.effort.levels.includes(picked) ? picked : profile.effort.default;
  }

  pickModel(id: string) {
    this.last = id;
    this.remember(id, true);
  }

  /** A resumed chat or --model counts for the list, without changing tomorrow's default. */
  used(id: string) {
    if (this.keep) this.remember(id, false);
  }

  private remember(id: string, picked: boolean) {
    if (this.keep) this.picks = read(this.file);
    const recent = [id, ...this.recent.filter((other) => other !== id)].slice(0, RECENT);
    if ((picked && id !== this.picks.model) || this.recent[0] !== id) this.save({ ...this.picks, ...(picked ? { model: id } : {}), recent });
  }

  /** Going back to the default forgets the pick, so a better default reaches this person too. */
  pickEffort(profile: Profile, level: Level) {
    if (this.keep) this.picks = read(this.file);
    if (level === this.effort(profile)) return;
    const { [profile.id]: _old, ...efforts } = this.picks.efforts;
    this.save({ ...this.picks, efforts: level === profile.effort.default ? efforts : { ...efforts, [profile.id]: level } });
  }

  private save(picks: Picks) {
    this.picks = picks;
    if (this.keep) writeWhole(this.file, JSON.stringify(picks, null, 2));
  }
}
