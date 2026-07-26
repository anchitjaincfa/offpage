/**
 * Hand-labelled evaluation set for the matcher.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The architecture review was explicit: without a labelled set and a reported
 * precision@5, the matcher's scoring is "merely plausible-looking". Weights that nobody
 * ever measured are decoration.
 *
 * WHAT IS IN IT
 * -------------
 * Real data only. Every post below is copied verbatim from `seed/sites/*.json` and every
 * opportunity from `seed/opportunities/*.json` (podcast fields come from the iTunes
 * Search API plus RSS enrichment; newsletters from the awesome-newsletters lists). The
 * records are embedded rather than loaded from disk so the harness stays pure and
 * deterministic and does not reach into the corpus loader owned by another module.
 *
 * HOW THE LABELS WERE MADE
 * ------------------------
 * One judgement per pair, written by hand, each with the one-line reason that produced
 * it. Two rules were applied consistently, and both are debatable — which is exactly why
 * they are written down:
 *
 *  1. RELEVANT means "worth spending a pitch on", not "shares a topic". A show that is
 *     topically perfect but has published nothing in 18 months is labelled NOT relevant,
 *     because pitching it wastes the operator's one-per-outlet-per-30-days budget. Four
 *     dormant-but-on-topic shows are in the set specifically to test this.
 *  2. Positives are labelled exhaustively within the judged pool for each post, so
 *     recall denominators are honest. Negatives are a mix of near-misses and obvious
 *     rejects; one is marked ADVERSARIAL because it is the exact false positive the
 *     lexical matcher is expected to make.
 *
 * The pool is 22 opportunities (18 podcasts, 4 newsletters), deliberately including one
 * German show, one French show, five shows that have been dormant for over 18 months and
 * several with no lexical hook at all, because a real catalogue is mostly noise.
 *
 * MEASURED RESULT, `unjudgedPolicy: "ignore"`:
 *
 *   matcher-bm25f-v1   precision@5 = 0.567, recall@10 = 0.467, MRR = 0.700
 *   matcher-bm25f-v2   precision@5 = 0.667, recall@10 = 0.467, MRR = 0.800
 *
 * Under the harsher `"negative"` policy: v1 precision@5 = 0.280, v2 = 0.417; recall@10 is
 * 0.467 for both. The gain is the dormancy gate (`DORMANT_AFTER_DAYS` in `./match`)
 * enforcing rule 1 below, which four labels were written specifically to test; the v2
 * ceiling recalibration cannot move these numbers at all, because the BM25F ceiling is
 * per-query and identical across candidates, so it rescales a ranking without permuting
 * it. With five posts these numbers carry error bars of roughly ±0.2 — they are a
 * regression baseline and a way to catch a change that makes things worse, not a
 * benchmark score.
 *
 * SCORES HERE ARE NOT PRODUCTION SCORES. idf and average field lengths are corpus-wide,
 * so a 22-document pool does not produce the numbers a 419-document catalogue does:
 * devtools.fm against the Cloudflare-sandboxes post scores 41 in this pool and 24 in the
 * shipped catalogue. Use this file to measure ORDERING; `MIN_PITCHABLE_SCORE` is
 * calibrated against the full catalogue, where all 22 of these opportunities also exist.
 *
 * Judged pairs: see `EVAL_LABELS`. Unjudged pairs are handled by the harness's
 * `unjudgedPolicy` (default: excluded from the ranked list, TREC-style condensed lists).
 */

import type { MatchOpportunity, MatchPost } from "./match";

/** The instant every eval measurement is taken at, so freshness decay is reproducible. */
export const EVAL_NOW = new Date("2026-07-26T00:00:00Z");

export interface EvalPost extends MatchPost {
  /** Corpus site slug the post came from. */
  readonly site: string;
  readonly publishedAt: string | null;
}

export interface EvalLabel {
  readonly postUrl: string;
  readonly opportunityId: string;
  readonly relevant: boolean;
  /** One line, written at labelling time. If it cannot be justified in one line, it is not a label. */
  readonly reason: string;
}

export const EVAL_POSTS: readonly EvalPost[] = [
  {
    site: "kentcdodds",
    url: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    title: "Simplifying Containers with Cloudflare Sandboxes",
    publishedAt: "2026-03-11T00:00:00Z",
    excerpt: "How I replaced a long-lived Cloudflare Container with a one-shot Cloudflare Sandbox, deleted most of the control-plane code, and let an agent do the heavy lifting in less than an hour of my own time.",
    topics: ["cloudflare", "containers", "sandboxes", "agents"],
  },
  {
    site: "posthog",
    url: "https://posthog.com/blog/best-log-monitoring-tools",
    title: "The best log monitoring tools for developers, compared",
    publishedAt: "2026-07-21T00:00:00Z",
    excerpt: "Every log monitoring tool does three things: collect, search, alert. If that were the whole job, this article would be one sentence long. It isn't…",
    topics: ["log monitoring", "logging", "observability", "developer tools"],
  },
  {
    site: "cloudflare",
    url: "https://blog.cloudflare.com/vinext",
    title: "How we rebuilt Next.js with AI in one week",
    publishedAt: "2026-02-24T20:00:00Z",
    excerpt: "One engineer used AI to rebuild Next.js on Vite in a week. vinext builds up to 4x faster, produces 57% smaller bundles, and deploys to Cloudflare Workers with a single command.",
    topics: ["next.js", "vite", "javascript", "ai", "bundle size", "build performance"],
  },
  {
    site: "posthog",
    url: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    title: "All social media metrics are bad",
    publishedAt: "2026-06-09T00:00:00Z",
    excerpt: "Picture this: your company's social media team excitedly informs you that stonks are up this month. You can see the screenshots. They're green. Holy…",
    topics: ["social media", "marketing metrics", "content marketing"],
  },
  {
    site: "kentcdodds",
    url: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    title: "Implementing Hybrid Semantic + Lexical Search",
    publishedAt: "2026-03-16T00:00:00Z",
    excerpt: "Semantic search alone wasn't good enough. Here's how I improved search on kentcdodds.com through three rounds of iteration with Cursor and GPT-5.4, each time learning something that the previous design missed.",
    topics: ["semantic search", "lexical search", "search"],
  },
];

export const EVAL_OPPORTUNITIES: readonly MatchOpportunity[] = [
  {
    id: "pod-1566647758",
    kind: "podcast",
    title: "devtools.fm: Developer Tools, Open Source, Software Development",
    categories: ["Technology", "Podcasts"],
    recentTitles: ["Jacob Beckerman - Macro", "Rita Kozlov and Steve Faulkner - Cloudflare", "Jeff Dickey - Mise, HK, Fnox, and Aube", "Sam Goodwin - Alchemy", "Elio Struyf - Front Matter CMS, Demo Time", "Alem Tuzlak - Tanstack Dev Tools and Tanstack AI", "Paolo Ricciuti - Svelte, TMCP", "Mark Erikson - Redux, Replay.io"],
    description: "A podcast about developer tools and the people who make them. Join us as we embark on a journey to explore modern developer tooling and interview the people who make it possible. We love talking to the creators front-end frameworks (React, Solid, Svelte, Vue, Angular, etc), JavaScript and TypeScript runtimes (Node, Deno, Bun), Languages (Unison, Elixor, Rust, Zig), web tech (WASM, Web Containers, WebGPU, WebGL), database providers (Turso, Planetscale, Supabase, EdgeDB), and platforms (SST, AWS, Vercel, Netlify, Fly.io).",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2026-06-22T03:05:51Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1620866569",
    kind: "podcast",
    title: "Scaling DevTools",
    categories: ["Marketing", "Podcasts", "Business", "Technology"],
    recentTitles: ["Kim Maida on the DevRel Flywheel, AI, and Measuring What Matters", "Robby Russell on Oh My Zsh, Developer Experience, and Open Source", "Swyx and Louis Knight-Webb @ AI Engineer Europe: DevTools, code mode, and the future of AI engineering", "Acquiring a startup: what to do AFTER the deal closes - with Dan Moore from FusionAuth", "Joel Griffith from browserless: from GitHub issue to bootstrapped business", "Cloudflare devs @ AI Engineers Europe (Sunil Pai, Matt Carey & Thomas Ankcorn)", "Making AI multiplayer with Maggie Appleton from GitHub Next @ AIE Europe", "AI broke traditional infra - with Kyle from Depot.dev @ AIE Europe"],
    description: "We investigate what it takes to grow developer tools and AI DevTools. Topics include developer marketing, DevRel, developer advocacy and developer experience. Featuring founders and key people from the likes of Vercel, ElevenLabs and OpenAI. Scaling DevTools is sponsored by WorkOS.",
    guestLikelihood: null,
    guestEvidence: { matched: 3, sampled: 8 },
    lastPublishedAt: "2026-07-10T13:04:15Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1572448316",
    kind: "podcast",
    title: "Console DevTools",
    categories: ["Technology", "Podcasts", "Business", "Entrepreneurship"],
    recentTitles: ["Cloud infra, with Kurt Mackey (Fly.io) - S04E11", "Serverless databases, with Monica Sarbu (Xata) - S04E10", "Creating Julia, with Jeff Bezanson (JuliaHub) - S04E09", "WebAssembly, with Matt Butcher (Fermyon) - S04E08", "Why engineering sucks, with Eli Schleifer (Trunk) - S04E07", "Frontend platforms, with Matt Biilmann (Netlify) - S04E06", "Devrel, with Christina Warren (GitHub) - S04E05", "Shell scripting, with Steve Lee (Microsoft) - S04E04"],
    description: "Interviews with interesting people in the devtools space. From security to dev focused infrastructure, and from homomorphic encryption to privacy and decentralization, we discuss the technical details around devtools.",
    guestLikelihood: null,
    guestEvidence: { matched: 7, sampled: 8 },
    lastPublishedAt: "2023-07-06T06:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1508879101",
    kind: "podcast",
    title: "Livin' on The Edge: DevTools, APIs, & More",
    categories: ["Technology", "Podcasts"],
    recentTitles: ["S4 Ep2: Unlocking Developer Velocity: API Design and Blackbird’s Game-Changing Tools", "K8s and the cloud- chat with Civos kunal kushwaha", "S3 Ep 16: K8s Monitoring & Observability with Grafana's Vasil Kaftandzhiev", "S3 Ep15: Women in APIs & API Strategies feat. Claire Barrett", "S3 Ep 14: The Four P’s of Platform Engineering for Prosperity Insights feat. Erik Wilde"],
    description: "Software developers, platform engineers, and sysadmin/operators listen to the biweekly Ambassador podcasts in order to learn how to build cloud platforms and create an effective developer experience (DevEx) for deploying container-based applications to Kubernetes. We also discuss best practices for releasing functionality via continuous delivery pipelines, and we investigate the latest developer tooling, API gateway technology (e.g Envoy), and service mesh implementations. We interview practitioners and senior technical leaders from organizations such as HashiCorp, Lyft, TicketMaster, Headstart, and Buoyant.",
    guestLikelihood: null,
    guestEvidence: { matched: 4, sampled: 5 },
    lastPublishedAt: "2024-09-26T12:00:17Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1642999321",
    kind: "podcast",
    title: "Catching Up With Web Performance",
    categories: ["Technology", "Podcasts", "Education"],
    recentTitles: ["Chris Ferdinandi", "Tammy Everts", "Philip Walton", "Estela Franco", "Karolina Szczur", "Jack Franklin", "Kashyap Kondamudi", "Arturo Silva"],
    description: "Stories of people learning web performance.",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2023-12-21T12:07:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1483027868",
    kind: "podcast",
    title: "Speedrank | Dein SEO und Web Performance Podcast",
    categories: ["Technology", "Podcasts", "Business"],
    recentTitles: ["#010 - Home Office in Zeiten von Corona", "#009 - Schnellere Webseiten dank optimiertem JavaScript", "#008 - konversion.digital night mit Jens Esch", "#007 - Darum solltest Du 2020 Deinen Pagespeed optimieren", "#006 - SEO-Einzelkämpfer mit Denise Kratz von Mailflatrate", "#005 - SEO Day Recap 2019", "#004 - Messenger: Marketing-Kanal der Zukunft? Gast: Janis Schmidt", "#003 - SEO Quickie: Was ist der First Meaningful Paint?"],
    description: "Herzlich Willkommen bei Speedrank, Deinem Podcast mit allen interessanten Infos zu den Themen Suchmaschinenoptimierung (SEO), Online Marketing und Web Performance. Hier verraten wir Dir, welche Trends es im SEO-Bereich gibt, erklären, wie Du Deinen Pagespeed steigern kannst und blicken gemeinsam auf die technischen Aspekte - natürlich einfach und verständlich erläutert. Wir bieten Dir abwechslungsreiche Formate. Zum einen informieren wir Dich in News-Folgen über alle Neuigkeiten zu den Themen SEO und Web Performance. Zum anderen führen wir Interviews mit SEO-Experten aus bestimmten Themenbereichen, um Dir verschiedene Bereiche der Suchmaschinenoptimierung intensiv näherzubringen. Use Cases mit Stimmen von Unternehmen gehören für uns ebenfalls mit dazu. Was funktioniert gut im Bereich Web Performance? Womit haben Unternehmerinnen und Unternehmer in der Praxis gute Erfahrungen gemacht? Wir",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2020-04-01T08:45:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1707208598",
    kind: "podcast",
    title: "Developer Experience",
    categories: ["Technology", "Podcasts", "Education", "Self-Improvement"],
    recentTitles: ["[BEST-OF] Rémi : Du code au management, puis l'envie de tout recommencer", "Sylvain : \"Je ne suis pas fait pour partir de zéro. Je suis fait pour accélérer.\"", "[EXTRAIT] De 8 à 25 PM : construire l'orga produit qui permet de scaler — Sylvain Ramousse", "Guillaume : Quand faire circuler le savoir devient un avantage compétitif", "[EXTRAIT] Se rendre visible pour apprendre, pas pour briller — Guillaume Grillat", "[BEST OF] Thomas : Le piège du perfectionnisme qui tue les startups", "Adrien : Construire une équipe de 30 personnes depuis le début et les leçons de l’hypercroissance", "[EXTRAIT] Ce que l'IA ne peut pas (encore) faire à votre place — Adrien Blandin"],
    description: "Le podcast qui aide les développeur.se.s à gagner en expérience, sans parler code. Dans Developer Experience, je discute avec des développeur.se.s et tech leaders de leur expérience et leurs apprentissages pour permettre aux profils tech de construire leur vision et monter plus vite en compétences. Hébergé par Ausha. Visitez ausha.co/fr/politique-de-confidentialite pour plus d'informations.",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2026-07-24T05:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1206165808",
    kind: "podcast",
    title: "Indie Hackers",
    categories: ["Technology", "Podcasts", "Business", "Entrepreneurship"],
    recentTitles: ["#283 – Making $8k/mo Targeting $100M/yr with Lukas and Liz Hermann of StageTimer.io", "#282 – Media vs Tech, Twitter Monsters, and Making Millions From Content with Steph Smith of a16z", "#281 – Seth Godin on Indie Hacking, Doing Hard Things, and Finding Significance in a Changing World", "#280 – Replacing Yourself as CEO, Living on a Boat, and Crowdfunding to Survive with Alex MacCaw of Reflect", "#279 – Staying Indie vs Raising VC, Getting an MBA, and Disrupting the App Store with Emma Lawler of Velvet", "#278 – Growing a Portfolio of AI Products Past $300k After a 7-Figure Exit with Danny Postma", "#277 – Addictive Products, Embracing A.I., and Crossing $26k/mo with Lane Wagner of Boot.dev", "#276 – SaaS Trends, Crowdfunding a Book, and Life After Success with Rob Walling of TinySeed"],
    description: "Courtland and Channing Allen interview the ambitious indie hackers who are turning their ideas and side projects into profitable online businesses. Explore the latest strategies and tools founders are using to capitalize on new opportunities, escape the 9-to-5 grind, and create their own personal revenue-generating machines. The future is indie!",
    guestLikelihood: null,
    guestEvidence: { matched: 7, sampled: 8 },
    lastPublishedAt: "2023-06-15T19:11:05Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1523421550",
    kind: "podcast",
    title: "Tech Lead Journal",
    categories: ["Technology", "Podcasts"],
    recentTitles: ["Ex-Gojek CTO: Why the Age of AI Rewards Builders as Judgment Becomes Expensive", "The AI Productivity Paradox: Why 10X Output Doesn't Mean 10X Business Outcome", "The Hidden Stories Sabotaging Your Culture Change", "Creator of Meta's Hack: Your AI Will Always Cheat — Here's How to Stop It", "Eric Ries: Why Good Tech Companies Go Bad, and How to Stop It", "Why Your AI Strategy Is Failing: The AI Paradox of Optimizing Coding Alone", "The Future of Code Review: Stop Reviewing Line-by-Line, Start Governing AI Agents", "FeatureOps: The Safety Net You Need When Shipping with AI"],
    description: "Great technical leadership requires more than just great coding skills. It requires a variety of other skills that are not well-defined, and they are not something that we can fully learn in any school or book. Hear from experienced technical leaders sharing their journey and philosophy for building great technical teams and achieving technical excellence. Find out what makes them great and how to apply those lessons to your work and team.",
    guestLikelihood: null,
    guestEvidence: { matched: 1, sampled: 8 },
    lastPublishedAt: "2026-07-13T12:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1496516404",
    kind: "podcast",
    title: "Breaking B2B - SaaS Marketing and B2B Marketing Podcast",
    categories: ["Marketing", "Podcasts", "Business", "Entrepreneurship"],
    recentTitles: ["#493 CRAZY SaaS Marketing Strategies That Print Demos in 2026", "#492 How to Get Your First 500 SaaS Customers (Full Guide)", "#491 Asking London B2B Marketing Questions (SEO, SaaS, LinkedIn, & More)", "#490 The Best B2B Marketing Strategies for 2026", "#489 4 B2B Founders Share the Best Marketing Strategies in 2026", "#488 This Boring SaaS AI SEO Strategy Prints Demos in 2026", "#487 How to Scale Any SaaS Company With YouTube & SEO", "#486 Google Just Leaked Their AI SEO Guide (it changes everything)"],
    description: "Break free from sh*t SaaS and b2b marketing. Join 1000s of legends tuning in weekly. No background stories, BS or fluff. Tactical interviews with marketing leaders & practitioners. And solo episodes with specific strategies you can apply to your SaaS or b2b business today. Voted a Top 10 B2B Marketing Podcast by Cognism, Fame, Goldcast, B2B Marketing World and more. Try the daily newsletter and apply to work with us: https://www.breakingb2b.com/ Topics covered: SaaS marketing, b2b marketing, demand generation, inbound marketing, web design, SEO, digital marketing, revenue operations, outbound sales, B2B growth, go to market strategy (GTM)",
    guestLikelihood: null,
    guestEvidence: { matched: 1, sampled: 8 },
    lastPublishedAt: "2026-07-20T17:01:33Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-303672420",
    kind: "podcast",
    title: "The Best SEO Podcast: Defining the Future of Search with LLM Visibility™",
    categories: ["Marketing", "Podcasts", "Business", "Entrepreneurship"],
    recentTitles: ["SEO Works When You Measure The Right Things With Maggie Swift", "Traffic Times Conversion Equals Customers With Irwin Hau", "How LLM Search Changes SEO And E-Commerce With Andrew Higgins", "Bad Data Causes More AI Failures Than Models Do with Richard Valentine", "How A Marketing Agency Uses Podcasts For Growth And Team Alignment With Chris Burres", "How SEO Grew Up With Cameron LiButti", "Content First In The AI Era With Zara Carbonell", "Agentic AI For Marketers With Sebastian Chedal"],
    description: "The Best SEO Podcast: Defining the Future of Search with LLM Visibility™ With over 5 million downloads, The Best SEO Podcast has been the go-to show for digital marketers, business owners, and entrepreneurs wanting real-world strategies to grow online. Now, host Matthew Bertram — creator of LLM Visibility™ and the LLM Visibility Stack™ , and Lead Strategist at EWR Digital — takes the conversation beyond traditional SEO into the AI era of discoverability. Each week, Matthew dives into the tactics, frameworks, and insights that matter most in a world where search engines, large language models, and answer engines are reshaping how people find, trust, and choose businesses. From SEO and AI-driven marketing to executive-level growth strategy, you’ll hear expert interviews, deep-dive discussions, and actionable strategies to help you stay ahead of the curve. Whether you’re a C-suite leader, m",
    guestLikelihood: null,
    guestEvidence: { matched: 8, sampled: 8 },
    lastPublishedAt: "2026-07-20T00:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1294442001",
    kind: "podcast",
    title: "The Content 10x Podcast",
    categories: ["Marketing", "Podcasts", "Business", "Entrepreneurship"],
    recentTitles: ["How to Measure Your B2B Content Strategy (Without Drowning in Data)", "Why Content Repurposing and Distribution Should Be Built Into Your B2B Content Strategy", "How to Decide What B2B Content to Create and Where to Publish It", "How Do You Build a B2B Content Strategy Around Clear Messaging and Positioning?", "How Does Competitor Analysis Fit Into Your B2B Content Strategy?", "How Do You Align a B2B Content Strategy to Business Goals?", "What Is a B2B Content Strategy (And Why Does It Matter)", "The B2B Content Operations Benchmark: Does Your Content Strategy, Operations, and Team Really Measure Up?"],
    description: "Maximize the return from every piece of content that you create! This podcast will teach you how to repurpose your content like a pro. Whether you're a podcaster, blogger or video content creator - creating great content is never easy. Neither is keeping up with the ever growing array of social media platforms. Content repurposing is a critical activity to ensure that your content finds it's audience and your message is heard. Amy Woods, Founder of Content 10x, reveals everything you need to know about content repurposing in biweekly episodes released every other Thursday! Find out more at www.content10x.com",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2026-07-23T01:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1447700156",
    kind: "podcast",
    title: "Honest Ecommerce",
    categories: ["Business", "Podcasts", "Education"],
    recentTitles: ["How Canadian Ecommerce Brands Save Thousands With a USLLC", "From Iraq Prototype to Millions: Sheath Underwear's Story", "033 - Unprepared: Two Amazing Tips to Improve Your Messaging with Rishi Rawat", "Scaling Without Running Out of Cash | Aaron Schwartz | Orita | Bonus Episode", "Value-Based Design | Nick Disabato | Draft", "Connecting with Customers Beyond Tools and Dashboards | Aaron Magness | Full Glass Wine Co.", "Turning Sports Updates Into Automated Revenue | Jamie Mottram | BreakingT", "Using Free Channels to Reach Early Ecommerce Buyers | Russell Breuer | Spot & Tango"],
    description: "Honest Ecommerce is in the top 5% of podcasts and has been one of Shopify's picks for best business podcasts for years. Shopify Expert Chase Clymer and his guests provide online store owners with honest, actionable advice to increase their sales and grow their business.",
    guestLikelihood: null,
    guestEvidence: { matched: 3, sampled: 8 },
    lastPublishedAt: "2026-07-23T13:30:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1058718804",
    kind: "podcast",
    title: "The Jason & Scot Show - E-Commerce And Retail News",
    categories: ["Business News", "Podcasts", "News", "Business", "Marketing"],
    recentTitles: ["EP 341- Agentic Commerce with Travis Hess, CEO of Commerce", "EP 340 — Ron Johnson, the Man Who Built the Apple Store", "You May Also Enjoy: RetailPlaybook: Optimizing Amazon/Alexa, Walmart/Sparky and other Retail Shopper Agents w/ Andrew Bell", "EP339 - The Non-Agentic Episode", "EP338 - Amazon Q1 2026 Earnings", "EP337 - Agentic Commerce at Citi's Global Consumer & Retail Conference", "EP336 - Amazon Q4 Earnings", "EP335 - Kevin Ertell The Strategy Trap"],
    description: "Join hosts Jason \"Retailgeek\" Goldberg, Chief Commerce Strategy Officer at Publicis, and Scot Wingo, CEO of ReFiBuy and Co-Founder of ChannelAdvisor, as they discuss the latest e-commerce and digital shopper marketing news and trends.",
    guestLikelihood: null,
    guestEvidence: { matched: 2, sampled: 8 },
    lastPublishedAt: "2026-07-10T00:30:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1236907421",
    kind: "podcast",
    title: "Y Combinator Startup Podcast",
    categories: ["Technology", "Podcasts"],
    recentTitles: ["World Models, Explained", "How To Better Understand Your Users", "Why Domain Experts Are Winning In The Age Of AI", "How To Pick A Startup Idea", "\"The CEO Must Be the Chief AI Officer\"", "How to Build an AI-Native Services Company", "How To Build Superintelligence Inside Your Company", "How The Best Companies Defend Against Mediocrity And Rot"],
    description: "We help founders make something people want. The Y Combinator Podcast is where builders talk about building. From the earliest days of an idea to scaling a company that changes the world, YC partners and founders share real stories, lessons, and tactics from the frontlines.",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2026-07-17T14:43:48Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1488434209",
    kind: "podcast",
    title: "Female Startup Club",
    categories: ["Society & Culture", "Podcasts", "Education", "Self-Improvement"],
    recentTitles: ["The Friendship Experiment: 36 Questions That Create Deep Female Friendships (Pt. 1/3)", "Dear FSC fangirls: We're entering a new era of Connection, Female Friendship & Joy (you're invited)", "Perimenopause in Your 30s: Why We Need Better Hormone Testing for Women - with Dr. Amandeep Hansra", "Why Female Fandom is Dominating the Attention Economy: From NFL Athletes to Swiftie Communities, with Alexy Posner", "The Doctor Who's Changing Medicine for Women + HRT, Ozempic & Longevity - Dr. Amandeep Hansra", "Your Network is the Business Model: How to turn conversations into income, funding & once-in-a-lifetime opportunities", "Youngest Female Pilot to Fly Solo Around Australia at 17: $82K Raised, a World Record & the hidden anxiety with success - Rose Donald", "How To Get Paid in the Creator Economy 2026, with Gen-Z Media Founder Lauren Meisner (Centennial World)"],
    description: "Female Startup Club is the go-to show for modern women who want it all — a life that's super rich in health, wealth and collected wisdom. Hosted by Doone Roisin, expect girlfriend-to-girlfriend conversations that matter with the greatest minds in the world on the big topics: business, money, love, and women's health-hormones-brains and burnout — especially in your 30s. We chat with women like billionaire founder Allison Ellsworth (Poppi), Leila Hormozi (Acquisition-com), NYT bestselling author and investor Codie Sanchez, perfume icon Jo Malone CBE — plus leading women's longevity doctors, psychologists, scientists, former prime ministers, Olympians and women building the next generation of wealth. 7 years and hundreds of episodes in, this is the show for modern women who want the full picture: the ambition to build a life that's super rich in health, wealth, and collected wisdom.",
    guestLikelihood: null,
    guestEvidence: { matched: 4, sampled: 8 },
    lastPublishedAt: "2026-07-22T11:41:27Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1526716139",
    kind: "podcast",
    title: "Daily Spiritual Startups: Meditations to Begin Every Morning",
    categories: ["Spirituality", "Podcasts", "Religion & Spirituality"],
    recentTitles: ["The Importance of Repentance", "Temptation is Satan's Weapon", "Friendship's High Price", "Pursuing Peace", "Spiritual Shape", "God Takes on Our Problems", "Temptation's Source", "Wellspring of Life"],
    description: "Daily Spiritual Startups features regular, short devotional thoughts to help believers start their day off right. To subscribe to Daily Spiritual Startup's Premium Content, including audiobook chapters and sermons by Kerry Williams, go to: https://anchor.fm/kerry-williams1/subscribe",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2024-11-14T12:00:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "pod-1557721177",
    kind: "podcast",
    title: "Minnie Questions with Minnie Driver",
    categories: ["Arts", "Podcasts", "Society & Culture"],
    recentTitles: ["Richard E. Grant", "Henry Driver (the Sequel!)", "Governor Andy Beshear", "Re-Release: Michelle Zauner", "Re-Release: Alan Cumming", "Governor Gretchen Whitmer", "Kweku Mandela", "Re-Release: Colman Domingo"],
    description: "Minnie Driver questions everything... and her acclaim as an actor and musician is undoubtedly rooted in her enraptured observations of the world around her. Now, Minnie sits down with experts and trailblazers across disciplines and asks them the same seven mini questions, showing even small questions can uncover larger truths about happiness, failure, love, loss and belonging. In interviewing a range of characters, Minnie questions... how are we the same? How are we different? How do we become who we are? Minnie questions... because it is the questions we ask that help us understand the world around us, and ourselves.",
    guestLikelihood: null,
    guestEvidence: { matched: 0, sampled: 8 },
    lastPublishedAt: "2025-04-30T07:15:00Z",
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "nl-frontendfoc-us",
    kind: "newsletter",
    title: "FrontEnd Focus",
    categories: ["Frontend", "HTML5"],
    recentTitles: [],
    description: "A once–weekly HTML5 and Web Platform technology roundup. CSS 3, Canvas, WebSockets, WebGL, Native Client, and more.",
    guestLikelihood: null,
    guestEvidence: null,
    lastPublishedAt: null,
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "nl-weekly-statuscode-com",
    kind: "newsletter",
    title: "StatusCode Weekly",
    categories: ["Backend Development", "Devops"],
    recentTitles: [],
    description: "A weekly newsletter on Web operations, infrastructure, performance, and tooling, from the browser down to the metal.",
    guestLikelihood: null,
    guestEvidence: null,
    lastPublishedAt: null,
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "nl-webopsweekly-com",
    kind: "newsletter",
    title: "Web Operations Weekly",
    categories: ["DevOps"],
    recentTitles: [],
    description: "",
    guestLikelihood: null,
    guestEvidence: null,
    lastPublishedAt: null,
    difficultyTier: null,
    authorityScore: null,
  },
  {
    id: "nl-console-substack-com",
    kind: "newsletter",
    title: "Console Weekly",
    categories: ["Open Source"],
    recentTitles: [],
    description: "Discover cool open-source projects and an interview with one of the developers every week.",
    guestLikelihood: null,
    guestEvidence: null,
    lastPublishedAt: null,
    difficultyTier: null,
    authorityScore: null,
  },
];

/** 36 hand-labelled pairs across 5 posts; 12 positive, 24 negative. */
export const EVAL_LABELS: readonly EvalLabel[] = [
  // simplifying-containers-with-cloudflare-sandboxes
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1566647758",
    relevant: true,
    reason: "A podcast about developer tools whose most recent episodes include one with Cloudflare's own engineers.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1620866569",
    relevant: true,
    reason: "Covers AI devtools and ran a Cloudflare developers episode; a container-to-sandbox teardown is on-format.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1572448316",
    relevant: false,
    reason: "On-topic (cloud infra interviews) but the show has published nothing since July 2023.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1508879101",
    relevant: false,
    reason: "Container and platform engineering is its subject, but the last episode was September 2024.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1447700156",
    relevant: false,
    reason: "Shopify store owners; no overlap with edge container runtimes.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-303672420",
    relevant: false,
    reason: "Search-marketing show; the post is about a serverless runtime.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/simplifying-containers-with-cloudflare-sandboxes",
    opportunityId: "pod-1526716139",
    relevant: false,
    reason: "Devotional podcast matched only on the word 'startups' elsewhere in the catalogue.",
  },
  // best-log-monitoring-tools
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "pod-1566647758",
    relevant: true,
    reason: "Developer-tooling show; a comparison of log monitoring tools is exactly its subject matter.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "pod-1620866569",
    relevant: true,
    reason: "Show about growing developer tools; PostHog is a devtools company with a comparison-content practice.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "nl-weekly-statuscode-com",
    relevant: true,
    reason: "Newsletter explicitly covering web operations, infrastructure, performance and tooling.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "nl-webopsweekly-com",
    relevant: true,
    reason: "Web-operations newsletter; log monitoring is core web-ops reading.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "nl-console-substack-com",
    relevant: false,
    reason: "Features open-source project releases, not vendor comparison articles.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "pod-303672420",
    relevant: false,
    reason: "SEO show; no developer-infrastructure audience.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "pod-1058718804",
    relevant: false,
    reason: "Retail and e-commerce news; wrong audience entirely.",
  },
  {
    postUrl: "https://posthog.com/blog/best-log-monitoring-tools",
    opportunityId: "pod-1557721177",
    relevant: false,
    reason: "Celebrity interview show; matched the catalogue only through the phrase 'developer experience'.",
  },
  // vinext
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-1566647758",
    relevant: true,
    reason: "Covers front-end frameworks, bundlers and JavaScript runtimes by name in its description.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-1620866569",
    relevant: true,
    reason: "AI devtools show with recent Cloudflare guests; an AI-built framework rebuild is a natural episode.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "nl-frontendfoc-us",
    relevant: true,
    reason: "Weekly web-platform roundup; a Next.js-on-Vite rebuild with benchmarks is standard inclusion.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-1642999321",
    relevant: false,
    reason: "Web performance is the right topic, but the show has been silent since December 2023.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-1523421550",
    relevant: false,
    reason: "Engineering-leadership interviews; the post is a framework-internals story.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-303672420",
    relevant: false,
    reason: "SEO show; page-speed adjacency is not enough to make the audience right.",
  },
  {
    postUrl: "https://blog.cloudflare.com/vinext",
    opportunityId: "pod-1447700156",
    relevant: false,
    reason: "E-commerce operators; no interest in bundler internals.",
  },
  // social-media-metrics-are-all-bad
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1294442001",
    relevant: true,
    reason: "B2B content strategy show whose latest episode is about measuring content without drowning in data.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1496516404",
    relevant: true,
    reason: "B2B SaaS marketing show; a contrarian take on vanity metrics fits its no-fluff format.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-303672420",
    relevant: false,
    reason: "Search-specific measurement show; the post is about social media measurement.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1058718804",
    relevant: false,
    reason: "Retail news show; marketing measurement is not its beat.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1488434209",
    relevant: false,
    reason: "Founder-lifestyle interviews; the analytics angle is too technical for the format.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1236907421",
    relevant: false,
    reason: "YC's own founders-only format does not take outside pitches on marketing analytics.",
  },
  {
    postUrl: "https://posthog.com/blog/social-media-metrics-are-all-bad",
    opportunityId: "pod-1566647758",
    relevant: false,
    reason: "Developer-tools show; the post is a marketing-measurement essay.",
  },
  // implementing-hybrid-semantic-lexical-search
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "nl-frontendfoc-us",
    relevant: true,
    reason: "Web-platform newsletter that routinely links implementation write-ups from web developers.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "pod-303672420",
    relevant: false,
    reason: "ADVERSARIAL: matches hard on 'search' but is about search-engine ranking, not in-product search.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "pod-1566647758",
    relevant: false,
    reason: "Interviews the makers of developer tools; this is a personal site feature, not a tool.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "nl-console-substack-com",
    relevant: false,
    reason: "Open-source project newsletter; nothing was released here.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "nl-weekly-statuscode-com",
    relevant: false,
    reason: "Operations and infrastructure focus; this is application-level product work.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "pod-1206165808",
    relevant: false,
    reason: "Indie Hackers has published no episode since June 2023.",
  },
  {
    postUrl: "https://kentcdodds.com/blog/implementing-hybrid-semantic-lexical-search",
    opportunityId: "pod-1526716139",
    relevant: false,
    reason: "Devotional podcast; no topical relationship at all.",
  },
];
