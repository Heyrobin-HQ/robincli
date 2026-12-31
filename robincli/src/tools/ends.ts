/**
 * Git's Bash on Windows has a sed and an awk that read files as text: every CR is gone from what they write, so one word
 * changed with sed -i changes every line of a Windows file. Both have a switch that leaves the bytes alone. It is set when
 * they write a file. What they print for the model stays as it was, so a pattern that ends in $ still fits such a line.
 *
 * With that switch the CR belongs to the line: s/$/;/ puts the sign behind it, and s/;$// finds nothing. So sed -i goes over a
 * file whose lines all end in CR LF without the switch, and the CRs come back behind it. Not when the command names a CR.
 *
 * perl -i, cat, head, tail, sort, tr and > keep a CR. grep -v x a > b does not, and is left as it is.
 */
const KEEP = [
  String.raw`robin_writes() { [[ -f /dev/stdout || " $*" =~ [[:space:]](-[nrEsuzb]*i|--in-place|--include=?inplace) ]]; }`,
  // Copies each file whose lines all end in CR LF to $1 with its number and "_", and prints the numbers. It fails when one has both kinds.
  String.raw`robin_copies() { local to=$1; shift; LC_ALL=C /usr/bin/awk -v BINMODE=3 -v to="$to" 'FNR == 1 { is = RT && /\r$/ } RT && (/\r$/ ? !is : is) { exit 1 } is { printf "%s%s", $0, RT > (to ARGIND "_") } ENDFILE { if (is) { close(to ARGIND "_"); print ARGIND } is = 0 }' "$@"; }`,
  // Whether the CR may be left out of what sed sees. Not where a copy to keep gets a name of its own, or `set -f` hides it here. No double backslash here: one can get lost on the way to Bash, and then every r is a CR.
  String.raw`robin_nocr() { [[ " $*" =~ [[:space:]](-[nrEsuz]*i|--in-place) && ! " $*" =~ [[:space:]](-[nrEsuz]*b|--binary) && "$*" != *$'\x5c'[rxod]* && "$*" != *$'\r'* && $- != *f* && ! " $*" =~ [[:space:]](-[nrEsuz]*i|--in-place=)[^[:space:]]*[*/] && -x /usr/bin/unix2dos ]]; }`,
  // The copies are changed and then put in place in one go, so a program that watches the folder sees one change, and never plain ends.
  [
    `robin_sed() { local f n had to="\${ROBIN_SHELLS-}/$BASHPID.sed" IFS=$' \\n'; local -a all=("$@") own=() at=() put=();`,
    `if [[ -d \${ROBIN_SHELLS-} ]] && robin_nocr "$@"; then for n in "\${!all[@]}"; do f=\${all[n]}; if [[ -f $f ]]; then [[ $f == /* || $f == ?:* ]] || f=./$f; own+=("$f"); at+=("$n"); fi; done; fi;`,
    `if [[ \${own[0]-} ]] && had=$(robin_copies "$to" "\${own[@]}") && [[ $had ]]; then`,
    `for n in $had; do all[at[n-1]]=$to\${n}_; put+=("$to\${n}_" "\${own[n-1]}"); done; /usr/bin/sed "\${all[@]}" && f=0 || f=$?; /usr/bin/unix2dos -q -f -F -n "\${put[@]}";`,
    `for n in $had; do for had in "$to\${n}_"?*; do [[ ! -f $had ]] || /usr/bin/mv -f "$had" "\${own[n-1]}\${had#"$to\${n}_"}"; done; done; /usr/bin/rm -f "$to"*; return $f; fi;`,
    `[[ ! \${had-} && ! -f "$to"1_ ]] || /usr/bin/rm -f "$to"*; /usr/bin/sed -b "$@"; }`,
  ].join(" "),
  `sed() { if robin_writes "$@"; then robin_sed "$@"; else /usr/bin/sed "$@"; fi; }`,
  `awk() { if robin_writes "$@"; then /usr/bin/awk -v BINMODE=3 "$@"; else /usr/bin/awk "$@"; fi; }`,
].join("; ");

/** The same for whoever starts them without this shell, such as xargs, find -exec and scripts. */
export const KEEPERS: Record<string, string> = Object.fromEntries(["sed", "awk"].map((name) => [name, `#!/usr/bin/bash\n${KEEP}\n${name} "$@"\n`]));

/** Goes before each command. `folder` holds the keepers. */
export function keepEnds(folder: string): string {
  const path = folder.replaceAll("\\", "/").replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`);
  return `export PATH='${path.replaceAll("'", `'\\''`)}':"$PATH"; ${KEEP}`;
}
