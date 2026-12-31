// Pattern-based redaction of free text. It catches common formats only; it does not
// find names, street addresses or anything spelled out in words. The field allowlist
// in policy.mjs is the stronger control.

const KEY_PREFIX = /^(?:sk|pk|rk|api|key|token|secret|whsec|ghp|gho|ghs|pat|xox[abprs])[_-]/i;

// A known prefix is not enough: "api-version-2024-10-01" is not a secret. One part of
// the word has to look generated (long, and mixing letters with digits or all digits).
function looksLikeKey(word) {
  if (/^AKIA[0-9A-Z]{16}$/.test(word)) return true;
  if (!KEY_PREFIX.test(word) && !/_(?:live|test)_/i.test(word)) return false;
  return word.split(/[_-]/).some(part => part.length >= 8 && /\d/.test(part) && (/[A-Za-z]/.test(part) || part.length >= 10));
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit > 4 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

// A run of digits may hold a card followed by other numbers ("4242 ... 4242 12/29"),
// so every group-aligned window of card length is tested, not just the whole run.
function redactCardRun(run, hit) {
  const groups = run.split(/([ -])/); // digits at even indexes, separators at odd ones
  let out = '';
  for (let start = 0; start < groups.length; start += 2) {
    let digits = '';
    let end = -1;
    for (let i = start; i < groups.length; i += 2) {
      digits += groups[i];
      if (digits.length > 19) break;
      if (digits.length >= 13 && luhn(digits)) end = i;
    }
    if (end >= 0) {
      out += hit('card') + (groups[end + 1] ?? '');
      start = end;
    } else {
      out += groups[start] + (groups[start + 1] ?? '');
    }
  }
  return out;
}

// Order matters: secrets first, cards before phones.
const RULES = [
  [/\bBearer[ \t]+[A-Za-z0-9._~+/=-]{12,}/g, (hit) => `Bearer ${hit('secret')}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, (hit) => hit('secret')],
  [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{16,}/g, (hit, word) => (looksLikeKey(word) ? hit('secret') : word)],
  // "password: hunter2" and "password = hunter2"
  [/\b(password|passwd|pwd|passcode|mot de passe)([ \t]{0,3}[:=][ \t]{0,3})(?!\[)\S{4,}?(?=[.,;)]?(?:\s|$))/gi,
    (hit, _all, label, separator) => label + separator + hit('password')],
  // "password is Summit!2026": only when the value looks like one, so "password is broken" stays.
  [/\b(password|passwd|pwd|passcode|mot de passe)([ \t]{1,3}(?:is|est)[ \t]{1,3})(?=\S{0,64}[\d!@#$%^&*])\S{6,}?(?=[.,;)]?(?:\s|$))/gi,
    (hit, _all, label, separator) => label + separator + hit('password')],
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,6}/g, (hit) => hit('email')],
  [/(?<![\w-])\d(?:[ -]?\d){12,}(?![\w-])/g, (hit, run) => redactCardRun(run, hit)],
  // North American 3-3-4, with or without +1
  [/(?<![\w+-])(?:\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-])/g, (hit) => hit('phone')],
  // Other international numbers start with + and have at least 8 digits ("+100 points" stays)
  [/(?<![\w+])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,6}(?!\d)/g, (hit, number) => (number.replace(/\D/g, '').length >= 8 ? hit('phone') : number)],
];

/** @returns {{ text: string, counts: Record<string, number> }} */
export function redact(input) {
  const counts = {};
  const hit = kind => {
    counts[kind] = (counts[kind] ?? 0) + 1;
    return `[${kind} removed]`;
  };
  let text = String(input);
  for (const [pattern, replace] of RULES) text = text.replace(pattern, (...match) => replace(hit, ...match));
  return { text, counts };
}

export function addCounts(total, counts) {
  for (const [kind, count] of Object.entries(counts)) total[kind] = (total[kind] ?? 0) + count;
  return total;
}
