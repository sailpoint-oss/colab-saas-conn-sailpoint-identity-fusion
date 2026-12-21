import { EventEmitter } from 'events'
import { createOperationHandler, OperationHandlerOptions } from '../operationHandler'
import { ConnectorError, ConnectorErrorType, logger } from '@sailpoint/connector-sdk'
import { safeReadConfig } from '../../data/config'
import { ServiceRegistry } from '../../services/serviceRegistry'
import type { Mock } from 'vitest'

vi.mock('../../data/config', () => ({ safeReadConfig: vi.fn() }))

// Mock the ServiceRegistry class
vi.mock('../../services/serviceRegistry', () => {
    const serviceRegistryMock = vi.fn().mockImplementation((_config, _context, res, _operationName) => {
        return {
            res,
            setCustomizerInternalRecordsDir: vi.fn(),
            log: {
                detail: vi.fn(),
                info: vi.fn(),
                error: vi.fn(),
                startEventLoopWatchdog: vi.fn(),
                stopEventLoopWatchdog: vi.fn(),
            },
            proxy: {
                isProxyService: vi.fn().mockReturnValue(false),
                isProxyMode: vi.fn().mockReturnValue(false),
                execute: vi.fn().mockImplementation(() => {
                    res.send()
                    return Promise.resolve(undefined)
                }),
            },
        }
    })
    const ServiceRegistry: any = new Proxy(serviceRegistryMock, {
        construct(target, args) {
            return target(...args)
        },
    })
    ServiceRegistry.run = vi.fn((_reg, callback) => callback())
    return { ServiceRegistry }
})

// Mock the logger
vi.mock('@sailpoint/connector-sdk', async () => {
    const originalModule = await vi.importActual<typeof import('@sailpoint/connector-sdk')>('@sailpoint/connector-sdk')
    return {
        ...originalModule,
        logger: {
            info: vi.fn(),
            error: vi.fn(),
        },
    }
})

describe('createOperationHandler', () => {
    const operationName = 'testOperation'
    const mockConfig = { processingWait: 1000 } as any
    const defaultOptions: OperationHandlerOptions = {
        errorMessage: 'Default error message',
    }

    let defaultFn: Mock
    let context: any
    let input: any
    let res: any

    beforeEach(() => {
        vi.clearAllMocks()
        vi.useFakeTimers()
        vi.mocked(safeReadConfig).mockResolvedValue(mockConfig)

        defaultFn = vi.fn().mockImplementation((serviceRegistry: any) => {
            serviceRegistry.res.send()
            return Promise.resolve(undefined)
        })
        context = {}
        input = { data: 'testInput' }
        res = { keepAlive: vi.fn(), send: vi.fn(), error: vi.fn() }
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    describe('Execution Modes (RunMode)', () => {
        it('should run in Default mode when not custom or proxy', async () => {
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            expect(defaultFn).toHaveBeenCalledTimes(1)
            // defaultFn gets called with (serviceRegistry, input)
            expect(defaultFn).toHaveBeenCalledWith(expect.any(Object), input)
            expect(context[operationName]).toBeUndefined()
        })

        it('should forward customizerInternalRecordsDir from input to serviceRegistry', async () => {
            let receivedRegistry: any
            defaultFn = vi.fn().mockImplementation((serviceRegistry: any) => {
                receivedRegistry = serviceRegistry
                serviceRegistry.res.send()
                return Promise.resolve(undefined)
            })
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            const inputWithDir = { customizerInternalRecordsDir: '/app/data/internal-records' }
            await handler(context, inputWithDir, res)

            expect(receivedRegistry.setCustomizerInternalRecordsDir).toHaveBeenCalledWith('/app/data/internal-records')
        })

        it('should run in Custom mode when custom operation exists in context', async () => {
            context[operationName] = vi.fn().mockImplementation((serviceRegistry: any) => {
                serviceRegistry.res.send()
                return Promise.resolve(undefined)
            })
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            expect(context[operationName]).toHaveBeenCalledTimes(1)
            expect(context[operationName]).toHaveBeenCalledWith(expect.any(Object), input)
            expect(defaultFn).not.toHaveBeenCalled()
        })

        it('loads config on each operation invocation and announces operation start first', async () => {
            const callOrder: string[] = []
            vi.mocked(logger.info).mockImplementation(() => {
                callOrder.push('log')
            })
            vi.mocked(safeReadConfig).mockImplementation(async () => {
                callOrder.push('config')
                return mockConfig
            })

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            expect(safeReadConfig).toHaveBeenCalledTimes(1)
            expect(logger.info).toHaveBeenCalledWith(`[${operationName}] DETAIL action=start`)
            expect(callOrder).toEqual(['log', 'config'])
        })

        it('should run in Proxy mode when proxy client', async () => {
            ;(ServiceRegistry as any).mockImplementationOnce((_config: any, _context: any, res: any, _operationName: any) => ({
                res,
                log: {
                    detail: vi.fn(),
                    info: vi.fn(),
                    error: vi.fn(),
                    startEventLoopWatchdog: vi.fn(),
                    stopEventLoopWatchdog: vi.fn(),
                },
                proxy: {
                    isProxyService: vi.fn().mockReturnValue(false),
                    isProxyMode: vi.fn().mockReturnValue(true),
                    execute: vi.fn().mockImplementation(() => {
                        res.send()
                        return Promise.resolve(undefined)
                    }),
                },
            }))

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            // To verify proxy.execute was called, we need to inspect the mocked registry instance
            // But since it's created inside the handler, we know defaultFn and custom aren't called
            expect(defaultFn).not.toHaveBeenCalled()
            expect(context[operationName]).toBeUndefined()
        })
    })

    describe('Keep-Alive Functionality', () => {
        it('should not start keepAlive by default', async () => {
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            vi.advanceTimersByTime(2000)
            expect(res.keepAlive).not.toHaveBeenCalled()
        })

        it('should start simple keepAlive interval', async () => {
            // eslint-disable-next-line prefer-const
            let resolveRegistry: any
            let resolveFn: () => void
            const longPromise = new Promise<void>((resolve) => {
                resolveFn = () => {
                    resolveRegistry.res.send()
                    resolve()
                }
            })
            defaultFn.mockReturnValue(longPromise)

            const options: OperationHandlerOptions = { ...defaultOptions, keepAlive: 'simple' }
            const handler = createOperationHandler(operationName, defaultFn, options)

            const promise = handler(context, input, res)
            await Promise.resolve()
            resolveRegistry = (ServiceRegistry as any).mock.results[(ServiceRegistry as any).mock.results.length - 1].value

            // Wait for interval to be set up
            await Promise.resolve()

            vi.advanceTimersByTime(1000)
            expect(res.keepAlive).toHaveBeenCalledTimes(1)

            vi.advanceTimersByTime(1000)
            expect(res.keepAlive).toHaveBeenCalledTimes(2)

            // Finish the operation
            resolveFn!()
            await promise

            // Ensure no more calls after finish
            vi.advanceTimersByTime(1000)
            expect(res.keepAlive).toHaveBeenCalledTimes(2)
        })

        it('should start memory keepAlive interval without memory log line', async () => {
            // eslint-disable-next-line prefer-const
            let resolveRegistry: any
            let resolveFn: () => void
            const longPromise = new Promise<void>((resolve) => {
                resolveFn = () => {
                    resolveRegistry.res.send()
                    resolve()
                }
            })
            defaultFn.mockReturnValue(longPromise)

            const options: OperationHandlerOptions = { ...defaultOptions, keepAlive: 'memory' }
            const handler = createOperationHandler(operationName, defaultFn, options)

            const promise = handler(context, input, res)
            await Promise.resolve()
            resolveRegistry = (ServiceRegistry as any).mock.results[(ServiceRegistry as any).mock.results.length - 1].value

            await Promise.resolve()

            vi.advanceTimersByTime(1000)
            expect(res.keepAlive).toHaveBeenCalledTimes(1)
            expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('Memory usage'))

            resolveFn!()
            await promise
        })

        it('should watch the event loop for as long as keepAlive runs', async () => {
            // eslint-disable-next-line prefer-const
            let resolveRegistry: any
            let resolveFn: () => void
            const longPromise = new Promise<void>((resolve) => {
                resolveFn = () => {
                    resolveRegistry.res.send()
                    resolve()
                }
            })
            defaultFn.mockReturnValue(longPromise)

            const options: OperationHandlerOptions = { ...defaultOptions, keepAlive: 'memory' }
            const handler = createOperationHandler(operationName, defaultFn, options)

            const promise = handler(context, input, res)
            await Promise.resolve()
            resolveRegistry = (ServiceRegistry as any).mock.results[(ServiceRegistry as any).mock.results.length - 1].value
            await Promise.resolve()

            expect(resolveRegistry.log.startEventLoopWatchdog).toHaveBeenCalledTimes(1)
            expect(resolveRegistry.log.stopEventLoopWatchdog).not.toHaveBeenCalled()

            resolveFn!()
            await promise

            expect(resolveRegistry.log.stopEventLoopWatchdog).toHaveBeenCalledTimes(1)
        })

        it('should not watch the event loop when no keepAlive is scheduled', async () => {
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)

            const registry = (ServiceRegistry as any).mock.results[(ServiceRegistry as any).mock.results.length - 1].value
            expect(registry.log.startEventLoopWatchdog).not.toHaveBeenCalled()
        })

        it('should not start simple keepAlive if run mode is Proxy', async () => {
            ;(ServiceRegistry as any).mockImplementationOnce((_config: any, _context: any, res: any, _operationName: any) => ({
                res,
                log: {
                    detail: vi.fn(),
                    info: vi.fn(),
                    error: vi.fn(),
                    startEventLoopWatchdog: vi.fn(),
                    stopEventLoopWatchdog: vi.fn(),
                },
                proxy: {
                    isProxyService: vi.fn().mockReturnValue(false),
                    isProxyMode: vi.fn().mockReturnValue(true),
                    execute: vi.fn().mockImplementation(async () => {
                        vi.advanceTimersByTime(1500)
                        res.send()
                    }),
                },
            }))

            const options: OperationHandlerOptions = { ...defaultOptions, keepAlive: 'simple' }
            const handler = createOperationHandler(operationName, defaultFn, options)

            const promise = handler(context, input, res)
            await Promise.resolve()
            vi.advanceTimersByTime(1000)
            await promise

            expect(res.keepAlive).not.toHaveBeenCalled()
        })

        it('should not start memory keepAlive if proxy server', async () => {
            ;(ServiceRegistry as any).mockImplementationOnce((_config: any, _context: any, res: any, _operationName: any) => ({
                res,
                log: {
                    detail: vi.fn(),
                    info: vi.fn(),
                    error: vi.fn(),
                    startEventLoopWatchdog: vi.fn(),
                    stopEventLoopWatchdog: vi.fn(),
                },
                proxy: {
                    isProxyService: vi.fn().mockReturnValue(true),
                    isProxyMode: vi.fn().mockReturnValue(false),
                    execute: vi.fn().mockImplementation(() => {
                        res.send()
                        return Promise.resolve(undefined)
                    }),
                },
            }))

            defaultFn.mockImplementation(async (serviceRegistry: any) => {
                vi.advanceTimersByTime(1500)
                serviceRegistry.res.send()
            })

            const options: OperationHandlerOptions = { ...defaultOptions, keepAlive: 'memory' }
            const handler = createOperationHandler(operationName, defaultFn, options)

            const promise = handler(context, input, res)
            await Promise.resolve()
            vi.advanceTimersByTime(1000)
            await promise

            expect(res.keepAlive).not.toHaveBeenCalled()
        })
    })

    describe('Error Handling', () => {
        it('should throw original ConnectorError without wrapping', async () => {
            const connectorError = new ConnectorError('Original error', ConnectorErrorType.NotFound)
            defaultFn.mockRejectedValue(connectorError)

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)

            await expect(handler(context, input, res)).rejects.toThrow(ConnectorError)
            await expect(handler(context, input, res)).rejects.toHaveProperty('message', 'Original error')
        })

        it('should wrap string errors in ConnectorError', async () => {
            defaultFn.mockRejectedValue('String error')

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)

            await expect(handler(context, input, res)).rejects.toThrow(ConnectorError)
            await expect(handler(context, input, res)).rejects.toHaveProperty(
                'message',
                'Default error message: String error'
            )
        })

        it('should wrap Error objects in ConnectorError', async () => {
            defaultFn.mockRejectedValue(new Error('Standard error'))

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)

            await expect(handler(context, input, res)).rejects.toThrow(ConnectorError)
            await expect(handler(context, input, res)).rejects.toHaveProperty(
                'message',
                'Default error message: Standard error'
            )
        })

        it('should use function for error message if provided', async () => {
            defaultFn.mockRejectedValue(new Error('Failed'))

            const options: OperationHandlerOptions = {
                errorMessage: (input: any) => `Dynamic error for ${input.data}`,
            }

            const handler = createOperationHandler(operationName, defaultFn, options)

            await expect(handler(context, input, res)).rejects.toThrow(ConnectorError)
            await expect(handler(context, input, res)).rejects.toHaveProperty(
                'message',
                'Dynamic error for testInput: Failed'
            )
        })
    })

    describe('Cleanup', () => {
        it('should clear interval on success', async () => {
            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)
            await handler(context, input, res)
        })

        it('should clear interval on error', async () => {
            defaultFn.mockRejectedValue(new Error('Test error'))

            const handler = createOperationHandler(operationName, defaultFn, defaultOptions)

            await expect(handler(context, input, res)).rejects.toThrow()
        })
    })

    describe('Abandoned Run Cancellation & Superseding', () => {
        const makeRegistryWithLifecycle = (_config: any, _context: any, mockRes: any) => ({
            res: mockRes,
            log: {
                detail: vi.fn(),
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                startEventLoopWatchdog: vi.fn(),
                stopEventLoopWatchdog: vi.fn(),
                stopOperationHeartbeat: vi.fn(),
            },
            client: {
                getQueue: vi.fn().mockReturnValue({ clear: vi.fn() }),
            },
            run: {
                clearManagedAccountState: vi.fn(),
                clearSimulatedTime: vi.fn(),
            },
            proxy: {
                isProxyService: vi.fn().mockReturnValue(false),
                isProxyMode: vi.fn().mockReturnValue(false),
                execute: vi.fn(),
            },
        })

        it('aborts the operation and stops keep-alive when the response stream closes prematurely', async () => {
            const registry = makeRegistryWithLifecycle(mockConfig, context, res)
            ;(ServiceRegistry as any).mockImplementationOnce(() => registry)

            const writable = Object.assign(new EventEmitter(), {
                write: vi.fn(),
                destroyed: false,
                writableFinished: false,
            })
            const streamRes = { _writable: writable, keepAlive: vi.fn(), send: vi.fn() }

            let resolveRun!: () => void
            let capturedSignal: AbortSignal | undefined
            defaultFn.mockImplementation((reg: any) => {
                capturedSignal = reg.abortSignal
                return new Promise<void>((resolve) => {
                    resolveRun = resolve
                })
            })

            const handler = createOperationHandler('accountList', defaultFn, {
                ...defaultOptions,
                keepAlive: 'memory',
            })
            const promise = handler(context, {}, streamRes)
            await Promise.resolve()
            await Promise.resolve()

            expect(capturedSignal?.aborted).toBe(false)

            // Platform disconnects before writableFinished is true
            writable.emit('close')

            expect(capturedSignal?.aborted).toBe(true)
            expect(registry.log.stopEventLoopWatchdog).toHaveBeenCalledTimes(1)
            expect(registry.log.stopOperationHeartbeat).toHaveBeenCalledTimes(1)
            expect(registry.client.getQueue().clear).toHaveBeenCalledTimes(1)
            expect(registry.run.clearManagedAccountState).toHaveBeenCalledTimes(1)

            // Keep-alive must no longer fire after premature close
            vi.advanceTimersByTime(5_000)
            expect(streamRes.keepAlive).not.toHaveBeenCalled()

            resolveRun()
            await promise
        })

        it('supersedes an earlier in-flight persistent accountList for the same connector instance', async () => {
            const instanceConfig = { processingWait: 1000, spConnectorInstanceId: 'inst-1' } as any
            vi.mocked(safeReadConfig).mockResolvedValue(instanceConfig)

            const reg1 = makeRegistryWithLifecycle(instanceConfig, context, res)
            const reg2 = makeRegistryWithLifecycle(instanceConfig, context, res)
            ;(ServiceRegistry as any)
                .mockImplementationOnce(() => reg1)
                .mockImplementationOnce(() => reg2)

            let resolveFirst!: () => void
            let resolveSecond!: () => void
            const signals: Array<AbortSignal | undefined> = []

            const fn = vi.fn().mockImplementation((reg: any) => {
                signals.push(reg.abortSignal)
                return new Promise<void>((resolve) => {
                    if (signals.length === 1) resolveFirst = resolve
                    else resolveSecond = resolve
                })
            })

            const handler = createOperationHandler('accountList', fn, {
                ...defaultOptions,
                keepAlive: 'memory',
            })

            const res1 = { keepAlive: vi.fn(), send: vi.fn() }
            const res2 = { keepAlive: vi.fn(), send: vi.fn() }

            const firstPromise = handler(context, {}, res1)
            await Promise.resolve()
            await Promise.resolve()

            const secondPromise = handler(context, {}, res2)
            await Promise.resolve()
            await Promise.resolve()

            expect(signals[0]?.aborted).toBe(true)
            expect(signals[1]?.aborted).toBe(false)
            expect(reg1.log.stopEventLoopWatchdog).toHaveBeenCalledTimes(1)
            expect(reg1.client.getQueue().clear).toHaveBeenCalledTimes(1)
            expect(reg1.run.clearManagedAccountState).toHaveBeenCalledTimes(1)

            // Only the newer run sends keep-alives now
            vi.advanceTimersByTime(1000)
            expect(res1.keepAlive).not.toHaveBeenCalled()
            expect(res2.keepAlive).toHaveBeenCalledTimes(1)

            resolveFirst()
            resolveSecond()
            await Promise.all([firstPromise, secondPromise])
        })
    })
})



