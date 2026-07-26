import Link from "next/link";
import {
  ArrowRight,
  CircleCheck,
  Mic,
  Newspaper,
  Quote,
  ShieldCheck,
} from "lucide-react";

import { VERDICT_PRESENTATION, VERDICTS } from "@/contracts/audit";
import { PROBE_SET_V1, VERDICT_BEARING_PROBES } from "@/contracts/probes";
import { Badge, VerdictBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata = {
  title: "Offpage — You scaled content. The internet didn't notice.",
  description:
    "Offpage finds which posts earned no verifiable outside mention, then builds a human-approved plan to place the best ones in relevant podcasts, newsletters and expert requests.",
};

const PLACEMENT_TYPES = [
  {
    icon: Mic,
    title: "Podcast bookings",
    body: "Shows whose recent episodes actually cover your topic, ranked by how likely they are to take a guest.",
  },
  {
    icon: Newspaper,
    title: "Newsletter placements",
    body: "Publications that have written about your subject before, with the issue that proves it.",
  },
  {
    icon: Quote,
    title: "Expert quote requests",
    body: "Journalist requests matched to the posts where you already have something to say.",
  },
];

const contextualCount = PROBE_SET_V1.length - VERDICT_BEARING_PROBES.length;

export default function HomePage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-6 pb-24">
      <section className="pt-20 pb-16 sm:pt-28">
        <Badge variant="accent" className="mb-6">
          Earned distribution, not link buying
        </Badge>

        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
          You scaled content.
          <br />
          The internet didn&rsquo;t notice.
        </h1>

        <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
          Offpage finds which posts earned no verifiable outside mention, then builds a
          human-approved plan to place the best ones in relevant podcasts, newsletters and
          expert requests.
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link href="/app" className={buttonClasses("default", "lg", "gap-2")}>
            Preview my audit
            <ArrowRight className="size-4" />
          </Link>
          <Link href="/methodology" className={buttonClasses("outline", "lg")}>
            See how we check
          </Link>
        </div>

        <p className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0" />
          Earned placements only. No paid links. No auto-send.
        </p>
      </section>

      <section className="border-t border-border py-16">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">
              Publishing more posts adds to the pile
            </h2>
            <div className="mt-4 space-y-4 text-muted-foreground">
              <p>
                You fired the agency, wired up an AI content stack, and started shipping
                twenty posts a month. Traffic flatlined. External links, podcast mentions
                and newsletter pickups all sat at zero.
              </p>
              <p>
                Google reads a publishing spike with no earned signals behind it and files
                the whole batch as spam. The fix is not more posts. It is evidence that
                somebody outside your own domain found one worth citing.
              </p>
            </div>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>What we actually check</CardTitle>
              <CardDescription>
                {VERDICT_BEARING_PROBES.length} verdict-bearing probes, plus{" "}
                {contextualCount} contextual. Every result links back to its raw source.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {PROBE_SET_V1.map((probe) => (
                <div key={probe.id} className="flex items-start gap-3 text-sm">
                  <CircleCheck className="mt-0.5 size-4 shrink-0 text-primary" />
                  <div>
                    <span className="font-medium">{probe.displayName}</span>
                    {!probe.verdictBearing ? (
                      <Badge variant="outline" className="ml-2">
                        contextual
                      </Badge>
                    ) : null}
                    {probe.requiresCredential ? (
                      <Badge variant="outline" className="ml-2">
                        needs your key
                      </Badge>
                    ) : null}
                    <p className="mt-0.5 text-muted-foreground">{probe.description}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </section>

      <section className="border-t border-border py-16">
        <h2 className="text-2xl font-semibold tracking-tight">
          We will never tell you a post has zero backlinks
        </h2>
        <p className="mt-4 max-w-3xl text-muted-foreground">
          No free source provides a complete backlink index, so nobody can honestly prove
          that. What we can do is run your post through named public probes and show you
          exactly what each one returned — with a rate-limited probe never quietly counted
          as absence.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {VERDICTS.map((verdict) => (
            <Card key={verdict}>
              <CardContent className="pt-6">
                <VerdictBadge verdict={verdict} />
                <p className="mt-3 text-sm text-muted-foreground">
                  {VERDICT_PRESENTATION[verdict].statement}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="border-t border-border py-16">
        <h2 className="text-2xl font-semibold tracking-tight">
          Then we do the part the audit tools stop before
        </h2>
        <p className="mt-4 max-w-3xl text-muted-foreground">
          BuzzSumo shows you what content is working and who is linking to it, then stops.
          Offpage ranks the posts worth rescuing, matches each to named outlets, drafts the
          pitch, and tracks the placement until the link is verified live.
        </p>

        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {PLACEMENT_TYPES.map(({ icon: Icon, title, body }) => (
            <Card key={title}>
              <CardHeader>
                <Icon className="size-5 text-primary" />
                <CardTitle className="mt-3 text-base">{title}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{body}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </main>
  );
}
