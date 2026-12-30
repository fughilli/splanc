/**
 * What to do about a schedule change a lamp missed while it was off (#2178), once it is
 * heard again. The lamps tell each rule's fingerprint (net/meshMember.ts), so the app can see
 * whether the lamp still has the version the change was made on. Pure.
 */

export type CatchUp =
  /** It has the current state already. */
  | "done"
  /** It still has the version from before: the current state can go there unasked. */
  | "send"
  /** It has something else (changed on it since), or its firmware does not tell: ask. */
  | "ask";

/** A rule's fingerprint on a lamp; null: the lamp has no such rule. */
export type RuleSum = number | null;

export function ruleSum(rules: ReadonlyMap<number, number> | null, id: number): RuleSum | undefined {
  return rules ? (rules.get(id) ?? null) : undefined;
}

/** `before`: the rule on the connected lamp just before the first missed change; `now`: on it
 * now; `there`: on the lamp that was off. undefined: not known. */
export function catchUp(before: RuleSum | undefined, now: RuleSum | undefined, there: RuleSum | undefined): CatchUp {
  if (now === undefined || there === undefined) return "ask";
  if (there === now) return "done";
  return before !== undefined && there === before ? "send" : "ask";
}
