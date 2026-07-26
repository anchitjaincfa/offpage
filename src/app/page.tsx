import { Activity, ArrowRight, Database, Link2, Mail } from "lucide-react";

import { Badge, VerdictBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Stat, StatGrid } from "@/components/ui/stat";
import { envSummary } from "@/lib/env";

const PROBES = [
  "Common Crawl referral params",
  "Wikipedia external links",
  "Hacker News (Algolia)",
  "Wayback first-seen",
  "GitHub issue mentions",
  "Mastodon tags",
] as const;

export default function HomePage() {
  const summary = envSummary();

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-16">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="accent" dot>
            Foundation
          </Badge>
          <Badge variant={summary.demoMode ? "neutral" : "success"}>
            {summary.demoMode ? "Demo mode — no database" : "Database connected"}
          </Badge>
          {summary.hasAnthropic ? (
            <Badge variant="outline">AI rewrite enabled</Badge>
          ) : (
            <Badge variant="outline">Deterministic copy</Badge>
          )}
        </div>

        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          Evidence of earned distribution,{" "}
          <span className="text-primary">probe by probe</span>.
        </h1>

        <p className="max-w-2xl text-base leading-relaxed text-muted-foreground">
          Nobody can prove a post has zero backlinks. Offpage does the honest
          version: it runs every post through independent public evidence probes
          and shows you exactly which ones came back empty — each cell auditable,
          each verdict linked to its source.
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg">
            Run a scan
            <ArrowRight />
          </Button>
          <Button size="lg" variant="outline">
            See a sample audit
          </Button>
        </div>
      </header>

      <StatGrid>
        <Stat
          label="Posts scanned"
          value="—"
          icon={Activity}
          hint="Crawler not wired up yet"
        />
        <Stat
          label="Invisible"
          value="—"
          tone="invisible"
          higherIsBetter={false}
          icon={Link2}
        />
        <Stat label="Earned" value="—" tone="earned" icon={Mail} />
        <Stat
          label="Probe coverage"
          value="0"
          unit="/ 6"
          icon={Database}
          hint="Probe engine lands in workstream 2"
        />
      </StatGrid>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>The verdict ladder</CardTitle>
            <CardDescription>
              One vocabulary, used identically in badges, tables and charts.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <VerdictBadge verdict="earned" />
              <VerdictBadge verdict="faint" />
              <VerdictBadge verdict="invisible" />
              <VerdictBadge verdict="unknown" />
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">
              A probe that errors or rate-limits resolves to{" "}
              <span className="font-medium text-foreground">unknown</span> — it
              is never silently counted as invisible.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Planned probes</CardTitle>
            <CardDescription>
              Free, public, independently verifiable sources.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ul className="flex flex-col gap-2 text-sm">
              {PROBES.map((probe) => (
                <li key={probe} className="flex items-center justify-between gap-3">
                  <span className="text-foreground">{probe}</span>
                  <Badge variant="secondary">Planned</Badge>
                </li>
              ))}
            </ul>
            <Progress value={0} label="Probe engine progress" tone="unknown" />
          </CardContent>
        </Card>
      </div>

      <EmptyState
        icon={Database}
        title="No audits yet"
        description="This is the scaffold: design system, database client and environment contract. The crawler, probe engine and scoring land in the next workstreams."
      />

      <footer className="border-t border-border pt-6 text-xs text-muted-foreground">
        Offpage · {summary.nodeEnv} build
      </footer>
    </main>
  );
}
