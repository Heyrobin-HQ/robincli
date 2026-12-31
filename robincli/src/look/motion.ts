import { execFile } from "node:child_process";
import { ofWindows } from "../../../cli/src/programs.ts";

const QUESTIONS: Partial<Record<NodeJS.Platform, { file: string; args: string[]; wantsLess(answer: string): boolean }>> = {
  // The fifth byte holds the "Animation effects" switch of Windows' accessibility settings.
  win32: { file: ofWindows("reg.exe"), args: ["query", "HKCU\\Control Panel\\Desktop", "/v", "UserPreferencesMask"], wantsLess: (answer) => (Number.parseInt(/REG_BINARY\s+[0-9A-F]{8}([0-9A-F]{2})/i.exec(answer)?.[1] ?? "02", 16) & 2) === 0 },
  darwin: { file: "defaults", args: ["read", "com.apple.universalaccess", "reduceMotion"], wantsLess: (answer) => answer.trim() === "1" },
  linux: { file: "gsettings", args: ["get", "org.gnome.desktop.interface", "enable-animations"], wantsLess: (answer) => answer.trim() === "false" },
};

/** Whether the person asked their system for less motion. Where it can't be asked, nothing is answered and the last wish stays. */
export function prefersLessMotion(answer: (less: boolean) => void) {
  const question = QUESTIONS[process.platform];
  const said = process.env.REDUCED_MOTION;
  if (said) answer(said !== "0");
  else if (question) execFile(question.file, question.args, { windowsHide: true, timeout: 2000 }, (error, output) => {
    if (!error) answer(question.wantsLess(output));
  });
}
