// Finds a one-time code in an email's subject and preview text. Runs locally.
// A code is only reported when the wording clearly points at it.
const BN = '০১২৩৪৫৬৭৮৯';
// 123456 | 123 456 | 123-456 | A1B2C3 (capitals with at least one digit)
const C = String.raw`(\d{3}[ -]\d{3}(?!\d)|\d{4}[ -]\d{4}(?!\d)|\d(?: \d){3,7}(?![ ]?\d)|\d{4,8}(?![A-Za-z0-9])|(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,8}(?![A-Za-z0-9]))`;
// Words that by themselves mean "one-time code"
const STRONG = String.raw`(?:\botp\b|one[\s-]?time (?:pass(?:word|code)|code|pin)|(?:verification|security|log[\s-]?in|sign[\s-]?in|access|authentication|authorization|confirmation|reset|2fa) (?:code|pin)|passcode|verify your (?:identity|email|e-mail|account|sign[\s-]?in|log[\s-]?in)|(?:following|this) code|enter (?:this|the) (?:code|pin)|confirm your (?:email|e-mail|account|identity|sign[\s-]?(?:in|up))|code below|code to (?:verify|continue|sign|log|confirm|reset)|ওটিপি|ভেরিফিকেশন কোড|যাচাইকরণ কোড)`;
// Code right after the words: "OTP: 1234", "your code is 1234"
const AFTER = String.raw`(?:${STRONG}|\bcode\b|\bpin\b|কোড)(?:\s+(?:for|to)\s+[^.:;!?\d]{1,40}?)?\s*(?:is\b|:|=|-|–|হলো|হল)?\s*(?:is\b|:)?\s*`;
// Code before the words: "123456 is your Facebook code"
const BEFORE = String.raw`\s+(?:is|as)\s+(?:your|the|an?)\s+(?:[\w.-]+\s+){0,3}?(?:${STRONG}|code\b|pin\b)`;
const ACTION = String.raw`\b(?:use|enter)\s+(?:the\s+)?(?:code\s+)?`;

const PATTERNS = [
  new RegExp(`(?:${AFTER})(?<![A-Za-z0-9])${C}`, 'gi'),
  new RegExp(`(?<![A-Za-z0-9])${C}(?=${BEFORE})`, 'gi'),
  new RegExp(`${ACTION}${C}(?=\\s+(?:to\\s+(?:verify|sign|log|confirm|continue|complete|reset)|as your))`, 'gi')
];
// "promo code 5000", "zip code: 1207" and the like are not one-time codes
const NOT_OTP = /(?:promo|coupon|discount|voucher|referral|gift|zip|postal|area|country|error|status|source|product|order|tracking|booking|student|employee|course)[\s-]*(?:code|pin)\W*(?:is\W*)?$/i;

const MONEY = /(?:[$€£৳₹]|\b(?:tk|bdt|usd|rs|inr))\.?\s*$/i;
const valid = raw => /\d/.test(raw) && raw === raw.toUpperCase() && !/^(19|20)\d\d$/.test(raw);
const clean = raw => raw.replace(/[ -]/g, '');

export function findOtp(subject = '', body = '') {
  const text = `${subject} . ${body}`
    .replace(/[০-৯]/g, d => BN.indexOf(d))
    .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
    .replace(/\bG-(?=\d{6})/g, '')
    .replace(/\s+/g, ' ');

  for (const pattern of PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const raw = m[1];
      const at = m.index + m[0].indexOf(raw);
      const before = text.slice(Math.max(0, at - 30), at);
      if (NOT_OTP.test(before) || MONEY.test(before)) continue;
      if (valid(raw)) return clean(raw);
    }
  }

  // "Your verification code ... <a lone number>": look after every strong phrase
  for (const strong of text.matchAll(new RegExp(STRONG, 'gi'))) {
    const start = strong.index + strong[0].length;
    const near = text.slice(start, start + 220);
    for (const m of near.matchAll(/(?<![\w+#$€£৳₹.,/:-])(\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|\d(?: \d){3,7}|\d{4,8})(?![\w]|[.,/:-]\d)/g)) {
      const before = near.slice(0, m.index);
      if (!valid(m[1]) || MONEY.test(before) || NOT_OTP.test(before)) continue;
      if (/(?:taka|order|invoice|ticket|ref|txn|trxid|account(?=\s*(?:no\b|number|#|:))(?:\s*(?:no\.?|number))?|ending in|road|house|street|flat)\W*$/i.test(before)) continue;
      if (/^\s*(?:taka|tk|bdt|usd|points|minutes|seconds|road|street)\b/i.test(near.slice(m.index + m[1].length))) continue;
      return clean(m[1]);
    }
  }
  return null;
}
