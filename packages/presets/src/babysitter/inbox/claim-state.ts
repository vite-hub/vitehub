import { invariantError } from '@vite-hub/internal/invariant'
import { hasRuntimeType } from '../../internal/runtime-type.ts'
import type { PullRequest } from '../../github/index.ts'
import type { Claim, Snapshot } from './store.ts'

/** REST fields are authoritative; older persisted GraphQL aliases may be stale. */
export function snapshotPullRequest(snapshot: Snapshot): PullRequest {
  const pr = snapshot.pr
  if (!pr?.head?.sha || !pr.head.ref || !pr.base?.ref) throw invariantError(`the inbox claims only hydrated snapshots, which have a head and a base (${snapshot.repository}#${snapshot.number})`)
  return {
    ...pr,
    number: snapshot.number,
    state: String(pr.state).toUpperCase(),
    headRefOid: pr.head.sha,
    headRefName: pr.head.ref,
    baseRefName: pr.base.ref,
    baseRefOid: pr.base.sha ?? '',
    body: pr.body ?? '',
    reviewDecision: pr.reviewDecision ?? '',
    statusCheckRollup: Object.values(snapshot.checks)
      .filter(check => !check.deleted && check.head_sha === pr.head?.sha)
      .map(check => ({ ...check, name: check.name ?? check.context, status: String(check.status ?? '').toUpperCase(), conclusion: String(check.conclusion ?? '').toUpperCase() })),
    headRepository: pr.head.repo ? { nameWithOwner: pr.head.repo.full_name } : null,
        isDraft: Boolean(pr.draft),
    url: pr.html_url ?? '',
    updatedAt: pr.updated_at ?? '',
    title: pr.title ?? '',
    mergeStateStatus: String(pr.mergeable_state ?? 'UNKNOWN').toUpperCase(),
    labels: (pr.labels ?? []).map(label => hasRuntimeType(label, 'string') ? { name: label } : label),
  }
}

/** The indexed columns a claim check reads, so polling never parses the snapshot JSON. `state` is lowercase, as stored. */
export interface ClaimState { lease: string | null; leaseUntil: number; status: Snapshot['status']; state: string | undefined; headSha: string | undefined }

export function claimStateOf(snapshot: Snapshot): ClaimState {
  return { lease: snapshot.lease, leaseUntil: snapshot.leaseUntil, status: snapshot.status, state: snapshot.pr?.state === undefined ? undefined : String(snapshot.pr.state).toLowerCase(), headSha: snapshot.pr?.head?.sha }
}

/** `now` comes from the inbox clock (`PullRequestInbox.now()`), the clock that wrote `leaseUntil`. */
export function claimStopReason(claim: Claim, current: ClaimState | undefined, acceptedSelfHead?: string, now: number = Date.now()): string | undefined {
  if (!current || current.lease !== claim.token || current.leaseUntil <= now) return 'Pull request lease lost.'
  if (current.status === 'terminal' || current.state === 'closed') return 'Pull request is no longer open.'
  const expectedHead = claim.snapshot.pr?.head?.sha
  if (current.headSha !== (acceptedSelfHead ?? expectedHead)) return 'Pull request head changed.'
}


/** A new remote head may be our repair; prove it against the actual provider Git HEAD. */
export function createClaimStopCheck(
  claim: Claim,
  readCurrent: () => Promise<ClaimState | undefined>,
  readProviderHead: () => Promise<string | undefined>,
  now: () => number = Date.now,
): () => Promise<string | undefined> {
  let acceptedSelfHead: string | undefined
  return async (): Promise<string | undefined> => {
    const observed = await readCurrent()
    const reason = claimStopReason(claim, observed, acceptedSelfHead, now())
    if (reason !== 'Pull request head changed.') return reason
    if (acceptedSelfHead && observed?.headSha === claim.snapshot.pr?.head?.sha) return reason
    let providerHead: string | undefined
    try { providerHead = await readProviderHead() }
    catch { return claimStopReason(claim, await readCurrent(), acceptedSelfHead, now()) }
    const current = await readCurrent()
    const latestReason = claimStopReason(claim, current, acceptedSelfHead, now())
    if (latestReason !== 'Pull request head changed.') return latestReason
    if (!providerHead || current?.headSha !== providerHead) return latestReason
    acceptedSelfHead = providerHead
    return undefined
  }
}
