import { QueuedItemInfo, QueueStats } from '../clientService/types'
import { formatDetailSuffix, formatMb } from './helpers'
import { LogService, PhaseTimer } from './logService'
import {
    EventCounters,
    OperationPhase,
    OperationRunContext,
    CumulativeOutcomes,
    FETCH_POPULATIONS,
    FetchPopulation,
    formatCorrelationSummarySegment,
    formatCorrelationSummaryValue,
    hasCorrelationActivity,
} from './operationRunContext'

type FusionPendingSnapshot = {
    /** Active Fusion review form definitions fetched this run (report: Fusion Reviews Found). */
    fusionReviewsFound: number
    /** Fusion review form instances fetched this run (report: Fusion Review Instances Found). */
    fusionReviewInstancesFound: number
    /** Fusion review form definitions created this run. */
    formsCreated: number
    /** Fusion review form instances (reviewer assignments) created this run. */
    formInstancesCreated: number
}

export type HeartbeatSnapshot = {
    runContext: OperationRunContext
    queueStats?: QueueStats
    activeItems?: QueuedItemInfo[]
    pendingItems?: QueuedItemInfo[]
    correlationQueuePending?: number
    fusionPending?: FusionPendingSnapshot
    memory?: NodeJS.MemoryUsage
    /** Process `cpuUsage` snapshot for the STATUS CPU segment — not host load or quota. */
    cpu?: NodeJS.CpuUsage
    intervalMs: number
}

export type StatusLineBaselines = {
    previousProcessed?: number
    previousProgressDone?: number
    previousFetchPopulationDone?: Partial<Record<FetchPopulation, number>>
    previousCpu?: NodeJS.CpuUsage
    previousCpuAt?: number
}

export function formatPhaseEndDetailSuffix(detail?: Record<string, unknown>): string {
    if (!detail || Object.keys(detail).length === 0) return ''
    const parts = Object.entries(detail).map(([k, v]) => {
        if (k === 'correlations') return `correlations ${v}`
        return `${k}=${v}`
    })
    return ` ${parts.join(' ')}`
}

export function formatDeltaSuffix(current: number, previous: number | undefined, intervalMs: number): string {
    if (previous === undefined) return ''
    const delta = current - previous
    return `(Δ${delta >= 0 ? '+' : ''}${delta}/${Math.round(intervalMs / 1000)}s)`
}

/** Formats an interval-scoped event count (EVENT_SUMMARY), distinct from cumulative STATUS totals. */
function formatIntervalDeltaCount(count: number, intervalMs: number): string {
    return `+${count}/${Math.round(intervalMs / 1000)}s`
}

function formatProgressSegment(
    done: number,
    total: number,
    unit: string | undefined,
    previousDone: number | undefined,
    intervalMs: number
): string {
    const fraction = `${done}/${total}`
    const deltaSuffix = formatDeltaSuffix(done, previousDone, intervalMs)
    if (unit) {
        return `progress=${fraction} ${unit}${deltaSuffix}`
    }
    return `progress=${fraction}${deltaSuffix}`
}

function formatFetchPopulationSegments(
    runContext: OperationRunContext,
    previousDone: Partial<Record<FetchPopulation, number>> | undefined,
    intervalMs: number
): string[] {
    const progress = runContext.getFetchPopulationProgress()
    return FETCH_POPULATIONS.flatMap((population) => {
        const current = progress[population]
        if (!current || (current.done === 0 && current.total === 0)) return []
        return [
            `${population}=${current.done}/${current.total}${formatDeltaSuffix(
                current.done,
                previousDone?.[population],
                intervalMs
            )}`,
        ]
    })
}

export function formatMatchOutcomesSegment(outcomes: CumulativeOutcomes, includeTotal = false): string {
    const { nonMatch, formsQueued, autoMerged, deferred } = outcomes
    const segment = `matches(${nonMatch}n/${formsQueued}m/${autoMerged}a/${deferred}d)`
    if (!includeTotal) return segment
    return `${segment.slice(0, -1)} total=${nonMatch + formsQueued + autoMerged + deferred})`
}

export function formatDecisionOutcomesSegment(outcomes: CumulativeOutcomes, includeTotal = false): string {
    const { decisionNewIdentity, decisionMerge, decisionNoMatch, decisionAutoMerge } = outcomes
    const segment = `decisions(${decisionNewIdentity}n/${decisionMerge}m/${decisionNoMatch}nm/${decisionAutoMerge}a)`
    if (!includeTotal) return segment
    const total = decisionNewIdentity + decisionMerge + decisionNoMatch + decisionAutoMerge
    return `${segment.slice(0, -1)} total=${total})`
}

export function formatFormOutcomesSegment(formsCreated: number, formInstancesCreated: number): string {
    return `forms=${formsCreated}(${formInstancesCreated})`
}

function shouldShowFormOutcomesInStatus(
    runContext: OperationRunContext,
    pending: FusionPendingSnapshot | undefined
): boolean {
    if (runContext.phase !== 'Process' || !pending) return false
    if (runContext.step === 'form-reconcile') return true
    return pending.formsCreated > 0 || pending.formInstancesCreated > 0
}

function shouldShowMatchOutcomesInStatus(runContext: OperationRunContext): boolean {
    if (runContext.phase !== 'Process') return false
    if (runContext.step === 'uncorrelated-sweep') return true
    const { nonMatch, formsQueued, autoMerged, deferred } = runContext.getCumulativeOutcomes()
    return nonMatch + formsQueued + autoMerged + deferred > 0
}

function shouldShowDecisionOutcomesInStatus(runContext: OperationRunContext): boolean {
    if (runContext.phase !== 'Process') return false
    if (runContext.step === 'process-decisions') return true
    const { decisionNewIdentity, decisionMerge, decisionNoMatch, decisionAutoMerge } =
        runContext.getCumulativeOutcomes()
    return decisionNewIdentity + decisionMerge + decisionNoMatch + decisionAutoMerge > 0
}

function pendingQueueCount(queueStats: QueueStats): number {
    return queueStats.queueLength + (queueStats.rateLimitWaitCount ?? 0)
}

function isApiQueueIdle(queueStats: QueueStats): boolean {
    return queueStats.activeRequests === 0 && pendingQueueCount(queueStats) === 0
}

export function formatApiQueueSegment(
    queueStats: QueueStats,
    previousProcessed: number | undefined,
    intervalMs: number,
    phase: OperationPhase | null
): string | undefined {
    if (phase === 'Refresh' && isApiQueueIdle(queueStats)) {
        return undefined
    }
    const deltaSuffix = formatDeltaSuffix(queueStats.totalProcessed, previousProcessed, intervalMs)
    return `api=${queueStats.activeRequests}a/${pendingQueueCount(queueStats)}q/${queueStats.totalProcessed}c${deltaSuffix}`
}

function shouldShowCorrelationDrainInStatus(
    runContext: OperationRunContext,
    correlationQueuePending: number | undefined
): boolean {
    if (runContext.phase !== 'Output' && runContext.phase !== 'Epilogue') return false
    const runCorrelation = runContext.getRunCorrelationCounters()
    const hasEnqueue =
        runCorrelation.linkAccounts > 0 ||
        runCorrelation.mergeAccounts > 0 ||
        runCorrelation.linkTriggers > 0 ||
        runCorrelation.mergeTriggers > 0
    return hasEnqueue || (correlationQueuePending ?? 0) > 0
}

function formatCorrelationDrainSegment(
    runContext: OperationRunContext,
    correlationQueuePending: number | undefined
): string | undefined {
    const runCorrelation = runContext.getRunCorrelationCounters()
    const value = formatCorrelationSummaryValue(runCorrelation, { cumulative: true })
    const pending = correlationQueuePending ?? 0
    if (!value && pending === 0) return undefined
    const parts = value ? [value] : []
    if (pending > 0) {
        parts.push(`pending=${pending}`)
    }
    if (parts.length === 0) return undefined
    return `correlations ${parts.join(' ')}`
}

function formatCpuSegment(
    cpu: NodeJS.CpuUsage | undefined,
    previousCpu: NodeJS.CpuUsage | undefined,
    previousCpuAt: number | undefined,
    now: number
): string | undefined {
    if (!cpu || !previousCpu || previousCpuAt === undefined) return undefined
    const wallMs = now - previousCpuAt
    if (wallMs <= 0) return undefined
    const deltaUs = cpu.user - previousCpu.user + (cpu.system - previousCpu.system)
    const percent = Math.round((deltaUs / (wallMs * 1000)) * 100)
    return `cpu=${percent}%`
}

export function formatStatusLine(
    snapshot: HeartbeatSnapshot,
    baselines: StatusLineBaselines,
    intervalMs: number
): string {
    const { runContext, queueStats, memory, cpu, pendingItems, fusionPending, correlationQueuePending } = snapshot
    const { previousProcessed, previousProgressDone, previousFetchPopulationDone, previousCpu, previousCpuAt } =
        baselines
    const parts: string[] = ['STATUS']

    if (runContext.phase) parts.push(`phase=${runContext.phase}`)
    if (runContext.step) parts.push(`step=${runContext.step}`)
    if (runContext.phase === 'Fetch') {
        parts.push(...formatFetchPopulationSegments(runContext, previousFetchPopulationDone, intervalMs))
    } else if (runContext.progress) {
        const { done, total, unit } = runContext.progress
        parts.push(formatProgressSegment(done, total, unit, previousProgressDone, intervalMs))
    }

    if (shouldShowMatchOutcomesInStatus(runContext)) {
        parts.push(formatMatchOutcomesSegment(runContext.getCumulativeOutcomes()))
    }

    if (shouldShowDecisionOutcomesInStatus(runContext)) {
        parts.push(formatDecisionOutcomesSegment(runContext.getCumulativeOutcomes()))
    }

    if (shouldShowFormOutcomesInStatus(runContext, fusionPending)) {
        parts.push(formatFormOutcomesSegment(fusionPending!.formsCreated, fusionPending!.formInstancesCreated))
    }

    if (runContext.phase === 'Refresh') {
        const phaseCorrelation = runContext.getPhaseCorrelationCounters()
        if (phaseCorrelation.linkTriggers > 0 || phaseCorrelation.mergeTriggers > 0) {
            const segment = formatCorrelationSummarySegment(phaseCorrelation, {
                cumulative: true,
                excludeCorrelatedAction: runContext.excludeCorrelatedActionInSummaries,
            })
            if (segment) parts.push(segment)
        }
    }

    if (shouldShowCorrelationDrainInStatus(runContext, correlationQueuePending)) {
        const drainSegment = formatCorrelationDrainSegment(runContext, correlationQueuePending)
        if (drainSegment) parts.push(drainSegment)
    }

    if (queueStats) {
        const apiQueueSegment = formatApiQueueSegment(queueStats, previousProcessed, intervalMs, runContext.phase)
        if (apiQueueSegment) {
            parts.push(apiQueueSegment)
        }
        if (queueStats.queueLength > 0 && pendingItems && pendingItems.length > 0) {
            parts.push(`queue-pending=${groupActiveLabels(pendingItems)}`)
        }
    }

    const fusionReviewInventory = formatFusionReviewInventory(fusionPending, runContext.phase)
    if (fusionReviewInventory) parts.push(fusionReviewInventory)

    if (memory) {
        // Megabytes only. heapUsed/rss exceeds 100% when V8 still counts pages the OS has
        // compressed or dropped from the resident set, which reads as impossible usage.
        parts.push(`mem=${formatMb(memory.rss)}MB heap=${formatMb(memory.heapUsed)}MB`)
    }

    const cpuSegment = formatCpuSegment(cpu, previousCpu, previousCpuAt, Date.now())
    if (cpuSegment) parts.push(cpuSegment)

    parts.push(`elapsed=${PhaseTimer.formatElapsed(Date.now() - runContext.operationStartedAt)}`)

    return parts.join(' ')
}

export function formatEventSummaryLines(
    events: EventCounters,
    phase: OperationPhase | null = null,
    intervalMs: number,
    options?: { excludeCorrelatedAction?: boolean }
): string[] {
    const lines: string[] = []
    const inProcessPhase = phase === 'Process'

    if (inProcessPhase) {
        const hasReviewOrMergeOutcomes = events.formsQueued > 0 || events.autoMerged > 0 || events.matchDeferred > 0
        const matchParts: string[] = []
        if (hasReviewOrMergeOutcomes && events.nonMatch > 0) {
            matchParts.push(`non-matched=${formatIntervalDeltaCount(events.nonMatch, intervalMs)}`)
        }
        if (events.formsQueued > 0) {
            matchParts.push(`manual=${formatIntervalDeltaCount(events.formsQueued, intervalMs)}`)
        }
        if (events.autoMerged > 0) {
            matchParts.push(`auto=${formatIntervalDeltaCount(events.autoMerged, intervalMs)}`)
        }
        if (events.matchDeferred > 0) {
            matchParts.push(`deferred=${formatIntervalDeltaCount(events.matchDeferred, intervalMs)}`)
        }
        if (matchParts.length > 0) {
            lines.push(`EVENT_SUMMARY matches ${matchParts.join(' ')}`)
        }

        if (events.newIdentityAssignment > 0) {
            lines.push(`EVENT_SUMMARY forms new-identity-assignment=${events.newIdentityAssignment}`)
        }

        const decisionParts: string[] = []
        if (events.decisionNewIdentity > 0) {
            decisionParts.push(`new-identity=${formatIntervalDeltaCount(events.decisionNewIdentity, intervalMs)}`)
        }
        if (events.decisionMerge > 0) {
            decisionParts.push(`merge=${formatIntervalDeltaCount(events.decisionMerge, intervalMs)}`)
        }
        if (events.decisionNoMatch > 0) {
            decisionParts.push(`no-match=${formatIntervalDeltaCount(events.decisionNoMatch, intervalMs)}`)
        }
        if (events.decisionAutoMerge > 0) {
            decisionParts.push(`auto-merge=${formatIntervalDeltaCount(events.decisionAutoMerge, intervalMs)}`)
        }
        if (decisionParts.length > 0) {
            lines.push(`EVENT_SUMMARY decisions ${decisionParts.join(' ')}`)
        }

        if (events.emailSent > 0) {
            lines.push(`EVENT_SUMMARY email=${formatIntervalDeltaCount(events.emailSent, intervalMs)}`)
        }
    }

    if (hasCorrelationActivity(events.correlation)) {
        const segment = formatCorrelationSummarySegment(events.correlation, {
            intervalMs,
            cumulative: false,
            excludeCorrelatedAction: options?.excludeCorrelatedAction,
        })
        if (segment) lines.push(`EVENT_SUMMARY ${segment}`)
    }

    return lines
}

/** Matches pagination suffixes such as `[offset 18500]` or `[page, offset 250]`. */
const OFFSET_LABEL_SUFFIX = /\[(?:page(?: \d+)?, )?offset (\d+)\]$/

const FETCH_ACCOUNTS_LABEL_PREFIX = /^SourceService>fetchAccountsBySourceId(?:Generator)? /

/** Per-account correlation labels share a base prefix; aggregate counts in queue-pending. */
const CORRELATE_ACCOUNTS_LABEL_PREFIX = /^IdentityService>correlateAccounts(?: .+)?$/

export function countCorrelationQueuePending(pendingItems: QueuedItemInfo[] | undefined): number {
    if (!pendingItems || pendingItems.length === 0) return 0
    return pendingItems.filter((item) => item.label != null && CORRELATE_ACCOUNTS_LABEL_PREFIX.test(item.label)).length
}

type ParsedQueueLabel = { kind: 'paginated'; base: string; offset: number } | { kind: 'plain'; label: string }

function parseQueueLabel(label: string): ParsedQueueLabel {
    const match = label.match(OFFSET_LABEL_SUFFIX)
    if (match && match.index !== undefined) {
        return {
            kind: 'paginated',
            base: label.slice(0, match.index).trimEnd(),
            offset: Number(match[1]),
        }
    }
    return { kind: 'plain', label }
}

function formatPaginatedGroupBase(base: string): string {
    return base.replace(FETCH_ACCOUNTS_LABEL_PREFIX, '')
}

function normalizePlainQueueLabel(label: string): string {
    if (CORRELATE_ACCOUNTS_LABEL_PREFIX.test(label)) {
        return 'IdentityService>correlateAccounts'
    }
    return label
}

function formatPlainGroupLabel(label: string, count: number): string {
    return count > 1 ? `${label}×${count}` : label
}

export function groupActiveLabels(activeItems: QueuedItemInfo[] | undefined, limit = 3): string {
    if (!activeItems || activeItems.length === 0) return 'none'

    const plainCounts = new Map<string, number>()
    const paginatedOffsets = new Map<string, number[]>()

    for (const item of activeItems) {
        const raw = item.label ?? 'unknown'
        const parsed = parseQueueLabel(raw)
        if (parsed.kind === 'paginated') {
            const offsets = paginatedOffsets.get(parsed.base) ?? []
            offsets.push(parsed.offset)
            paginatedOffsets.set(parsed.base, offsets)
        } else {
            const label = normalizePlainQueueLabel(parsed.label)
            plainCounts.set(label, (plainCounts.get(label) ?? 0) + 1)
        }
    }

    type LabelGroup = { text: string; count: number }
    const groups: LabelGroup[] = []

    for (const [label, count] of plainCounts) {
        groups.push({ text: formatPlainGroupLabel(label, count), count })
    }

    for (const [base, offsets] of paginatedOffsets) {
        const sortedOffsets = [...offsets].sort((a, b) => a - b)
        groups.push({
            text: `${formatPaginatedGroupBase(base)} [${sortedOffsets.join(', ')}]`,
            count: offsets.length,
        })
    }

    return groups
        .sort((a, b) => b.count - a.count)
        .slice(0, limit)
        .map((group) => group.text)
        .join(', ')
}

function formatFusionReviewInventory(pending: FusionPendingSnapshot | undefined, phase: OperationPhase | null): string {
    if (phase !== 'Fetch' || !pending) return ''
    const parts: string[] = []
    if (pending.fusionReviewsFound > 0) parts.push(`fusion-reviews=${pending.fusionReviewsFound}`)
    if (pending.fusionReviewInstancesFound > 0) {
        parts.push(`fusion-review-instances=${pending.fusionReviewInstancesFound}`)
    }
    if (parts.length === 0) return ''
    return parts.join(' ')
}

export function formatStallWarning(
    unchangedMs: number,
    activeItems: QueuedItemInfo[] | undefined,
    pendingItems?: QueuedItemInfo[]
): string {
    const pendingSuffix = pendingItems && pendingItems.length > 0 ? ` | pending=${groupActiveLabels(pendingItems)}` : ''
    return `WARN STALL api-queue completed unchanged ${Math.round(unchangedMs / 1000)}s | active=${groupActiveLabels(activeItems)}${pendingSuffix}`
}

export class OperationHeartbeat {
    private interval?: ReturnType<typeof setInterval>
    private previousProcessed?: number
    private previousProgressDone?: number
    private previousPhase?: OperationPhase | null
    private previousProgressUnit?: string
    private previousFetchPopulationDone: Partial<Record<FetchPopulation, number>> = {}
    private previousCpu?: NodeJS.CpuUsage
    private previousCpuAt?: number
    private zeroDeltaTicks = 0

    constructor(
        private readonly log: LogService,
        private readonly getSnapshot: () => HeartbeatSnapshot
    ) {}

    start(): void {
        if (this.interval) return
        const snapshot = this.getSnapshot()
        this.previousCpu = snapshot.cpu
        this.previousCpuAt = Date.now()
        this.interval = setInterval(() => this.tick(), snapshot.intervalMs)
    }

    stop(): void {
        if (this.interval === undefined) return
        clearInterval(this.interval)
        this.interval = undefined
        this.previousProcessed = undefined
        this.previousProgressDone = undefined
        this.previousPhase = undefined
        this.previousProgressUnit = undefined
        this.previousFetchPopulationDone = {}
        this.previousCpu = undefined
        this.previousCpuAt = undefined
        this.zeroDeltaTicks = 0
    }

    private resetProgressBaselineIfContextChanged(runContext: OperationRunContext): void {
        const phase = runContext.phase
        const unit = runContext.progress?.unit
        const phaseChanged = this.previousPhase !== undefined && phase !== this.previousPhase
        const unitChanged = this.previousProgressUnit !== undefined && unit !== this.previousProgressUnit
        const progressReset =
            runContext.progress !== undefined &&
            this.previousProgressDone !== undefined &&
            runContext.progress.done < this.previousProgressDone &&
            !phaseChanged &&
            !unitChanged

        if (phaseChanged || unitChanged || progressReset) {
            this.previousProgressDone = undefined
        }
    }

    tick(): void {
        const snapshot = this.getSnapshot()
        const { runContext, queueStats, activeItems, pendingItems } = snapshot

        this.resetProgressBaselineIfContextChanged(runContext)

        const statusLine = formatStatusLine(
            snapshot,
            {
                previousProcessed: this.previousProcessed,
                previousProgressDone: this.previousProgressDone,
                previousFetchPopulationDone: this.previousFetchPopulationDone,
                previousCpu: this.previousCpu,
                previousCpuAt: this.previousCpuAt,
            },
            snapshot.intervalMs
        )
        const stallDetected =
            queueStats !== undefined &&
            (queueStats.activeRequests > 0 || pendingQueueCount(queueStats) > 0) &&
            this.previousProcessed !== undefined &&
            queueStats.totalProcessed === this.previousProcessed

        if (stallDetected) {
            this.zeroDeltaTicks++
        } else {
            this.zeroDeltaTicks = 0
        }

        const statusSuffix = this.zeroDeltaTicks >= 2 ? ' | stall=YES' : ''

        if (this.zeroDeltaTicks >= 2) {
            this.log.info(`${statusLine}${statusSuffix}`)
            if (this.zeroDeltaTicks === 2) {
                this.log.warn(formatStallWarning(snapshot.intervalMs * this.zeroDeltaTicks, activeItems, pendingItems))
            }
        } else {
            this.log.info(statusLine)
        }

        const events = runContext.flushEventCounters()
        for (const line of formatEventSummaryLines(events, runContext.phase, snapshot.intervalMs, {
            excludeCorrelatedAction: runContext.excludeCorrelatedActionInSummaries,
        })) {
            this.log.info(line)
        }

        if (runContext.progress) {
            this.previousProgressDone = runContext.progress.done
        }
        if (runContext.phase === 'Fetch') {
            for (const [population, progress] of Object.entries(runContext.getFetchPopulationProgress())) {
                this.previousFetchPopulationDone[population as FetchPopulation] = progress.done
            }
        } else {
            this.previousFetchPopulationDone = {}
        }
        this.previousPhase = runContext.phase
        this.previousProgressUnit = runContext.progress?.unit
        if (snapshot.cpu) {
            this.previousCpu = snapshot.cpu
            this.previousCpuAt = Date.now()
        }
        if (queueStats) {
            this.previousProcessed = queueStats.totalProcessed
        }
    }
}

export { formatDetailSuffix }
