"use client";

/**
 * Cost per post is a buyer input, never an assumption.
 *
 * Until a number is entered there is no "estimated invisible content spend" tile —
 * there is this prompt instead. Inventing a plausible $250/post would make the
 * headline figure fiction, and the figure is the whole point of the screen.
 */

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface CostPerPostControlProps {
  siteSlug: string;
  basePath: string;
  /** Current value in whole dollars, or null when the buyer has not set one. */
  currentDollars: number | null;
}

export function CostPerPostControl({
  siteSlug,
  basePath,
  currentDollars,
}: CostPerPostControlProps) {
  const router = useRouter();
  const [editing, setEditing] = useState(currentDollars === null);
  const [value, setValue] = useState(
    currentDollars === null ? "" : String(currentDollars),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams({ site: siteSlug });
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      params.set("cpp", String(Math.round(parsed)));
    }
    setEditing(false);
    router.replace(`${basePath}?${params.toString()}`, { scroll: false });
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        <Pencil aria-hidden="true" className="size-3" />
        Using ${currentDollars} per post — change
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="mt-1 flex flex-wrap items-end gap-2">
      <div className="min-w-0">
        <Label htmlFor="cost-per-post" className="text-xs">
          Your fully-loaded cost per post (USD)
        </Label>
        <Input
          id="cost-per-post"
          name="cpp"
          numeric
          inputMode="decimal"
          placeholder="e.g. 800"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="mt-1 h-8 w-32"
        />
      </div>
      <Button type="submit" size="sm">
        Apply
      </Button>
    </form>
  );
}
