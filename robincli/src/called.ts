/**
 * What the person typed to get here. Where another program is called robin, this one is opened as heyrobin, and then
 * every sentence with a command in it has to name the one that works. The starters say it (starter/robin.rs, install/npm.rs, install/robin.sh, and what
 * install/postinstall.cjs writes).
 * A starter from before 0.2.0 says robincode.
 */
const name = process.env.ROBINCODE_NAME;
export const CALLED = name === "heyrobin" || name === "robincode" ? name : "robin";
