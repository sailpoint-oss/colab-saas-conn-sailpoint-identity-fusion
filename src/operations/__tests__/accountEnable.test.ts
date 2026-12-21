import { ConnectorError, ConnectorErrorType } from '@sailpoint/connector-sdk'
import { accountEnable } from '../accountEnable'
import { rebuildFusionAccount } from '../helpers/rebuildFusionAccount'
import type { Mock } from 'vitest'

vi.mock('../helpers/rebuildFusionAccount', () => ({
    rebuildFusionAccount: vi.fn(),
}))

import { createTestRegistry } from './harness/testRegistry'

function createRegistry() {
    const registry = createTestRegistry({
        sourceConfigs: [{ name: 'fusion', correlationMode: 'none' }],
    })

    const sources = registry.sources as any
    sources.fetchAllSources = vi.fn().mockResolvedValue(undefined)
    sources.fetchFusionAccounts = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(sources, 'fusionAccounts', { value: [], writable: true, configurable: true })

    const schemas = registry.schemas as any
    schemas.setFusionAccountSchema = vi.fn().mockResolvedValue(undefined)

    const definition = registry.definition as any
    definition.initializeCounters = vi.fn().mockResolvedValue(undefined)
    definition.hasMissingUniqueAttribute = vi.fn().mockReturnValue(true)
    definition.registerUniqueValuesFromManagedSourceAccounts = vi.fn()
    definition.refreshUniqueAttributes = vi.fn().mockResolvedValue(undefined)

    const fusion = registry.fusion as any
    fusion.preProcessFusionAccounts = vi.fn().mockResolvedValue([])
    fusion.getISCAccount = vi.fn().mockResolvedValue({ id: 'isc-enabled' })
    fusion.normalizePendingFormStateForOutput = vi.fn().mockResolvedValue(undefined)

    const log = registry.log as any
    log.crash = vi.fn()

    return registry
}

function mockCrashThrows(registry: ReturnType<typeof createRegistry>) {
    const log = registry.log as any
    log.crash = vi.fn((message: string) => {
        throw new ConnectorError(message, ConnectorErrorType.Generic)
    })
}

describe('accountEnable', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.clearAllMocks()
    })

    it('enables a fusion account with REFRESH and without global pre-process', async () => {
        const registry = createRegistry()
        ;(registry.fusion.getISCAccount as Mock).mockResolvedValue({ id: 'isc-enabled' })
        const fusionAccount = { managedKey: 'fusion-1', enable: vi.fn() }
        ;(rebuildFusionAccount as Mock).mockResolvedValue(fusionAccount)

        await accountEnable(registry, { identity: 'fusion-1', schema: { attributes: [] } } as any)

        expect(registry.sources.fetchAllSources).toHaveBeenCalledTimes(1)
        expect(registry.sources.fetchFusionAccounts).not.toHaveBeenCalled()
        expect(registry.fusion.preProcessFusionAccounts).not.toHaveBeenCalled()
        expect(registry.definition.registerUniqueValuesFromManagedSourceAccounts).not.toHaveBeenCalled()
        expect(rebuildFusionAccount).toHaveBeenCalledWith(
            'fusion-1',
            expect.objectContaining({ refreshMapping: true, refreshDefinition: true, resetDefinition: false }),
            expect.objectContaining({
                fusion: expect.any(Object),
                identities: expect.any(Object),
                sources: expect.any(Object),
                log: expect.any(Object),
            })
        )
        expect(registry.definition.refreshUniqueAttributes).toHaveBeenCalledWith(fusionAccount)
        expect(fusionAccount.enable).toHaveBeenCalledTimes(1)
        expect(registry.fusion.normalizePendingFormStateForOutput).toHaveBeenCalledTimes(1)
        expect(registry.res.send).toHaveBeenCalledWith({ id: 'isc-enabled' })
    })

    it('fails with observable message when fusion account is not found', async () => {
        const registry = createRegistry()
        mockCrashThrows(registry)
        ;(rebuildFusionAccount as Mock).mockResolvedValue(undefined)

        await expect(
            accountEnable(registry, { identity: 'missing-fusion', schema: { attributes: [] } } as any)
        ).rejects.toMatchObject({ message: 'Fusion account not found for identity: missing-fusion' })

        expect(registry.res.send).not.toHaveBeenCalled()
    })

    it('throws ConnectorError when caught', async () => {
        const registry = createRegistry()
        const error = new ConnectorError('Connector error')
        ;(rebuildFusionAccount as Mock).mockRejectedValue(error)

        await expect(
            accountEnable(registry, { identity: 'fusion-1', schema: { attributes: [] } } as any)
        ).rejects.toThrow(ConnectorError)
    })

    it('logs crash when non-ConnectorError is caught', async () => {
        const registry = createRegistry()
        const error = new Error('Generic error')
        ;(rebuildFusionAccount as Mock).mockRejectedValue(error)

        await accountEnable(registry, { identity: 'fusion-1', schema: { attributes: [] } } as any)

        expect(registry.log.crash).toHaveBeenCalledWith('Failed to enable account fusion-1', error)
    })
})

