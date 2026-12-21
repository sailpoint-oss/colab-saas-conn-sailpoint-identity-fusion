import { logger } from '@sailpoint/connector-sdk'
import { formatDetailSuffix } from './helpers'

const PREFIX = '[config] '

function formatMessage(message: string): string {
    return `${PREFIX}${message}`
}

export const bootstrapLog = {
    debug(message: string): void {
        logger.debug(formatMessage(message))
    },
    info(message: string): void {
        logger.info(formatMessage(message))
    },
    warn(message: string): void {
        logger.warn(formatMessage(message))
    },
    error(message: string): void {
        logger.error(formatMessage(message))
    },
    detail(data: Record<string, unknown>): void {
        logger.info(formatMessage(`DETAIL${formatDetailSuffix(data, { quoteSpaces: true })}`))
    },
}
