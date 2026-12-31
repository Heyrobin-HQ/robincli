/** Names and ids of tool calls that every maker takes back, so a chat can go on with any model. */
const FITS = /^[\w-]{1,64}$/;

/** A name that is not on offer is answered with an error. In the history a name that no maker takes would end the chat. */
export const safeName = (name: string, tools: string[]): string => (tools.includes(name) || FITS.test(name) ? name : name.replace(/[^\w-]+/g, "_").slice(0, 64) || "unnamed");

/** What an id is known by with every maker. Pi keeps a second one behind the bar for GPT, and shortens long ones. */
export const idKey = (id: string): string => id.split("|")[0]!.replace(/[^\w-]/g, "_").slice(0, 40);

/** The id, or a new one when it is missing, can't be sent or was used before in this chat. `used` holds their keys. */
export function ownId(id: string, used: Set<string>): string {
  const key = idKey(id);
  const behind = id.includes("|") ? id.slice(id.indexOf("|")) : "";
  let own = /^[!-~]{1,64}(\||$)/.test(id) ? id : key + behind;
  for (let n = 2; !idKey(own) || used.has(idKey(own)); n++) own = `${key.slice(0, 32) || "call"}_${n}${behind}`;
  used.add(idKey(own));
  return own;
}

export const unknownTool = (name: string, tools: string[]): string => `There is no tool called ${name}, so nothing ran. The tools are ${tools.join(", ")}.`;
