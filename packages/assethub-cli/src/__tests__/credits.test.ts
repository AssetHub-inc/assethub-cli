import {createAssetHubClient, AssetHubApiError} from '@assethub/api-client'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it, vi} from 'vitest'

import {guardTrialSpend, trialFile} from '../agentBench/spend.js'
import {compareEstimate, creditFailure, creditSnapshot, modelEstimate} from '../cli/credits.js'

const refusal = (details: unknown, code = 'INSUFFICIENT_CREDITS') =>
  new AssetHubApiError({code, status: 402, message: 'Blocked.', payload: {error: {details}}})

describe('credit refusal guidance', () => {
  it('separates an exact shortfall from an estimate and exposes only credit fields', () => {
    const error = creditFailure(refusal({requiredCredits: 120, availableCredits: 85, privateData: 'hidden'}))
    expect(error?.details).toEqual({requiredCredits: 120, availableCredits: 85, shortfallCredits: 35})
    expect(error?.message).toContain('35 more needed')
    expect(error?.message).not.toContain('estimate')
  })

  it.each([
    undefined,
    {requiredCredits: 120, availableCredits: null},
    {requiredCredits: 120, availableCredits: -1},
    {requiredCredits: 120, availableCredits: '85'},
    {requiredCredits: 120, availableCredits: 85, shortfallCredits: 13},
    {requiredCredits: 120, availableCredits: 85, estimatedCostCredits: 220},
    {requiredCredits: 12, availableCredits: 85},
  ])('keeps incomplete or contradictory prices unknown (%j)', details => {
    const error = creditFailure(refusal(details))
    expect(error?.details).toBeUndefined()
    expect(error?.message).toContain('pending holds')
  })

  it('distinguishes a plan, a budget, and an unrelated refusal from depleted credits', () => {
    expect(creditFailure(refusal({errorClass: 'assethub_paid_plan_required'}, 'FORBIDDEN'))?.message).toContain('plan')
    expect(creditFailure(refusal({}, 'MAX_COST_EXCEEDED'))?.message).toContain('spending limit')
    expect(creditFailure(refusal({}, 'FORBIDDEN'))).toBeUndefined()
  })
})

describe('read-only credit comparison', () => {
  it.each([
    {balanceReliable: false, availableBalance: 200},
    {balanceReliable: true, availableBalance: null},
    {balanceReliable: true, availableBalance: 200, staff3dBudget: {}},
  ])('does not use gross balance or a different funding source (%j)', async data => {
    const client = createAssetHubClient({apiKey: 'test-key-not-secret'})
    vi.spyOn(client.v2, 'getAccount').mockResolvedValue({
      balance: 500, ...data,
    } as Awaited<ReturnType<typeof client.v2.getAccount>>)
    expect((await creditSnapshot(client)).availableCredits).toBeNull()
  })

  it('distinguishes zero cost from missing prices or inaccessible models', () => {
    expect(compareEstimate(0, 0)).toMatchObject({coversEstimate: true, estimatedShortfallCredits: 0})
    expect(compareEstimate(10, 0)).toMatchObject({coversEstimate: false, estimatedShortfallCredits: 10})
    expect(modelEstimate({id: 'm', apiAvailable: true, creditCost: 10}, 20).affordability.coversEstimate).toBeNull()
    expect(modelEstimate({id: 'm', apiAvailable: false, defaultCreditCost: 10}, 20).affordability.coversEstimate).toBeNull()
  })

  it('preserves the trial workspace without spending or granting a paid run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'credit-preview-'))
    try {
      await mkdir(join(root, '.assethub'))
      const data = JSON.stringify({workspaceId: 'studio', maxCredits: 0, spent: [], prices: {}})
      await writeFile(trialFile(root), data)
      const check = (flags: Record<string, string | boolean>) => guardTrialSpend(['production', 'run'], flags, root)
      expect(await check({image: 'asset', estimate: true})).toBe('studio')
      await expect(check({image: 'asset', estimate: true, workspace: 'other'})).rejects.toThrow(/workspace studio only/)
      await expect(check({image: 'asset'})).rejects.toThrow(/no approved price/)
      await expect(check({estimate: true})).rejects.toThrow(/no approved price/)
      expect(await readFile(trialFile(root), 'utf8')).toBe(data)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })
})
