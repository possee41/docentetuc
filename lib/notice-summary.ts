// Deterministic summary shortening for the public-source importer.
// The receiver's effective field limit is 8.000 UTF-16 code units; keep a
// safety margin for the abbreviation notice and never split a Unicode code point.
export const NOTICE_SUMMARY_FIELD_LIMIT = 8000;
export const NOTICE_SUMMARY_SAFETY_LIMIT = 7900;
export const NOTICE_SUMMARY_ABBREVIATED_NOTE =
  "Contenido abreviado. Consultá el documento oficial para acceder a la información completa.";

const takeHead = (text: string, budget: number) => {
  let result = "", used = 0;
  for (const character of text) {
    if (used + character.length > budget) break;
    result += character; used += character.length;
  }
  return result;
};

const takeTail = (text: string, budget: number) => {
  const characters = Array.from(text);
  let result = "", used = 0;
  for (let index = characters.length - 1; index >= 0; index--) {
    const character = characters[index];
    if (used + character.length > budget) break;
    result = character + result; used += character.length;
  }
  return result;
};

const cutHeadAtBoundary = (text: string) => {
  if (!text) return text;
  const paragraph = text.lastIndexOf("\n\n");
  if (paragraph >= Math.floor(text.length * 0.5)) return text.slice(0, paragraph);
  const whitespace = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"), text.lastIndexOf("\t"));
  if (whitespace >= Math.floor(text.length * 0.5)) return text.slice(0, whitespace);
  return text;
};

const cutTailAtBoundary = (text: string) => {
  if (!text) return text;
  const paragraph = text.indexOf("\n\n");
  if (paragraph > 0 && paragraph <= Math.floor(text.length * 0.5)) return text.slice(paragraph + 2);
  const space = text.search(/[ \n\t]/);
  if (space > 0 && space <= Math.floor(text.length * 0.5)) return text.slice(space + 1);
  return text;
};

/**
 * Returns `summary` unchanged when it fits the field. Otherwise keeps the
 * beginning and the end of the original summary (the end often contains dates,
 * requirements or designation data), inserts an explicit abbreviation notice
 * and guarantees the returned string is at most `limit` UTF-16 units.
 */
export function abbreviateNoticeSummary(summary: string, limit = NOTICE_SUMMARY_FIELD_LIMIT): string {
  if (summary.length <= limit) return summary;
  const notice = `\n\n${NOTICE_SUMMARY_ABBREVIATED_NOTE}\n\n`;
  const maximum = Math.min(limit, NOTICE_SUMMARY_SAFETY_LIMIT);
  const budget = maximum - notice.length;
  if (budget <= 0) return takeHead(summary, maximum);
  const headBudget = Math.ceil(budget * 0.6), tailBudget = budget - headBudget;
  let head = cutHeadAtBoundary(takeHead(summary, headBudget));
  let tail = cutTailAtBoundary(takeTail(summary, tailBudget));
  let result = `${head}${notice}${tail}`;
  if (result.length > maximum) {
    const excess = result.length - maximum;
    head = cutHeadAtBoundary(takeHead(head, Math.max(0, head.length - excess)));
    result = `${head}${notice}${tail}`;
  }
  if (result.length > maximum) {
    const excess = result.length - maximum;
    tail = takeTail(tail, Math.max(0, tail.length - excess));
    result = `${head}${notice}${tail}`;
  }
  return result;
}
