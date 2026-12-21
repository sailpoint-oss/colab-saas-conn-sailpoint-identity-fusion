import type { TemplateDelegate as HandlebarsTemplateDelegate } from 'handlebars'
import { FormInstanceResponseV2025, WorkflowV2025, WorkflowsV2025ApiTestWorkflowRequest } from 'sailpoint-api-client'
import { FusionConfig, SourceType } from '../../model/config'
import { ClientService } from '../clientService'
import { LogService } from '../logService'
import { IdentityService } from '../identityService'
import { SourceService } from '../sourceService'
import { WorkflowService } from '../workflowService'
import { assert, softAssert } from '../../utils/assert'
import { createUrlContext, getUIOriginFromBaseUrl, UrlContext } from '../../utils/url'
import { pickAttributes } from '../../utils/attributes'
import { mapScoreReportsForFusionReport, buildFusionReportMatchesForReviewEmail } from '../fusionService/helpers'
import type { FusionMatch, ScoreReport } from '../matchingService/types'
import { compileEmailTemplates, renderFusionReviewEmail, FusionReviewEmailData } from './helpers'
import { registerHandlebarsHelpers } from './messagingHandlebarsRegistration'
import { normalizeEmailValue, sanitizeRecipients, buildEmailWorkflowTriggerInput } from './email'
import { buildTruncationNoticeHtml, resolveEffectiveLocale, translate, translateWithParams } from './localization'

export interface FusionEmailContext {
    accountName: string
    accountSource: string
    sourceType?: SourceType
    accountId?: string
    /** Machine account (`Account.isMachine`). Selects the machine-accounts link. */
    isMachine?: boolean
    accountEmail?: string
    accountAttributes: Record<string, unknown>
    candidates?: Array<{
        id: string
        name: string
        attributes: Record<string, unknown>
        exact?: boolean
        scores?: ScoreReport[]
    }>
    /** Prefer this over `candidates` — same label/score mapping as dry-run reports. */
    fusionMatches?: FusionMatch[]
    maxCandidates?: number
}

export class EmailService {
    public static readonly WORKFLOW_COMBINED_LIMIT_BYTES = 1_500_000
    public static readonly WORKFLOW_COMBINED_SAFETY_MARGIN_BYTES = 200_000
    public static readonly FALLBACK_MAX_TEST_INPUT_BYTES = 120_000
    public static readonly TRUNCATION_NOTICE_HTML =
        '<div style="margin-top:16px;padding:12px;border:1px solid #fde68a;border-left:6px solid #f59e0b;background:#fffbeb;color:#92400e;font-size:12px;">Report content was truncated to fit ISC workflow input size limits.</div>'

    protected templates: Map<string, HandlebarsTemplateDelegate>
    protected urlContext: UrlContext
    protected isDevelopmentMode: boolean
    protected emailSenderWorkflowDefinitionBytes: number | undefined

    constructor(
        protected config: FusionConfig,
        protected log: LogService,
        protected client: ClientService,
        protected sources: SourceService,
        protected identities?: IdentityService,
        protected workflows?: WorkflowService
    ) {
        this.workflows = workflows ?? new WorkflowService(config, log, client, sources)
        registerHandlebarsHelpers()
        this.templates = compileEmailTemplates()
        this.urlContext = createUrlContext(config.baseurl)
        this.isDevelopmentMode = false
    }

    /**
     * Build the standard email header subtitle.
     */
    public buildEmailHeaderSubtitle(locale?: string): string | undefined {
        const configured = (this.config as FusionConfig & { emailHeaderSubtitle?: string }).emailHeaderSubtitle
        if (configured) return configured

        if (!this.config.baseurl || typeof this.config.baseurl !== 'string') return undefined

        try {
            const parsed = new URL(this.config.baseurl)
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
        } catch {
            return undefined
        }

        const origin = getUIOriginFromBaseUrl(this.config.baseurl)
        if (!origin) return undefined

        const host = origin.replace(/^https?:\/\//, '')
        const sourceProvider = this.sources as SourceService & {
            fusionSource?: { name?: string }
            getFusionSource?: () => { name?: string } | undefined
        }
        const sourceObj = sourceProvider?.fusionSource
        let sourceName: string
        if (sourceObj && typeof sourceObj === 'object' && 'name' in sourceObj) {
            sourceName = sourceObj.name || translate('fusion_source_fallback', locale)
        } else {
            const fetched = sourceProvider?.getFusionSource?.()
            sourceName = fetched?.name || translate('fusion_source_fallback', locale)
        }
        return translateWithParams('email_header_subtitle', locale, { host, sourceName })
    }

    /**
     * Send review email to reviewers for a newly created form instance.
     */
    public async sendFusionEmail(formInstance: FormInstanceResponseV2025, context?: FusionEmailContext): Promise<void> {
        assert(formInstance, 'Form instance is required')
        assert(formInstance.recipients && formInstance.recipients.length > 0, 'Form instance recipients are required')

        const workflow = await this.getWorkflow()
        assert(workflow, 'Email workflow is required')

        const recipientIds = (formInstance.recipients?.map((r) => r.id).filter(Boolean) as string[]) ?? []
        assert(recipientIds.length > 0, 'Recipient IDs are required')

        const recipients = await this.getRecipientEmails(recipientIds)
        if (recipients.length === 0) {
            this.log.warn(`No email addresses found for recipient IDs: ${recipientIds.join(', ')}`)
            return
        }

        const accountName = context?.accountName || 'Unknown Account'
        const accountSource = context?.accountSource || 'Unknown Source'

        const selectedAttributes =
            this.config.fusionFormAttributes && this.config.fusionFormAttributes.length > 0
                ? this.config.fusionFormAttributes
                : ['id', 'name', 'email', 'status', 'department', 'title']

        const pickedAccountAttributes = context?.accountAttributes
            ? pickAttributes(context.accountAttributes, selectedAttributes)
            : {}

        const candidates = context?.candidates || []
        const accountId = context?.accountId
        const accountUrl = accountId
            ? this.urlContext.accountManagement(accountId, context?.isMachine === true)
            : undefined
        const accountEmail = normalizeEmailValue(context?.accountEmail)[0]

        const sourceTypeInput = context?.sourceType
        const sourceType =
            sourceTypeInput === SourceType.Authoritative || sourceTypeInput === SourceType.Record
                ? (sourceTypeInput as SourceType)
                : sourceTypeInput === SourceType.Orphan
                  ? (sourceTypeInput as SourceType)
                  : undefined

        const reviewMatches =
            context?.fusionMatches && context.fusionMatches.length > 0
                ? buildFusionReportMatchesForReviewEmail(context.fusionMatches, this.urlContext, context.maxCandidates)
                : candidates.map((candidate) => ({
                      identityName: candidate.name || 'Unknown',
                      identityId: candidate.id || undefined,
                      identityUrl: this.urlContext.identity(candidate.id),
                      isMatch: true,
                      exact: Boolean(candidate.exact),
                      scores: mapScoreReportsForFusionReport(candidate.scores || []),
                  }))

        const primaryRecipientId = recipientIds[0]
        const locale = await this.getRecipientLocale(primaryRecipientId)

        const emailData: FusionReviewEmailData = {
            totalAccounts: 1,
            matches: reviewMatches.length,
            reportDate: new Date(),
            formInstanceId: formInstance.id,
            formUrl: formInstance.standAloneFormUrl ?? undefined,
            headerSubtitle: this.buildEmailHeaderSubtitle(locale),
            locale,
            accounts: [
                {
                    accountName,
                    accountSource,
                    sourceType,
                    accountId: accountId || undefined,
                    accountUrl,
                    accountEmail,
                    accountAttributes: pickedAccountAttributes,
                    matches: reviewMatches,
                },
            ],
        }

        const body = renderFusionReviewEmail(this.templates, emailData)
        const subject = translateWithParams('review_email_subject', locale, {
            accountName,
            accountSource,
        })

        await this.sendEmail(recipients, subject, body, { formId: formInstance.id, locale })
    }

    /**
     * Refresh byte count of serialized workflow definition.
     */
    public async refreshEmailWorkflowDefinitionBytes(): Promise<void> {
        try {
            const workflow = await this.getWorkflow()
            if (!workflow?.id) return

            const definition = await this.client.call<unknown>(
                async (api) => {
                    const workflowsApi = api.workflows as {
                        getWorkflow?: (params: { id: string }) => Promise<{ data?: unknown } | unknown>
                    }
                    const resp = await workflowsApi?.getWorkflow?.({ id: workflow.id! })
                    return resp && typeof resp === 'object' && 'data' in resp
                        ? (resp as { data?: unknown }).data
                        : resp
                },
                { context: `EmailService>getWorkflow id=${workflow.id}` }
            )
            if (definition) {
                this.emailSenderWorkflowDefinitionBytes = Buffer.byteLength(JSON.stringify(definition), 'utf8')
            }
        } catch {
            this.emailSenderWorkflowDefinitionBytes = undefined
        }
    }

    /**
     * Send email to recipients via workflow execution.
     */
    public async sendEmail(
        recipients: string[],
        subject: string,
        body: string,
        options?: { formId?: string; locale?: string }
    ): Promise<void> {
        assert(recipients && recipients.length > 0, 'Email recipients are required')
        assert(subject, 'Email subject is required')
        assert(body, 'Email body is required')

        const validRecipients = sanitizeRecipients(recipients)
        if (validRecipients.length === 0) {
            this.log.warn('No valid email recipients found after filtering empty/invalid emails')
            return
        }

        const workflow = await this.getWorkflow()
        assert(workflow.id, 'Email workflow ID is required')

        await this.refreshEmailWorkflowDefinitionBytes()

        const maxSerializedInputBytes = this.getMaxTestWorkflowInputBytes()
        const fittedBody = this.fitEmailBodyToWorkflowLimit(
            subject,
            validRecipients,
            body,
            maxSerializedInputBytes,
            options?.locale
        )

        const request = {
            input: buildEmailWorkflowTriggerInput(validRecipients, subject, fittedBody),
        }

        const requestParameters = {
            id: workflow.id,
            testWorkflowRequestV2025: request,
        }

        try {
            const response = await this.executeWorkflowTest(requestParameters)
            assert(response, 'Email workflow response is required')
            const responseDetail = this.describeWorkflowResponse(response)
            softAssert(
                response.status === 200,
                `Failed to send email workflow - received status ${response.status}${responseDetail}`,
                'error'
            )
            this.log.detail({
                action: 'email sent',
                subject,
                recipients: validRecipients.length,
                ...(options?.formId ? { formId: options.formId } : {}),
            })
            this.log.recordEvent('emailSent')
        } catch (e) {
            const errStr = e instanceof Error ? e.toString() : String(e)
            this.log.error(`Failed to execute email workflow ${workflow.id}: ${errStr}`)
        }
    }

    private describeWorkflowResponse(response: { data?: unknown; body?: unknown; error?: unknown } | null | undefined): string {
        const data = response?.data ?? response?.body ?? response?.error
        if (data === undefined || data === null) return ''
        if (typeof data === 'string') return `: ${data}`
        try {
            return `: ${JSON.stringify(data)}`
        } catch {
            return ''
        }
    }

    public workflowInputByteLength(subject: string, body: string, recipients: string[]): number {
        return Buffer.byteLength(
            JSON.stringify({
                input: buildEmailWorkflowTriggerInput(recipients, subject, body),
            }),
            'utf8'
        )
    }

    public getMaxTestWorkflowInputBytes(): number {
        if (typeof this.emailSenderWorkflowDefinitionBytes === 'number') {
            const allowed =
                EmailService.WORKFLOW_COMBINED_LIMIT_BYTES -
                this.emailSenderWorkflowDefinitionBytes -
                EmailService.WORKFLOW_COMBINED_SAFETY_MARGIN_BYTES
            return Math.max(1024, allowed)
        }
        return (
            (this.config as FusionConfig & { maxTestWorkflowInputBytes?: number }).maxTestWorkflowInputBytes ??
            EmailService.FALLBACK_MAX_TEST_INPUT_BYTES
        )
    }

    public fitEmailBodyToWorkflowLimit(
        subject: string,
        recipients: string[],
        body: string,
        maxSerializedInputBytes: number,
        locale?: string
    ): string {
        const currentBytes = this.workflowInputByteLength(subject, body, recipients)
        if (currentBytes <= maxSerializedInputBytes) return body

        const envelopeBytes = Buffer.byteLength(
            JSON.stringify({ input: buildEmailWorkflowTriggerInput(recipients, subject, '') }),
            'utf8'
        )
        const allowedBodyBytes = Math.max(256, maxSerializedInputBytes - envelopeBytes - 128)
        const bodyBuf = Buffer.from(body, 'utf8')
        if (bodyBuf.length <= allowedBodyBytes) return body

        const truncatedBuf = bodyBuf.subarray(0, allowedBodyBytes)
        const text = truncatedBuf.toString('utf8')
        const notice = buildTruncationNoticeHtml(locale ?? resolveEffectiveLocale(this.config))
        return text + notice
    }

    /**
     * Resolves reviewer locale for an identity recipient (review emails and Fusion review forms).
     * Always returns a supported locale code via `resolveEffectiveLocale`.
     */
    public async getRecipientLocale(recipientId: string | undefined): Promise<string> {
        if (!recipientId || !this.identities) {
            return resolveEffectiveLocale(this.config)
        }

        try {
            if (
                !this.identities.getIdentityById(recipientId) &&
                typeof this.identities.hydrateMissingIdentitiesById === 'function'
            ) {
                await this.identities.hydrateMissingIdentitiesById([recipientId])
            }

            const identity = this.identities.getIdentityById(recipientId)
            const attributes = (identity?.attributes || {}) as Record<string, unknown>
            return resolveEffectiveLocale(this.config, attributes)
        } catch (e) {
            this.log.debug(`Unable to resolve locale for identity ${recipientId}: ${e}`)
            return resolveEffectiveLocale(this.config)
        }
    }

    /** Resolves effective locale from config only (no identity lookup). */
    public getDefaultEffectiveLocale(): string {
        return resolveEffectiveLocale(this.config)
    }

    public async getRecipientEmails(identityIds: (string | undefined)[]): Promise<string[]> {
        const validIds = identityIds.filter(Boolean) as string[]
        if (validIds.length === 0 || !this.identities) return []

        const missingInCache = validIds.filter((id) => !this.identities?.getIdentityById(id))
        if (missingInCache.length > 0 && typeof this.identities.hydrateMissingIdentitiesById === 'function') {
            await this.identities.hydrateMissingIdentitiesById(missingInCache)
        }

        const emails = new Set<string>()

        for (const id of validIds) {
            try {
                let identity = this.identities.getIdentityById(id)
                let normalized = this.extractIdentityEmail(identity)
                if (!normalized && typeof this.identities.fetchIdentityById === 'function') {
                    try {
                        identity = await this.identities.fetchIdentityById(id)
                        normalized = this.extractIdentityEmail(identity)
                    } catch (e) {
                        this.log.debug(`Unable to fetch identity ${id} for recipient email: ${e}`)
                    }
                }
                const profileFetcher = this.identities as IdentityService & {
                    fetchIdentityProfileById?: (id: string) => Promise<unknown>
                }
                if (!normalized && typeof profileFetcher.fetchIdentityProfileById === 'function') {
                    try {
                        const profileIdentity = await profileFetcher.fetchIdentityProfileById(id)
                        normalized = this.extractIdentityEmail(profileIdentity)
                    } catch (e) {
                        this.log.debug(`Unable to fetch identity profile ${id} for recipient email: ${e}`)
                    }
                }
                if (normalized) {
                    emails.add(normalized)
                }
            } catch (e) {
                this.log.debug(`Unable to resolve email for recipient ${id}: ${e}`)
            }
        }

        return Array.from(emails)
    }

    private extractIdentityEmail(identity: unknown): string | undefined {
        if (!identity || typeof identity !== 'object') return undefined
        const doc = identity as { email?: unknown; emailAddress?: unknown; attributes?: Record<string, unknown> }
        const attributes = doc.attributes || {}
        const email =
            doc.email ||
            doc.emailAddress ||
            attributes.email ||
            attributes.emailAddress ||
            attributes.workEmail ||
            attributes.primaryEmail ||
            attributes.mail
        return normalizeEmailValue(email)[0]
    }

    private async getWorkflow(): Promise<WorkflowV2025> {
        if (this.workflows) {
            return this.workflows.getWorkflow()
        }
        throw new Error('Workflow service is required for email execution')
    }

    private async resolveAccessToken(): Promise<string> {
        if (this.workflows) {
            return this.workflows.resolveAccessToken()
        }
        const accessToken = this.client.accessToken
        assert(accessToken, 'Client access token provider is required')
        return typeof accessToken === 'string'
            ? accessToken
            : typeof accessToken === 'function'
              ? await accessToken(undefined, [])
              : await accessToken
    }

    private async executeWorkflowTest(
        params: WorkflowsV2025ApiTestWorkflowRequest
    ): Promise<{ status?: number; data?: unknown; body?: unknown; error?: unknown } | undefined> {
        if (this.workflows) {
            return this.workflows.testWorkflow(params)
        }
        return this.client.call((api) => api.workflows.testWorkflow(params), {
            context: `EmailService>testWorkflow id=${params.id}`,
        })
    }
}
