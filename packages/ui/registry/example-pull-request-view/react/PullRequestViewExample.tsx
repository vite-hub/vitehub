"use client";

import { useState } from "react";
import { PullRequestView } from "../../pull-request-view/react/index.ts";
import { checks, full } from "../data.ts";

export function PullRequestViewExample() {
  const [verdict, setVerdict] = useState("");
  return (
    <div data-slot="example-pull-request-view">
      <PullRequestView pull={full} checks={checks} canReview onSubmit={({ event }) => setVerdict(event)} />
      <output data-slot="example-verdict">{verdict}</output>
    </div>
  );
}
