/** The CLI's version. A test keeps it equal to package.json's. */
export const VERSION = "0.1.0";

/**
 * Which build this is. A test build never looks for updates on npm, where
 * the CLI isn't published: testers update by installing the next file they're given.
 */
export const CHANNEL: "test" | "release" = "release";
