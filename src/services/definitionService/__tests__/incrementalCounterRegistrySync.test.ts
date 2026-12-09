import { describe, it, expect, vi, beforeEach } from 'vitest'
import crypto from 'crypto'
import { DefinitionService } from '../definitionService'
describe('DefinitionService.syncIncrementalCountersFromRegistry', () => {
    const mockLog = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        getLogLevel: vi.fn(() => 'info'),
    } as any
    const mockLocks = { withLock: vi.fn((_key: string, fn: () => Promise<any>) => fn()) } as any
    const mockSchemas = { fusionIdentityAttribute: 'id', fusionDisplayAttribute: 'name' } as any

    const createService = (uniqueAttributeDefinitions: any[], fusionState: Record<string, unknown> = {}) => {
        const config = {
            normalAttributeDefinitions: [],
            uniqueAttributeDefinitions,
            attributeMaps: [],
            skipAccountsWithMissingId: false,
            forceAttributeRefresh: false,
            maxAttempts: 20,
        } as any
        const service = new DefinitionService(config, mockSchemas, mockLog, mockLocks)
        service.setStateWrapper(fusionState)
        return service
    }

    const registerValues = (service: DefinitionService, attribute: string, values: string[]) => {
        const set = (service as any).getUniqueValues(attribute) as Set<string>
        for (const value of values) {
            set.add(value)
        }
    }

    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('raises the floor from registry count and counter-like max suffix when fusion state is empty', async () => {
        const service = createService([
            {
                name: 'lifetimeOneId',
                expression: 'A$counter',
                useIncrementalCounter: true,
                digits: 1,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'lifetimeOneId', [
            ...Array.from({ length: 486 }, (_, i) => `A${i + 1}`),
            'A922',
        ])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ lifetimeOneId: 922 })
    })

    it('re-establishes the counter from the registry when fusionState was cleared', async () => {
        const service = createService([
            {
                name: 'lifetimeOneId',
                expression: 'A$counter',
                useIncrementalCounter: true,
                digits: 3,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'lifetimeOneId', ['A100', 'A922'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ lifetimeOneId: 922 })
    })

    it('ignores hyphenless UUID-shaped registered values when computing the floor', async () => {
        const service = createService([
            {
                name: 'lifetimeOneId',
                expression: 'A$counter',
                useIncrementalCounter: true,
                digits: 3,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'lifetimeOneId', ['A922', '7057bcf18102454193dde00746b7be7e'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ lifetimeOneId: 922 })
    })

    it('ignores prefixed values whose numeric suffix is far wider than configured digits', async () => {
        const service = createService([
            {
                name: 'lifetimeOneId',
                expression: 'A$counter',
                useIncrementalCounter: true,
                digits: 3,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'lifetimeOneId', ['A922', 'A3380536524'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ lifetimeOneId: 922 })
    })

    it('ignores RFC UUID-shaped registered values when computing the floor', async () => {
        const service = createService([
            {
                name: 'UID',
                expression: 'U$counter',
                useIncrementalCounter: true,
                digits: 3,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'UID', ['U500', '00000000-0000-4000-8000-000000675598'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ UID: 500 })
    })

    it('does not lower a persisted counter above the computed floor', async () => {
        const service = createService(
            [
                {
                    name: 'UID',
                    expression: 'U$counter',
                    useIncrementalCounter: true,
                    digits: 3,
                    counterStart: 1,
                },
            ],
            { UID: 1000 }
        )
        await service.initializeCounters()
        registerValues(service, 'UID', ['U100', 'U200'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ UID: 1000 })
    })

    it('skips per-base incremental definitions', async () => {
        const service = createService([
            {
                name: 'UID',
                expression: 'U$counter',
                useIncrementalCounter: true,
                counterPerBase: true,
                digits: 1,
                counterStart: 1,
            },
        ])
        await service.initializeCounters()
        registerValues(service, 'UID', ['U999'])

        await service.syncIncrementalCountersFromRegistry()

        expect(await service.getStateObject()).toEqual({ UID: {} })
    })
})

describe('DefinitionService global incremental generation', () => {
    const mockLog = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        getLogLevel: vi.fn(() => 'info'),
    } as any
    const mockLocks = { withLock: vi.fn((_key: string, fn: () => Promise<any>) => fn()) } as any
    const mockSchemas = { fusionIdentityAttribute: 'id', fusionDisplayAttribute: 'name' } as any

    const createFusionAccount = (attrs: Record<string, any> = {}) => {
        const attributeBag = {
            current: { ...attrs },
            previous: {},
            identity: {},
            accounts: [],
            sources: new Map<string, Record<string, any>[]>(),
        }
        const fusionAccount: any = {
            type: 'managed',
            needsRefresh: true,
            needsReset: false,
            name: 'neo-1',
            sourceName: 'HR',
            attributeBag,
        }
        Object.defineProperty(fusionAccount, 'attributes', {
            get: () => attributeBag.current,
            set: (value) => {
                attributeBag.current = value
            },
        })
        return fusionAccount
    }

    const createService = (options: { skipAccountsWithMissingId?: boolean } = {}) => {
        const config = {
            normalAttributeDefinitions: [],
            uniqueAttributeDefinitions: [
                {
                    name: 'id',
                    expression: 'NG$counter',
                    useIncrementalCounter: true,
                    digits: 3,
                    counterStart: 1,
                },
            ],
            attributeMaps: [],
            skipAccountsWithMissingId: options.skipAccountsWithMissingId ?? false,
            forceAttributeRefresh: false,
            maxAttempts: 20,
        } as any
        const service = new DefinitionService(config, mockSchemas, mockLog, mockLocks)
        service.setStateWrapper({})
        return service
    }

    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('does not retry incremental generation when the rendered value collides', async () => {
        const config = {
            normalAttributeDefinitions: [],
            uniqueAttributeDefinitions: [
                {
                    name: 'UID',
                    expression: 'NG$counter',
                    useIncrementalCounter: true,
                    digits: 3,
                    counterStart: 1,
                },
            ],
            attributeMaps: [],
            skipAccountsWithMissingId: false,
            forceAttributeRefresh: false,
            maxAttempts: 20,
        } as any
        const service = new DefinitionService(config, mockSchemas, mockLog, mockLocks)
        service.setStateWrapper({})
        await service.initializeCounters()
        const existing = createFusionAccount({ UID: 'NG001' })
        await service.registerUniqueAttributes(existing)

        const next = createFusionAccount()
        await service.refreshUniqueAttributes(next)

        expect(next.attributes.UID).toBeUndefined()
        expect(mockLog.error).toHaveBeenCalledWith(
            expect.stringContaining('Incremental counter collision')
        )
        expect(await service.getStateObject()).toEqual({ UID: 1 })
    })

    it('does not seed the counter when a kept incremental value is preserved', async () => {
        const service = createService()
        await service.initializeCounters()
        const existing = createFusionAccount({ id: 'NG015' })
        await service.refreshUniqueAttributes(existing)

        expect(existing.attributes.id).toBe('NG015')
        expect(await service.getStateObject()).toEqual({ id: 0 })

        await service.syncIncrementalCountersFromRegistry()
        expect(await service.getStateObject()).toEqual({ id: 15 })

        const next = createFusionAccount()
        await service.refreshUniqueAttributes(next)
        expect(next.attributes.id).toBe('NG016')
    })

    it('assigns a UUID safe default for fusion identity after incremental collision when skip is off', async () => {
        const service = createService({ skipAccountsWithMissingId: false })
        await service.initializeCounters()
        const existing = createFusionAccount({ id: 'NG001' })
        await service.registerUniqueAttributes(existing)

        const uuidSpy = vi.spyOn(crypto, 'randomUUID').mockReturnValue('11111111-2222-4333-8444-555555555555')
        const next = createFusionAccount()
        await service.refreshUniqueAttributes(next)

        expect(next.attributes.id).toBe('11111111-2222-4333-8444-555555555555')
        uuidSpy.mockRestore()
    })

    it('leaves fusion identity unset after incremental collision when skip is on', async () => {
        const service = createService({ skipAccountsWithMissingId: true })
        await service.initializeCounters()
        const existing = createFusionAccount({ id: 'NG001' })
        await service.registerUniqueAttributes(existing)

        const next = createFusionAccount()
        await service.refreshUniqueAttributes(next)

        expect(next.attributes.id).toBeUndefined()
    })
})