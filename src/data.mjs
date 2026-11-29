// Services shown on the site. Keep descriptions factual: no prices, fees,
// processing times, or promises that a request will be possible.

export const categories = [
  { id: 'subscriptions', name: 'Subscriptions', blurb: 'Music, AI tools, and developer software.' },
  { id: 'gift-cards', name: 'Gift cards', blurb: 'Digital gift cards for stores and platforms.' },
  { id: 'in-game', name: 'In-game purchases', blurb: 'Currency, items, and passes inside games.' },
];

const SUBSCRIPTION_STEPS = [
  'The login for your account: the details you use to sign in',
  'Which plan you want and for how long',
  'Anything about your account we should know, such as the region it’s set to',
];

export const services = [
  {
    slug: 'spotify', name: 'Spotify Premium', mono: 'S', category: 'subscriptions',
    tagline: 'Music and podcast streaming.',
    about: 'Spotify Premium removes ads and adds offline listening. Send us the plan you want and we’ll review whether we can pay for it for your account.',
    send: [...SUBSCRIPTION_STEPS.slice(0, 2), 'Which plan type: Individual, Duo, Family, or Student'],
    receive: 'Payment for the plan you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'apple-music', name: 'Apple Music', mono: 'A', category: 'subscriptions',
    tagline: 'Music streaming from Apple.',
    about: 'Apple Music subscriptions are tied to an Apple Account and its region. Tell us the plan you need and we’ll check what’s possible.',
    send: SUBSCRIPTION_STEPS,
    receive: 'Payment for the plan you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'chatgpt', name: 'ChatGPT', mono: 'C', category: 'subscriptions',
    tagline: 'AI assistant subscription plans.',
    about: 'Paid ChatGPT plans are billed to your OpenAI account. Tell us the plan you want and the login for your account.',
    send: SUBSCRIPTION_STEPS,
    receive: 'Payment for the plan you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'claude', name: 'Claude & Claude Code', mono: 'C', category: 'subscriptions',
    tagline: 'AI assistant and coding tool plans.',
    about: 'Paid Claude plans include access to Claude Code. Tell us the plan you want and the login for your account.',
    send: SUBSCRIPTION_STEPS,
    receive: 'Payment for the plan you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'cursor', name: 'Cursor', mono: 'C', category: 'subscriptions',
    tagline: 'AI code editor subscriptions.',
    about: 'Cursor’s paid plans are billed per account. Tell us the plan, the billing period, and the login for your account.',
    send: SUBSCRIPTION_STEPS,
    receive: 'Payment for the plan you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'google', name: 'Google', mono: 'G', category: 'subscriptions',
    tagline: 'Google subscriptions and purchases.',
    about: 'For example Google One storage or purchases on Google Play. Tell us what you want and the login for your Google account.',
    send: ['The login for your Google account', 'Which plan or item you want', 'The region your Google account is set to, if you know it'],
    receive: 'Payment for what you chose, plus the confirmation we receive. Your quote explains how the payment is applied to your account.',
  },
  {
    slug: 'steam', name: 'Steam gift cards', mono: 'S', category: 'gift-cards',
    tagline: 'Wallet credit for Steam.',
    about: 'Steam gift cards add funds to a Steam Wallet. Card regions and currencies matter, so tell us where your Steam account is registered.',
    send: ['The amount you want', 'The region and currency of your Steam account', 'The login for your Steam account, if you want it added to your wallet'],
    receive: 'The gift card or code we purchase, with instructions for redeeming it.',
  },
  {
    slug: 'gift-cards', name: 'Other gift cards', mono: '+', category: 'gift-cards',
    tagline: 'Gift cards for other stores and platforms.',
    about: 'Need a gift card that isn’t listed? Tell us which one and we’ll review whether we can buy it.',
    send: ['Which gift card, with a link to it if you have one', 'The amount and currency', 'The region it needs to work in'],
    receive: 'The gift card or code we purchase, with instructions for redeeming it.',
  },
  {
    slug: 'in-game', name: 'In-game purchases', mono: '+', category: 'in-game',
    tagline: 'Currency, items, and passes inside games.',
    about: 'Tell us the item, the game and platform, and the login for your game account.',
    send: ['The item you want and the game and platform', 'The login for your game account', 'Your player ID, if the game uses one'],
    receive: 'The item or currency paid for as described in your quote, plus the confirmation we receive.',
  },
];

export const faq = [
  {
    group: 'General',
    items: [
      ['What does Paychi do?', 'You pick a service we’ve paid for before and share the login for it, or send us a payment link. We review it, send you a quote, and if you accept and pay, we complete the payment on your behalf.'],
      ['Who reviews my request?', 'A person on our team. Requests aren’t paid automatically, and we may ask you questions before quoting.'],
      ['Can you pay for any service from any country?', 'No. Availability depends on your location, the service, and applicable requirements. We confirm during review whether we can help, and we decline requests we’re unable to complete.'],
    ],
  },
  {
    group: 'Requests',
    items: [
      ['What should I include in my request?', 'Either a service from our list with the login for your account on it, or a link to what you want paid. Add a note on the plan, amount, region, or anything else that helps.'],
      ['My service isn’t listed. Can I still ask?', 'Yes. The services on this site are common examples. Send it as a link and we’ll let you know whether we can do it. Once we’ve done it, it joins our list.'],
      ['How do I check on my request?', 'Use the reference number you get after submitting on the Track a request page. We’ll also contact you if we need anything.'],
    ],
  },
  {
    group: 'Quotes and payment',
    items: [
      ['How much does it cost?', 'Each request gets its own quote, which you see before paying anything. If the quote doesn’t work for you, you can decline.'],
      ['Does submitting a request mean I have to pay?', 'No. You only pay if you accept the quote.'],
      ['How long does it take?', 'It depends on the service and the request. We’ll tell you what to expect when we send your quote.'],
    ],
  },
];

// Sign-in fields we ask for, matching each platform's own login screen.
// name: what the sign-in is called. fields: [text key, input type, optional?].
// note: extra guidance shown under them.
// Keys match service slugs; the others are used by landing page tiles (?account=).
export const LOGINS = {
  spotify: { name: 'Spotify', fields: [['email_user', 'text'], ['password', 'password']] },
  'apple-music': { name: 'Apple', fields: [['apple', 'text'], ['password', 'password']], note: 'code_device' },
  chatgpt: { name: 'ChatGPT', fields: [['email', 'email'], ['password', 'password']], note: 'sso' },
  claude: { name: 'Claude', fields: [['email', 'email']], note: 'code_email' },
  cursor: { name: 'Cursor', fields: [['email', 'email'], ['password', 'password', true]], note: 'code_email_or_pw' },
  google: { name: 'Google', fields: [['email_phone', 'text'], ['password', 'password']], note: 'code_2fa' },
  steam: { name: 'Steam', fields: [['steam', 'text'], ['password', 'password']], note: 'code_steam' },
  'gift-cards': { fields: [], note: 'no_login' },
  'in-game': { fields: [['game', 'text'], ['password', 'password'], ['player', 'text', true]], note: 'code_2fa' },
  netflix: { name: 'Netflix', fields: [['email_phone', 'text'], ['password', 'password']] },
  playstation: { name: 'PlayStation', fields: [['psn', 'email'], ['password', 'password']], note: 'code_2fa' },
  xbox: { name: 'Microsoft', fields: [['microsoft', 'text'], ['password', 'password']], note: 'code_2fa' },
  midjourney: { name: 'Midjourney', fields: [['email', 'email']], note: 'sso' },
  'github-copilot': { name: 'GitHub', fields: [['user_email', 'text'], ['password', 'password']], note: 'code_2fa' },
  discord: { name: 'Discord', fields: [['email_phone', 'text'], ['password', 'password']], note: 'code_2fa' },
  canva: { name: 'Canva', fields: [['email', 'email']], note: 'code_email' },
  'epic-games': { name: 'Epic Games', fields: [['email', 'email'], ['password', 'password']], note: 'code_2fa' },
  invoice: { fields: [], note: 'invoice' },
  other: { fields: [['email_user', 'text'], ['password', 'password', true]], note: 'sso' },
};

// English text for the keys above. The dashboard has its own translations.
export const LOGIN_TEXT = {
  email_user: 'Email or username',
  email: 'Email',
  email_phone: 'Email or phone number',
  apple: 'Apple Account (email or phone number)',
  steam: 'Steam account name',
  psn: 'Sign-in ID (email address)',
  microsoft: 'Microsoft account (email, phone, or Skype)',
  user_email: 'Username or email address',
  game: 'Game account (email or username)',
  player: 'Player ID',
  password: 'Password',
  code_device: 'Apple sends a verification code to your trusted device when we sign in. We’ll message you for it.',
  code_email: 'This service signs in with a code sent to your email. We’ll message you for it when we sign in.',
  code_email_or_pw: 'No password? Leave it empty and we’ll message you for the code the service emails you.',
  code_2fa: 'If the service asks for a verification code, we’ll message you for it.',
  code_steam: 'Steam Guard will ask for a code from your app or email. We’ll message you for it.',
  sso: 'If you sign in with Google, Apple, Microsoft, or Discord, leave the password empty and say so in the note.',
  no_login: 'No account login is needed. We’ll send you the code once it’s bought.',
  invoice: 'No account login is needed. Paste the invoice link or details in the note.',
  safety: 'We use your login only to complete this payment, and we never ask for card details. Change your password once we confirm it’s done.',
};
