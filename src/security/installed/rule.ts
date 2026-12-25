/** The entries of "neverSend": which names they keep on this computer. */

/** "npm/@acme/ui" -> "@acme/ui": what the entries name. */
export const plainName = (name: string): string => name.slice(name.indexOf('/') + 1);

/** "@acme/*", "acme/x", and "@acme" for everything of it. */
export function ruleOf(pattern: string): (name: string) => boolean {
  const text = pattern.trim().replace(/\/+$/, '').toLowerCase();
  const [start, ...rest] = text.split('*');
  if (rest.length === 0) return (name) => name.toLowerCase() === text || name.toLowerCase().startsWith(`${text}/`);
  const end = rest.pop()!;
  // part after part, each at its first place: a regular expression would try every place of every star
  return (given) => {
    const name = given.toLowerCase();
    if (!name.startsWith(start)) return false;
    let from = start.length;
    for (const part of rest) {
      const at = name.indexOf(part, from);
      if (at < 0) return false;
      from = at + part.length;
    }
    return name.length - end.length >= from && name.endsWith(end);
  };
}
