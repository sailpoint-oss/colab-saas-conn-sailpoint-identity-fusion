import { trimStr } from '../utils/safeRead'
import { FusionAction } from './fusionAction'
import { StatusEntitlement } from './statusEntitlement'
import type { FusionCollections } from './fusionCollections'

export type FusionCorrelationStatusContext = {
    /** ISC identity id when an in-scope identity contributes without managed correlation work. */
    scopedContributingFusionIdentityId?: string
}

/**
 * Fusion account collaborator for correlation promises and mark-correlated helpers on one account.
 * Not the business **correlation** process (linking managed source accounts to an ISC identity).
 */
export class FusionCorrelation {
    private correlationPromises: Array<Promise<unknown>> = []

    constructor(private readonly collections: FusionCollections) {}

    get promises(): readonly Promise<unknown>[] {
        return this.correlationPromises
    }

    addPromise(_accountId: string, promise: Promise<unknown>): void {
        if (!promise) return
        this.correlationPromises.push(promise)
    }

    updateStatus(
        setUncorrelated?: (v: boolean) => void,
        onCorrelatedActionGranted?: () => void,
        context?: FusionCorrelationStatusContext
    ): void {
        const hadCorrelated = this.collections.hasAction(FusionAction.Correlated)
        const hasMissingAccounts = this.collections.missingAccountIds.size > 0
        const hasLinkedManagedAccounts = this.collections.accountIds.size > 0
        const hasLinkedFusionIdentity = Boolean(trimStr(context?.scopedContributingFusionIdentityId))
        const noManagedCorrelationWorkRemaining =
            !hasMissingAccounts && !hasLinkedManagedAccounts && hasLinkedFusionIdentity
        const isFullyCorrelated =
            !hasMissingAccounts && (hasLinkedManagedAccounts || noManagedCorrelationWorkRemaining)

        if (isFullyCorrelated) {
            this.collections.statuses.remove(StatusEntitlement.Uncorrelated)
            this.collections.actions.add(FusionAction.Correlated)
            if (setUncorrelated) setUncorrelated(false)
            if (!hadCorrelated) onCorrelatedActionGranted?.()
        } else {
            this.collections.statuses.add(StatusEntitlement.Uncorrelated)
            this.collections.removeActionSilent(FusionAction.Correlated)
            if (setUncorrelated) setUncorrelated(true)
        }
    }

    markCorrelated(accountId: string, promise?: Promise<unknown>): void {
        this.collections.accounts.add(accountId)
        this.collections.accounts.removeMissing(accountId)
        if (promise) {
            this.addPromise(accountId, promise)
        }
    }

    private async resolveReviewPromises(): Promise<void> {
        const promises = this.collections.reviewPromises
        if (promises.length === 0) return

        const reviewResults = await Promise.allSettled(promises)
        for (const result of reviewResults) {
            if (result.status === 'fulfilled' && result.value) {
                this.collections.reviews.addPendingUrl(result.value)
            }
        }
    }

    private async resolveCorrelationPromises(): Promise<void> {
        if (this.correlationPromises.length === 0) return
        await Promise.allSettled(this.correlationPromises)
        this.correlationPromises = []
    }

    resolvePendingReviewUrls(): void {
        const pendingUrls = this.collections.pendingReviewUrls
        if (pendingUrls.size === 0) return

        for (const url of pendingUrls) {
            this.collections.reviews.addFusionReview(url)
        }
    }

    async resolvePendingOperations(awaitCorrelations = true): Promise<void> {
        await this.resolveReviewPromises()
        if (awaitCorrelations) {
            await this.resolveCorrelationPromises()
        }
        this.resolvePendingReviewUrls()
    }
}




