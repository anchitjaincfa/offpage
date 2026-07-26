"use client";

/**
 * Print / Save as PDF.
 *
 * There is no PDF library in this build and there is not going to be one. The
 * browser already has a typesetter, it already knows the reader's paper size, and
 * the `@media print` rules in `globals.css` are what make its output a document
 * rather than a screenshot of an app. This button is four lines of client code
 * instead of a megabyte of dependency.
 */

import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

export function PrintButton() {
  return (
    <Button variant="outline" onClick={() => window.print()}>
      <Printer className="size-4" />
      Print / Save as PDF
    </Button>
  );
}
