/** What the look remembers between chats, in one small file: ~/.robincode/look.json. */
import { readFileSync } from "node:fs";
import { writeWhole } from "../files.ts";
import { isThemeId, type ThemeId } from "./themes.ts";

type Values = {
  /** The theme the person keeps. Absent until they chose once. */
  theme?: ThemeId;
  /** The system asked for less motion the last time we looked. Asking takes a new process, so a start never waits for it. */
  still: boolean;
  /** "off" keeps the bird away. */
  robin: "on" | "off";
  palette?: boolean;
};

export class LookSettings {
  private values: Values = { still: false, robin: "on" };
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      this.values = { ...(isThemeId(saved.theme) ? { theme: saved.theme } : {}), still: saved.still === true, robin: saved.robin === "off" ? "off" : "on", ...(saved.palette === true ? { palette: true } : {}) };
    } catch {
      // The first start, or a damaged file.
    }
  }

  get theme(): ThemeId | undefined {
    return this.values.theme;
  }
  get still(): boolean {
    return this.values.still;
  }
  get robin(): "on" | "off" {
    return this.values.robin;
  }
  get palette(): boolean {
    return this.values.palette === true;
  }

  save(change: Partial<Values>): void {
    const next = { ...this.values, ...change };
    if (JSON.stringify(next) === JSON.stringify(this.values)) return;
    this.values = next;
    try {
      writeWhole(this.file, `${JSON.stringify(next, null, 2)}\n`);
    } catch {
      // It still holds until this window closes.
    }
  }
}
