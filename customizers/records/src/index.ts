import * as path from 'path'
import * as fs from 'fs'
import { createConnectorCustomizer } from '@sailpoint/connector-sdk'

/**
 * Resolves the customizer data directory.
 *
 * @param baseDir - Directory relative to which data/ is located (defaults to __dirname)
 * @returns Absolute path to data/ directory
 */
export function resolveDataDir(baseDir: string = __dirname): string {
    const directCandidate = path.resolve(baseDir, 'data')
    if (fs.existsSync(directCandidate)) return directCandidate

    const parentCandidate = path.resolve(baseDir, '../data')
    if (fs.existsSync(parentCandidate)) return parentCandidate

    return directCandidate
}

/**
 * Resolves the packaged internal-record directory when a manifest is present.
 *
 * @param baseDir - Directory relative to which data/ is located
 * @returns Absolute internal-record directory, or undefined when the package has no dumps
 */
export function resolveInternalRecordsDir(baseDir: string = __dirname): string | undefined {
    const dataDir = resolveDataDir(baseDir)
    const candidate = path.resolve(dataDir, 'internal-records')
    return fs.existsSync(path.join(candidate, 'manifest.json')) ? candidate : undefined
}

/**
 * Adds the packaged Internal Record directory to a `beforeStd*` customizer input.
 * Omits the directory when the package has no manifest, and never adds a unique-value index directory.
 *
 * @param input - Input object Identity Security Cloud passed to the hook
 * @param baseDir - Directory relative to which data/ is located
 * @returns Input plus the Internal Record package location when a manifest is present
 */
export function withInternalRecordsLocation<T extends Record<string, unknown>>(
    input: T,
    baseDir: string = __dirname
): T & { customizerInternalRecordsDir?: string } {
    const customizerInternalRecordsDir = resolveInternalRecordsDir(baseDir)
    return {
        ...(input ?? ({} as T)),
        ...(customizerInternalRecordsDir ? { customizerInternalRecordsDir } : {}),
    }
}

/**
 * SaaS Connectivity customizer entry point for Records Customizer.
 * Attaches the packaged Internal Record directory (configuration, manifest, and shards)
 * to every supported `beforeStd*` connector operation and never adds a unique-value index directory.
 */
export const connectorCustomizer = async (baseDir: string = __dirname) => {
    const attach = async <T extends Record<string, unknown>>(_context: unknown, input: T) =>
        withInternalRecordsLocation(input, baseDir)

    return createConnectorCustomizer()
        .beforeStdTestConnection(attach)
        .beforeStdAccountList(attach)
        .beforeStdAccountRead(attach)
        .beforeStdAccountCreate(attach)
        .beforeStdAccountUpdate(attach)
        .beforeStdAccountEnable(attach)
        .beforeStdAccountDisable(attach)
        .beforeStdEntitlementList(attach)
}
