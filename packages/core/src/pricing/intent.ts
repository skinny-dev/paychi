import { PLAN_SOURCES } from './sources.ts';

/**
 * Works out which service (and plan) a customer means from a free-text
 * message such as «اشتراک کلاد مکس میخواستم» or "need spotify family",
 * without AI: a list of names people actually use, in Persian and English.
 */
export interface RequestIntent {
  /** Site to read plans from, e.g. https://claude.ai */
  url: string;
  /** Plan words found in the message, e.g. ["max", "yearly"]. */
  planWords: string[];
  source: 'names' | 'ai';
}

/** Service names and spellings, mapped to the site we read plans from. */
const SERVICES: { url: string; names: string[] }[] = [
  { url: 'https://claude.ai', names: ['claude', 'کلاد', 'کلود', 'anthropic', 'آنتروپیک'] },
  { url: 'https://chatgpt.com', names: ['chatgpt', 'chat gpt', 'gpt', 'openai', 'چت جی پی تی', 'چت‌جی‌پی‌تی', 'چت جیپیتی', 'چت gpt', 'جی پی تی', 'اوپن ای آی'] },
  { url: 'https://gemini.google.com', names: ['gemini', 'جمینای', 'جمنای', 'جیمینای', 'google ai', 'ai studio', 'aistudio'] },
  { url: 'https://spotify.com', names: ['spotify', 'اسپاتیفای', 'اسپاتیفای', 'اسپوتیفای'] },
  { url: 'https://netflix.com', names: ['netflix', 'نتفلیکس', 'نت فلیکس'] },
  { url: 'https://canva.com', names: ['canva', 'کانوا', 'کنوا'] },
  { url: 'https://perplexity.ai', names: ['perplexity', 'پرپلکسیتی', 'پرپلکسیتی'] },
  { url: 'https://capcut.com', names: ['capcut', 'کپ کات', 'کپکات'] },
  { url: 'https://telegram.org', names: ['telegram premium', 'تلگرام پریمیوم', 'پریمیوم تلگرام', 'تلگرام پرمیوم'] },
  { url: 'https://discord.com', names: ['discord', 'nitro', 'دیسکورد', 'نیترو'] },
  { url: 'https://music.apple.com', names: ['apple music', 'اپل موزیک', 'اپل میوزیک'] },
  { url: 'https://one.google.com', names: ['google one', 'گوگل وان'] },
  { url: 'https://elevenlabs.io', names: ['elevenlabs', 'eleven labs', 'الون لبز', 'ایلون لبز', 'الون لبس'] },
  { url: 'https://github.com/pricing', names: ['github', 'گیت هاب', 'گیتهاب', 'copilot', 'کوپایلت'] },
  { url: 'https://cursor.com/pricing', names: ['cursor', 'کرسر'] },
  { url: 'https://notion.so/pricing', names: ['notion', 'نوشن', 'نوتیون'] },
  { url: 'https://grammarly.com/plans', names: ['grammarly', 'گرامرلی'] },
  { url: 'https://figma.com/pricing', names: ['figma', 'فیگما'] },
  { url: 'https://youtube.com/premium', names: ['youtube premium', 'یوتیوب پریمیوم', 'پریمیوم یوتیوب'] },
  { url: 'https://midjourney.com', names: ['midjourney', 'میدجرنی', 'مید جرنی'] },
  { url: 'https://duolingo.com', names: ['duolingo', 'دولینگو', 'دوولینگو'] },
  { url: 'https://store.steampowered.com', names: ['steam', 'استیم', 'استیم والت'] },
  { url: 'https://playstation.com', names: ['playstation', 'play station', 'psn', 'ps plus', 'پلی استیشن', 'پلی‌استیشن', 'پلیستیشن', 'پی اس پلاس'] },
  { url: 'https://xbox.com', names: ['xbox', 'game pass', 'gamepass', 'ایکس باکس', 'ایکسباکس', 'گیم پس'] },
  { url: 'https://soundcloud.com', names: ['soundcloud', 'sound cloud', 'ساندکلاد', 'ساند کلاد', 'ساندکلود'] },
  { url: 'https://higgsfield.ai', names: ['higgsfield', 'هیگزفیلد', 'هیگز فیلد', 'هیگسفیلد'] },
];

/**
 * Plan words in Persian and English, mapped to the word used in plan names.
 * Short Persian ones must stand alone: «میخواستیم» contains «تیم», «پرونده» contains «پرو».
 */
const PLAN_WORDS: [RegExp, string][] = [
  [/\bmax\b|مکس/i, 'max'],
  [/\bpro\b|پرو(?!\p{L})/iu, 'pro'],
  [/\bplus\b|پلاس/i, 'plus'],
  [/\bultra\b|اولترا|الترا/i, 'ultra'],
  [/\bpremium\b|پریمیوم|پرمیوم/i, 'premium'],
  [/\bfamily\b|فمیلی|فامیلی|خانوادگی|خانواده/i, 'family'],
  [/\bduo\b|(?<!\p{L})دوو(?!\p{L})|دو ?نفره/iu, 'duo'],
  [/\bstudent\b|دانشجویی|دانشجو/i, 'student'],
  [/\bindividual\b|تک ?نفره|شخصی/i, 'individual'],
  [/\bteam\b|(?<!\p{L})تیمی?(?!\p{L})/iu, 'team'],
  [/\bbusiness\b|بیزینس|تجاری/i, 'business'],
  [/\bbasic\b|بیسیک|پایه/i, 'basic'],
  [/\bstandard\b|استاندارد/i, 'standard'],
  [/\bstarter\b|استارتر/i, 'starter'],
  [/\bcreator\b|کریتور/i, 'creator'],
  [/\bgo\b/i, 'go'],
  [/\b(yearly|annual|year)\b|سالانه|سالیانه|یک ?ساله|یکساله/i, 'yearly'],
  [/\b(monthly|month)\b|ماهانه|ماهیانه|یک ?ماهه|یکماهه/i, 'monthly'],
];

const norm = (s: string) => s.toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ' ').replace(/\s+/g, ' ');

export function planWordsIn(text: string): string[] {
  const t = norm(text);
  return PLAN_WORDS.filter(([re]) => re.test(t)).map(([, w]) => w);
}

/** The service a message names, if exactly one is clear. */
export function matchRequest(text: string): RequestIntent | null {
  const t = norm(text);
  const hits = SERVICES.filter(s => s.names.some(n => {
    const name = norm(n);
    // Latin names must be whole words ("go" inside "google" doesn't count). Persian names must start a
    // word («استیم» inside «میخواستیم» doesn't count) but may take a suffix («کلادم»).
    return /^[a-z0-9 .]+$/.test(name)
      ? new RegExp(`\\b${name.replace(/[.]/g, '\\.')}\\b`).test(t)
      : new RegExp(`(?<!\\p{L})${name}`, 'u').test(t);
  }));
  if (!hits.length) return null;
  const urls = new Set(hits.map(h => h.url));
  if (urls.size > 1) return null;
  return { url: hits[0]!.url, planWords: planWordsIn(text), source: 'names' };
}

/** How well a plan name fits the words the customer used (higher is better). */
export function planScore(planName: string, words: string[]): number {
  const n = planName.toLowerCase();
  let score = 0;
  for (const w of words) {
    if (w === 'monthly' || w === 'yearly') { if (n.includes(w)) score += 1; }
    else if (new RegExp(`\\b${w}\\b`).test(n)) score += 3;
  }
  return score;
}

/** Every domain we know how to read plans for; useful for prompts. */
export const KNOWN_SERVICE_URLS = [...new Set([...SERVICES.map(s => s.url), ...PLAN_SOURCES.map(s => `https://${s.domains[0]}`)])];

/** Words that mean "add money to my account" rather than "buy a plan". */
const TOP_UP = /شارژ|افزایش (اعتبار|موجودی|بالانس)|(?<!کارت )اعتبار(?! ?سنجی)|کردیت|بالانس|موجودی حساب|\btop[ -]?up\b|\brecharge\b|\badd (some )?(funds|credits?|balance|money)\b|\bdeposit\b|\b(?<!credit card )balance\b|\bcredits?\b(?! card)/iu;

/**
 * True when the customer wants their account topped up (balance, credits, wallet),
 * e.g. «میخوام حساب aeza.net م رو شارژ کنی» or "top up my OpenAI credits".
 * No AI: a list of the words people use.
 */
export function isTopUp(text: string): boolean {
  const t = norm(text).replace(/کارت اعتباری|credit ?card/g, ' ');
  return TOP_UP.test(t);
}
