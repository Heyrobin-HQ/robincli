/**
 * Whose machine it is. A genuine machine that runs genuine software can still be somebody else's, so Phala's gateway has
 * to be one of Phala's own published releases: the software, the app it belongs to and the key server its keys come from,
 * all three as measured into the quote. The releases are a list (server/private/phala-releases.ts keeps it); the app and
 * the key server stand here, because a change of either is a decision and not an update.
 */

/** `name`: Phala's name for the release. `composeHash`: the SHA-256 of its app_compose.json. */
export type PhalaRelease = { name: string; composeHash: string };

/** The gateway's app at Phala, the address of its contract, the same in every release. */
export const PHALA_APP_ID = "6d86f66284694c6aa0db98edcf538248aeb3f10f";
/** The public key of the key server that gives the gateway its keys, and only to this app's own releases. */
export const PHALA_KEY_SERVER =
  "3059301306072a8648ce3d020106082a8648ce3d03010703420004ea1c6e8bc884ba04d64ca8ffe6ceb7d9e23d8e85fb261f31e31dd60bde7a28181ce327c6989d3263a2ca9abbe81dfa218dd7027df22eab479176396b0f4c637e";

/** What the machine measured of itself before it was ready, by the event's name; every value it logged under it. */
export type Measured = ReadonlyMap<string, readonly string[]>;

function keyServerOf(payloadHex: string): string {
  const bytes = Uint8Array.from(payloadHex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  const provider = JSON.parse(new TextDecoder().decode(bytes)) as { name?: unknown; id?: unknown } | null;
  return provider?.name === "kms" && typeof provider.id === "string" ? provider.id.toLowerCase() : "";
}

/** The release these measurements belong to. Throws when they are of no release on the list. The caller has checked them against the quote. */
export function releaseOf(measured: Measured, releases: readonly PhalaRelease[]): PhalaRelease {
  const only = (event: string) => {
    const [value, ...more] = measured.get(event) ?? [];
    if (value === undefined || more.length) throw new Error(`The event log names ${more.length ? "more than one" : "no"} ${event}`);
    return value;
  };
  const composeHash = only("compose-hash");
  if (only("app-id") !== PHALA_APP_ID) throw new Error(`App ${only("app-id")} is not Phala's gateway`);
  if (keyServerOf(only("key-provider")) !== PHALA_KEY_SERVER) throw new Error("The gateway's keys come from another key server");
  const release = releases.find((known) => known.composeHash === composeHash);
  if (!release) throw new Error(`Compose hash ${composeHash} is not a published release`);
  return release;
}

/** The list as the server sends it. Anything else is no list, and then no machine is on it. */
export function releasesOf(sent: unknown): PhalaRelease[] {
  const list = (sent as { releases?: unknown } | null)?.releases;
  if (!Array.isArray(list)) return [];
  return (list as (Partial<PhalaRelease> | null)[]).flatMap((entry) =>
    typeof entry?.name === "string" && typeof entry.composeHash === "string" && /^[0-9a-f]{64}$/.test(entry.composeHash)
      ? [{ name: entry.name, composeHash: entry.composeHash }] : []);
}
