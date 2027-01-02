import {AssetHubApiError, type ModelDetail} from '@assethub/api-client'
import type {CommandContext} from './types.js'

const credits = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/** Only for explicit estimates. Never use a gross balance when reservations are unknown. */
export const creditSnapshot = async (client: CommandContext['client']) => {
  const account = await client.v2.getAccount().catch(() => undefined)
  // Staff 3D work may use a separate budget. The ordinary ledger cannot price it.
  if (!account || account.balanceReliable !== true || 'staff3dBudget' in account)
    return {availableCredits: null, reservedCredits: null}
  return {
    availableCredits: credits(account.availableBalance),
    reservedCredits: credits(account.reservedCredits),
  }
}

export const compareEstimate = (cost: unknown, availableCredits: number | null) => {
  const estimatedCostCredits = credits(cost)
  const estimatedShortfallCredits =
    estimatedCostCredits === null || availableCredits === null
      ? null
      : Math.max(0, estimatedCostCredits - availableCredits)
  return {
    estimatedCostCredits,
    estimatedShortfallCredits,
    coversEstimate: estimatedShortfallCredits === null ? null : estimatedShortfallCredits === 0,
  }
}

export const modelEstimate = (model: ModelDetail, availableCredits: number | null) => ({
  ...model,
  affordability: compareEstimate(
    model.apiAvailable === true ? model.defaultCreditCost : null,
    availableCredits,
  ),
})

/** Only trust structured values supplied by the server. Never echo arbitrary error details. */
export const creditFailure = (error: unknown) => {
  const api = error instanceof AssetHubApiError ? error : error instanceof Error ? error.cause : undefined
  if (!(api instanceof AssetHubApiError)) return
  const {code, details} = api
  if (code === 'MAX_COST_EXCEEDED' || code === 'CREDIT_LIMIT_EXCEEDED')
    return {code, message: `${api.message} Review the approved spending limit before continuing.`}
  if (code === 'PAID_PLAN_REQUIRED' || details?.errorClass === 'assethub_paid_plan_required' || details?.reason === 'V5_MAX_PLAN_REQUIRED')
    return {code, message: `${api.message} Check this workspace’s plan. Adding credits alone cannot unlock this feature.`}
  if (code !== 'INSUFFICIENT_CREDITS') return

  const available = credits(details?.availableCredits)
  const estimated = details?.estimatedCostCredits !== undefined
  const cost = credits(estimated ? details?.estimatedCostCredits : details?.requiredCredits)
  const advice = 'Check pending holds and the workspace balance before adding credits. Check any existing run before retrying.'
  if (
    cost === null || available === null || cost <= available ||
    (estimated && details?.requiredCredits !== undefined) ||
    (details?.shortfallCredits !== undefined && details.shortfallCredits !== cost - available)
  )
    return {code, message: `${api.message} ${advice}`}

  const shortfall = cost - available
  return {
    code,
    message: `${estimated ? 'Estimated batch cost' : 'Required'}: ${cost} credits. ${available} available. ${shortfall} more needed${estimated ? ' for this estimate' : ''}. ${advice}`,
    details: {
      ...(estimated ? {estimatedCostCredits: cost} : {requiredCredits: cost}),
      availableCredits: available,
      shortfallCredits: shortfall,
    },
  }
}
