/**
 * The list of the person's skills for the model. It goes out with every request, and somebody with a hundred skills would
 * pay for twenty thousand tokens each time. So a list that is too long names the skills only; their text loads on use.
 */
import { basename, dirname, relative } from "node:path";

type Skill = { name: string; description: string; filePath: string };

/** About 1,500 tokens. test/budget.test.ts counts them for real. */
const MAX_LETTERS = 4_800;
export const PROJECTS = "What came with this project for special kinds of work in it. When one fits the task, read its file first: <name>/SKILL.md in the folder named above it.";
const HEAD = "The user's own instructions for special kinds of work. When one fits the task, read its file first: <name>/SKILL.md in the folder named above it.";

export function skillList(skills: readonly Skill[], head = HEAD): string {
  const byFolder = Map.groupBy(skills, (skill) => dirname(dirname(skill.filePath)));
  const label = (skill: Skill, folder: string) => {
    const usual = basename(skill.filePath) === "SKILL.md" && basename(dirname(skill.filePath)) === skill.name;
    return usual ? skill.name : `${skill.name} (${relative(folder, skill.filePath).replaceAll("\\", "/")})`;
  };
  const list = (lines: (folder: string, group: readonly Skill[]) => string) => [head, ...[...byFolder].map(([folder, group]) => `In ${folder.replaceAll("\\", "/")}:\n${lines(folder, group)}`)].join("\n");
  const full = list((folder, group) => group.map((skill) => `- ${label(skill, folder)}: ${skill.description}`).join("\n"));
  if (full.length <= MAX_LETTERS) return full;
  const names = list((folder, group) => group.map((skill) => label(skill, folder)).join(", "));
  // The person can still start the ones that don't fit with /name.
  return names.length <= MAX_LETTERS ? names : names.slice(0, names.lastIndexOf(",", MAX_LETTERS));
}
