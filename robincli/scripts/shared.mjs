// What RobinCLI has in common with the web product. The web product's file is the one to change: the build copies it, and
// a test fails when the copy here is another one.
import { copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "../web");

/** Theirs and ours. Empty where RobinCLI's folder stands alone. */
export const shared = (existsSync(web)
  ? [
      ["src/lib/work-runtime/secret-detect.ts", "src/tools/secret-detect.ts"],
      ["public/licenses/gitleaks.txt", "licences/gitleaks.txt"],
    ]
  : []
).map(([theirs, ours]) => [join(web, theirs), join(root, ours)]);

export const copyShared = () => {
  for (const [theirs, ours] of shared) copyFileSync(theirs, ours);
};
