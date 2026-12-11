// A cut title doesn't end on a word that only leads into the next one ("…judges and").
const dangling = /(?:\s+(?:and|or|but|the|a|an|of|to|in|on|at|for|with|from|by|about|is|are|was|were|the way|over|under|into|onto|upon|across|through|during|between|among|around|behind|beyond|above|below|against|along|toward|towards|within|without|than|as|via|that|every|each|these|those|my|our|your|their|his|her|its|very|setiap|para|sebuah|seorang|dan|atau|tetapi|serta|yang|di|ke|untuk|dengan|kepada|daripada|tentang|mengenai|bahawa))+$|(?:以及|而且|并且|或者|和|及|与|或|的)+$/iu;

/** A title cut, with no ellipsis, at its last comma within about 40 characters (an opening full of names and
 * honorifics), else at the last word that fits. */
export function shortTitle(line: string, limit = 40): string {
  const text = line.trim().replace(/[.。]$/u, "");
  const characters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(part => part.segment);
  if (characters.length <= limit) return text;
  const fits = characters.slice(0, limit + 1).join("");
  const comma = Math.max(...[",", "，", "、"].map(mark => fits.lastIndexOf(mark)));
  if (comma > 0) { const cut = fits.slice(0, comma).trim(); return cut.replace(dangling, "") || cut; }
  let title = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
    if ([...(title + segment)].length > limit) break;
    title += segment;
  }
  const cut = (title.trim() || characters.slice(0, limit).join("")).replace(/[\s,;:，；：、\-–—]+$/u, "");
  return cut.replace(dangling, "") || cut;
}

/** A copy's name split into the name it copies and its "(copy 2)". */
export function copyParts(name: string): { base: string; tag: string } | undefined {
  const [, base, tag] = /^(.*\S) (\(copy(?: \d+)?\))$/u.exec(name) ?? [];
  return base && tag ? { base, tag } : undefined;
}

/** A name as a notice quotes it: whole when short, else cut at a word with "…", so a notice stays a line or two.
 *  A copy keeps its "(copy 2)", so the notice can't be read as being about the original. */
export function noticeName(name: string): string {
  const parts = copyParts(name);
  if (parts) return `${noticeName(parts.base)} ${parts.tag}`;
  // Shorter than a title's 40: on a phone a notice quoting a long name would run to four lines.
  const short = shortTitle(name, 30);
  return short === name.trim().replace(/[.。]$/u, "") ? name : `${short}…`;
}
