/** The help of `lay security`, apart from its code so that `lay help` loads none of it. */
export const SECURITY_USAGE = `  lay security [dir] [--format text|md|json] [--json] [--online on|off] [--daily on|off]
               [--fail-on malware|exploited|critical|high]
               [--accept-unchecked <package or file>]... [--out <dir>] [--config <file>] [--exclude <x>]...
      installed npm and PHP packages with known vulnerabilities, read from the lockfiles
      asks OSV, Packagist and CISA online, and only after a yes; it says first what is sent to whom
      --online on: that yes without the question, for CI. --online off: take it back, show the last answer
      a name that was held back until now is never sent by --online on: answer the question in a terminal
      --daily off: do not ask again by itself once a day while the page of "lay serve" is open; on: do
      --fail-on: exit 1 when there is a finding at or above this level; exit 2 when there is no answer, an old
      one, or something that was not checked and not accepted by its name
      names that must never be sent: "security": {"neverSend": ["@acme/*"]} in lay.config.json
`;
