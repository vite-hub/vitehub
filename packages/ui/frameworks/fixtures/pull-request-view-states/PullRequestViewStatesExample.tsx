import { useState } from "react";
import { PullRequestView } from "../../.generated/react/components/vitehub/pull-request-view/index.ts";
import { both, checks, closed, draft, full, hostile, hostileChecks, hostileMerge, merged, mixedChecks, skippedChecks, unknown, unknownChecks } from "./data.ts";

export function PullRequestViewStatesExample() {
  const [log, setLog] = useState<string[]>([]);
  const [bound, setBound] = useState<string>();
  const [owned, setOwned] = useState("");
  const note = (name: string) => (payload: unknown) => setLog((list) => [...list, `${name} ${JSON.stringify(payload)}`]);
  return (
    <div data-slot="example-pull-request-view" style={{ maxWidth: "44rem" }}>
      <div data-slot="example-full">
        <PullRequestView
          pull={full}
          checks={checks}
          maxChecks={3}
          mergeState="blocked"
          canReview
          className="example-class"
          onSubmit={note("full submit")}
          onOpen={note("full open")}
          onSummaryChange={note("full summary")}
          review-note="sends 2 comments"
          before={<p data-slot="example-before">Before</p>}
          description={<p data-slot="example-description">Rendered by the app</p>}
        >
          <p data-slot="example-default">After</p>
        </PullRequestView>
      </div>
      <div data-slot="example-draft"><PullRequestView pull={draft} checks={checks.slice(1, 3)} mergeState="clean" /></div>
      <div data-slot="example-merged"><PullRequestView pull={merged} /></div>
      <div data-slot="example-closed"><PullRequestView pull={closed} mergeState="conflicts" /></div>
      <div data-slot="example-both"><PullRequestView pull={both} checks={checks.slice(4, 6)} maxChecks={2} mergeState="behind" /></div>
      <div data-slot="example-skipped-list"><PullRequestView pull={draft} checks={skippedChecks} /></div>
      <div data-slot="example-mixed-list"><PullRequestView pull={draft} checks={mixedChecks} /></div>
      <div data-slot="example-unknown-list"><PullRequestView pull={draft} checks={unknownChecks} /></div>
      <div data-slot="example-hostile-list"><PullRequestView pull={draft} checks={hostileChecks} /></div>
      <div data-slot="example-unknown"><PullRequestView pull={unknown} /></div>
      <div data-slot="example-empty"><PullRequestView><p data-slot="example-default">Nothing selected</p></PullRequestView></div>
      <div data-slot="example-loading"><PullRequestView pull={full} loading canReview /></div>
      <div data-slot="example-hostile"><PullRequestView pull={hostile} checks={hostileChecks} mergeState={hostileMerge} /></div>
      <div data-slot="example-controlled">
        <PullRequestView pull={draft} canReview pending={2} summary="Kept" onSubmit={note("controlled submit")} onSummaryChange={note("controlled summary")} />
      </div>
      <div data-slot="example-pending"><PullRequestView pull={draft} canReview pending={1} defaultSummary="  " onSubmit={note("pending submit")} /></div>
      <div data-slot="example-busy">
        <PullRequestView
          pull={draft}
          canReview
          busy
          defaultSummary="Typed"
          reviewLabel="Verdict"
          summaryLabel="Notes"
          summaryPlaceholder="Write here"
          approveLabel="Accept"
          requestChangesLabel="Ask for changes"
          commentLabel="Say something"
        />
      </div>
      <div data-slot="example-bound">
        <PullRequestView pull={draft} canReview summary={bound} onSummaryChange={setBound} />
        <output data-slot="example-bound-value">{bound ?? "unset"}</output>
      </div>
      <div data-slot="example-owned"><PullRequestView pull={draft} canReview summary={owned} onSummaryChange={setOwned} /></div>
      <output data-slot="example-log">{log.join(" | ")}</output>
    </div>
  );
}
