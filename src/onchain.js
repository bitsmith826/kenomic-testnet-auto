import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  parseUnits,
} from "viem";
import { ABIS } from "./config.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const VIRTUAL_RESERVE_BASE = 10n ** 11n; // 100,000 KUSD in 6 decimals (10^11)
const CATEGORY_MAP = {
  team: 0,
  investors: 1,
  advisors: 2,
  community: 3,
  ecosystem: 4,
  treasury: 5,
  liquidity: 6,
  airdrop: 7,
  presale: 8,
  other: 9,
};
const INTERNAL_CATEGORIES = new Set([6, 7, 8]); // Liquidity, Airdrop, Presale

export function createClients(chainConfig, account, customRpcUrl) {
  const transport = http(customRpcUrl || chainConfig.defaultRpcUrl);
  const publicClient = createPublicClient({
    chain: chainConfig.viemChain,
    transport,
  });
  const walletClient = createWalletClient({
    account,
    chain: chainConfig.viemChain,
    transport,
  });
  return { publicClient, walletClient };
}

export async function ensureKusdBalance(
  publicClient,
  walletClient,
  chainConfig,
  minKusd = 1000n
) {
  const minUnits = minKusd * 10n ** BigInt(chainConfig.baseDecimals);
  const balance = await publicClient.readContract({
    address: chainConfig.mockBaseAsset,
    abi: ABIS.mockUsdc,
    functionName: "balanceOf",
    args: [walletClient.account.address],
  });

  if (balance >= minUnits) {
    return { minted: false, balance };
  }

  const mintAmount = 100000n * 10n ** BigInt(chainConfig.baseDecimals);
  const hash = await walletClient.writeContract({
    address: chainConfig.mockBaseAsset,
    abi: ABIS.mockUsdc,
    functionName: "mint",
    args: [walletClient.account.address, mintAmount],
  });
  await publicClient.waitForTransactionReceipt({ hash });
  const newBalance = await publicClient.readContract({
    address: chainConfig.mockBaseAsset,
    abi: ABIS.mockUsdc,
    functionName: "balanceOf",
    args: [walletClient.account.address],
  });
  return { minted: true, hash, balance: newBalance };
}

function toBps(pctVal) {
  try {
    return parseUnits(String(pctVal ?? "0").trim(), 2);
  } catch {
    return 0n;
  }
}

function computeBondingLiquidity(maxSupplyWei, openingPrice1e30, virtualReserveBase) {
  // initialTokenReserve = (0 + virtualReserveBase) * 10^30 / openingPrice1e30
  const requiredWei = (virtualReserveBase * 10n ** 30n) / openingPrice1e30;
  let bps = requiredWei === 0n ? 0n : (requiredWei * 10000n + maxSupplyWei - 1n) / maxSupplyWei;
  if (bps < 1n) bps = 1n;
  if (bps > 9980n) {
    throw new Error(
      `Opening price too low for supply: liquidity needs ${(Number(bps) / 100).toFixed(2)}% (>99.8%)`
    );
  }
  const tokensWei = (maxSupplyWei * bps) / 10000n;
  return { bps, tokensWei };
}

function hashDesign(designStruct) {
  return keccak256(
    encodeAbiParameters(
      [
        { name: "name", type: "string" },
        { name: "symbol", type: "string" },
        { name: "maxSupply", type: "uint256" },
        { name: "governanceEnabled", type: "bool" },
        { name: "incentivesEnabled", type: "bool" },
        {
          name: "rows",
          type: "tuple[]",
          components: [
            { name: "name", type: "string" },
            { name: "category", type: "int32" },
            { name: "beneficiary", type: "address" },
            { name: "percentage", type: "uint256" },
            { name: "lockMonths", type: "uint256" },
            { name: "vestingMonths", type: "uint256" },
            { name: "tgeBps", type: "uint256" },
            { name: "disposition", type: "uint8" },
          ],
        },
      ],
      [
        designStruct.name,
        designStruct.symbol,
        designStruct.maxSupply,
        designStruct.governanceEnabled,
        designStruct.incentivesEnabled,
        designStruct.allocations,
      ]
    )
  );
}

export function buildDeployParams(tokenData, connectedAddress, chainConfig, creatorNonce) {
  const d = tokenData?.data ?? tokenData;
  const tok = d?.token ?? {};
  const name = String(tok.name || d?.name || "Kenomic Test").trim();
  const symbol = String(tok.symbol || d?.symbol || "KTEST").trim();
  const maxSupplyStr = String(tok.max_supply ?? tok.maxSupply ?? "1000000000");
  const maxSupplyWei = parseUnits(maxSupplyStr, 18);

  const launchCfg = d?.launch ?? d?.bonding ?? {};
  const openingPriceStr = String(
    launchCfg.opening_price ?? launchCfg.initial_price ?? "0.0001"
  );
  const openingPriceRaw = parseUnits(openingPriceStr, chainConfig.baseDecimals);
  const initialBondingPrice = openingPriceRaw * 10n ** 12n; // 1e18 scale from 1e6

  const { bps: liqBps, tokensWei: bondingCurveTradingAmount } =
    computeBondingLiquidity(maxSupplyWei, initialBondingPrice, VIRTUAL_RESERVE_BASE);

  const rawAllocs = d?.allocations ?? d?.design?.allocations ?? [];
  let allocations = [];
  let incentivesAlloc = null;

  if (Array.isArray(rawAllocs) && rawAllocs.length > 0) {
    allocations = rawAllocs.map((a) => {
      const catStr = String(a.category ?? "other").trim().toLowerCase();
      if (catStr === "holder rewards" || catStr === "community" || catStr === "community rewards") {
        const pct = toBps(a.percentage ?? a.percent ?? 0);
        const lockM = Number(a.lockup_months ?? a.lock_months ?? a.cliff_months ?? 0);
        const vestM = Number(a.vesting_months ?? 0);
        const tge = toBps(a.release_tge_pct ?? a.tge_pct ?? a.unlock_at_tge_pct ?? 0);
        const allocName = String(a.display_name || a.name || "Community rewards").trim();
        incentivesAlloc = { allocName, lockM, vestM, tge: Number(tge) };
        return {
          name: allocName,
          category: 3, // Community
          beneficiary: ZERO_ADDRESS,
          percentage: pct,
          lockMonths: BigInt(lockM),
          vestingMonths: BigInt(vestM),
          tgeBps: tge,
          disposition: 1, // Internal
        };
      }
      const category = CATEGORY_MAP[catStr] ?? 9;
      const isInternal = INTERNAL_CATEGORIES.has(category);
      const pct = category === 6 ? liqBps : toBps(a.percentage ?? a.percent ?? 0);
      return {
        name: String(a.display_name || a.name || a.category || "Allocation").trim(),
        category,
        beneficiary: isInternal
          ? ZERO_ADDRESS
          : (a.beneficiary || connectedAddress).toLowerCase(),
        percentage: pct,
        lockMonths: isInternal ? 0n : BigInt(a.lockup_months ?? a.lock_months ?? a.cliff_months ?? 0),
        vestingMonths: isInternal ? 0n : BigInt(a.vesting_months ?? 0),
        tgeBps: isInternal ? 0n : toBps(a.release_tge_pct ?? a.tge_pct ?? a.unlock_at_tge_pct ?? 0),
        disposition: isInternal ? 1 : 0,
      };
    });
  } else {
    const remBps = 9980n - liqBps;
    allocations = [
      {
        name: "Liquidity",
        category: 6,
        beneficiary: ZERO_ADDRESS,
        percentage: liqBps,
        lockMonths: 0n,
        vestingMonths: 0n,
        tgeBps: 0n,
        disposition: 1,
      },
      ...(remBps > 0n
        ? [
            {
              name: "Treasury",
              category: 5,
              beneficiary: connectedAddress,
              percentage: remBps,
              lockMonths: 0n,
              vestingMonths: 0n,
              tgeBps: 10000n,
              disposition: 0,
            },
          ]
        : []),
    ];
  }

  // Ensure total bps == 9980 (20 bps protocol fee)
  const sumBps = allocations.reduce((acc, r) => acc + r.percentage, 0n);
  if (sumBps !== 9980n) {
    const nonLiq = allocations.find((r) => r.category !== 6);
    if (nonLiq) {
      const diff = 9980n - sumBps;
      if (nonLiq.percentage + diff >= 0n) nonLiq.percentage += diff;
    }
  }

  const deadline = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
  const designDigest = hashDesign({
    name,
    symbol,
    maxSupply: maxSupplyWei,
    governanceEnabled: false,
    incentivesEnabled: false,
    allocations,
  });

  const acceptances = [];
  const seenBen = new Set();
  for (const row of allocations) {
    if (row.disposition !== 0) continue;
    const b = row.beneficiary.toLowerCase();
    if (seenBen.has(b)) continue;
    seenBen.add(b);
    const acceptanceNonce = BigInt(
      keccak256(
        encodeAbiParameters(
          [
            { name: "creator", type: "address" },
            { name: "creatorNonce", type: "uint256" },
            { name: "beneficiary", type: "address" },
            { name: "deadline", type: "uint256" },
            { name: "designDigest", type: "bytes32" },
          ],
          [connectedAddress, creatorNonce, row.beneficiary, deadline, designDigest]
        )
      )
    );
    acceptances.push({
      beneficiary: row.beneficiary,
      deadline,
      acceptanceNonce,
    });
  }

  return {
    name,
    symbol,
    maxSupply: maxSupplyWei,
    baseAsset: chainConfig.mockBaseAsset,
    creatorFeeRecipient: ZERO_ADDRESS,
    creatorFeeBps: 0n,
    v4CreatorFeeEnabled: false,
    allocations,
    beneficiaryAcceptances: acceptances,
    presaleEnabled: false,
    presaleDuration: 0n,
    presaleTickCount: 0,
    presalePriceMin: 0n,
    presalePriceMax: 0n,
    presaleLockupMax: 0,
    presaleVestingMax: 0,
    initialBondingPrice,
    bondingCurveTradingAmount,
    virtualReserveBase: VIRTUAL_RESERVE_BASE,
    protocolReserveEnabled: false,
    reserveLifetimeFundingCap: 0n,
    buybackReserveWeightBps: 0n,
    burnReserveWeightBps: 0n,
    buybackEnabled: false,
    buybackMechanism: 0,
    buybackTrigger: 0,
    buybackAmount: 0n,
    buybackBurnBps: 0n,
    buybackRemainderDest: 0,
    buybackAllowPartialFill: false,
    burnEnabled: false,
    burnMechanism: 0,
    burnTrigger: 0,
    burnAmount: 0n,
    burnCap: false,
    burnCapFloorBps: 0n,
    burnAllowPartialFill: false,
    chainlinkKeeperEnabled: false,
    swapMaxSlippageBps: 0n,
    firstWindowDeviationBps: 0n,
    subsequentDeviationBps: 0n,
    incentivesEnabled: Boolean(incentivesAlloc),
    incentivesMechanism: 0,
    incentivesAnnualBps: incentivesAlloc ? 1n : 0n,
    incentivesTgeBps: incentivesAlloc ? incentivesAlloc.tge : 0,
    incentivesLockMonths: incentivesAlloc ? incentivesAlloc.lockM : 0,
    incentivesVestingMonths: incentivesAlloc ? incentivesAlloc.vestM : 0,
    incentivesRewardAllocationName: incentivesAlloc ? incentivesAlloc.allocName : "",
    rewardsClaimWindowSeconds: incentivesAlloc ? 30n * 24n * 60n * 60n : 0n,
    stakingEnabled: false,
    stakingParams: {
      minStakeDuration: 0n,
      maxStakeDuration: 0n,
      unbondingPeriod: 0n,
      earlyExitPenaltyBps: 0n,
      maxStakedSupplyBps: 0n,
      maxStakePerUser: 0n,
      votingPower: false,
      votingLock: false,
      minStakeAmount: 0n,
      maxSupply: 0n,
      rewardAllocationName: "",
    },
    airdropEnabled: false,
    ownershipModel: 0, // Creator
    multisigAddress: ZERO_ADDRESS,
    multisigSigners: [],
    multisigThreshold: 0n,
    timelockParams: {
      minDelay: 0n,
      proposers: [],
      executors: [],
      admin: ZERO_ADDRESS,
    },
    governanceEnabled: false,
    governanceParams: {
      proposalMode: 0,
      proposalThreshold: 0n,
      votingEligibility: 0,
    },
  };
}

export async function launchTokenOnChain(
  api,
  publicClient,
  walletClient,
  chainConfig,
  tokenId,
  tokenData
) {
  const account = walletClient.account;
  const freshToken = tokenData?.updated_at
    ? tokenData
    : await api.getToken(tokenId);
  const d = freshToken?.data ?? freshToken;
  const rawAllocs = d?.allocations ?? d?.design?.allocations ?? [];
  const beneficiaries = {};
  for (const a of rawAllocs) {
    const cat = String(a.category ?? "other").trim().toLowerCase();
    if (!["liquidity", "presale", "airdrop"].includes(cat)) {
      const k = String(a.display_name || a.name || a.category || "Allocation").trim();
      beneficiaries[k] = account.address;
    }
  }
  const deadlineDate = new Date(Date.now() + 14 * 86400 * 1000).toISOString().slice(0, 10);

  await api.patchLaunchOps(
    tokenId,
    {
      network: chainConfig.id,
      base_asset: "mock",
      confirmed_sections: ["ownership", "governance", "wallets"],
      status: "ready",
      ownership: { model: "creator" },
      governance: { enabled: false },
      wallets: {
        beneficiaries,
        beneficiary_acceptance_deadline: deadlineDate,
      },
    },
    freshToken.updated_at
  );
  let readiness = await api.getLaunchReadiness(tokenId);
  if (!readiness.can_review) {
    const blocker = readiness.checks?.find((c) => c.blocking && c.status === "blocked");
    throw new Error(blocker?.message || "Token not ready for launch");
  }

  const creatorNonce = await publicClient.readContract({
    address: chainConfig.tokenFactory,
    abi: ABIS.tokenFactory,
    functionName: "nonceOf",
    args: [account.address],
  });

  const deployParams = buildDeployParams(
    tokenData,
    account.address,
    chainConfig,
    creatorNonce
  );

  // Accept any self-beneficiary allocations on-chain if not yet accepted
  for (const acc of deployParams.beneficiaryAcceptances) {
    if (acc.beneficiary.toLowerCase() === account.address.toLowerCase()) {
      const status = await publicClient.readContract({
        address: chainConfig.launchOrchestrator,
        abi: ABIS.orchestrator,
        functionName: "beneficiaryAcceptanceStatus",
        args: [acc.beneficiary, acc.acceptanceNonce],
      });
      if (Number(status) !== 1) {
        const fullAcceptance = await publicClient.readContract({
          address: chainConfig.launchOrchestrator,
          abi: ABIS.orchestrator,
          functionName: "buildBeneficiaryAcceptance",
          args: [deployParams, account.address, acc.beneficiary],
        });
        const accHash = await walletClient.writeContract({
          address: chainConfig.launchOrchestrator,
          abi: ABIS.orchestrator,
          functionName: "acceptBeneficiaryAllocation",
          args: [fullAcceptance],
        });
        await publicClient.waitForTransactionReceipt({ hash: accHash });
      }
    }
  }

  const sim = await publicClient.simulateContract({
    address: chainConfig.launchOrchestrator,
    abi: ABIS.orchestrator,
    functionName: "deploy",
    args: [deployParams],
    account: account.address,
  });

  const expectedToken = sim.result.token;
  const calldata = encodeFunctionData({
    abi: ABIS.orchestrator,
    functionName: "deploy",
    args: [deployParams],
  });

  const reviewPayload = {
    action: "review",
    chain_id: chainConfig.id,
    account: account.address,
    expected_token: expectedToken,
    launch_type: "bonding",
    orchestrator: chainConfig.launchOrchestrator,
    calldata,
    revision: readiness.revision,
  };
  const reviewRes = await api.postLaunchOperation(tokenId, reviewPayload);

  let proof;
  if (reviewRes.proof_required) {
    const ch = await api.postLaunchOperation(tokenId, {
      action: "prepare_challenge",
      chain_id: chainConfig.id,
      account: account.address,
      expected_token: expectedToken,
    });
    const sig = await account.signMessage({ message: ch.message });
    proof = { message: ch.message, signature: sig };
  }

  const prepRes = await api.postLaunchOperation(tokenId, {
    action: "prepare",
    review_id: reviewRes.review_id,
    chain_id: chainConfig.id,
    account: account.address,
    expected_token: expectedToken,
    launch_type: "bonding",
    orchestrator: chainConfig.launchOrchestrator,
    calldata,
    ...(proof ? { proof } : {}),
  });

  const deployHash = await walletClient.writeContract({
    address: chainConfig.launchOrchestrator,
    abi: ABIS.orchestrator,
    functionName: "deploy",
    args: [deployParams],
  });
  await api.postLaunchOperation(tokenId, {
    id: prepRes.id,
    action: "deploy_hash",
    hash: deployHash,
  });
  await publicClient.waitForTransactionReceipt({ hash: deployHash });

  // Poll until backend sees deployed state
  let op = null;
  for (let i = 0; i < 15; i++) {
    op = await api.postLaunchOperation(tokenId, {
      action: "refresh",
      id: prepRes.id,
    });
    if (op?.state === "deployed" && op?.token_address) break;
    await new Promise((r) => setTimeout(r, 2000));
  }

  const tokenAddress = op?.token_address || expectedToken;
  const actPrep = await api.postLaunchOperation(tokenId, {
    action: "activate",
    id: prepRes.id,
  });

  const actHash = await walletClient.writeContract({
    address: chainConfig.launchOrchestrator,
    abi: ABIS.orchestrator,
    functionName: "initBondingDirect",
    args: [tokenAddress],
  });
  await api.postLaunchOperation(tokenId, {
    id: actPrep.id,
    action: "activation_hash",
    hash: actHash,
  });
  await publicClient.waitForTransactionReceipt({ hash: actHash });

  await api.postLaunchOperation(tokenId, {
    action: "refresh",
    id: actPrep.id,
  });

  return { tokenAddress, deployHash, actHash };
}

export async function tradeOnBondingCurve(
  publicClient,
  walletClient,
  chainConfig,
  tokenAddress,
  kusdAmount = "2"
) {
  const account = walletClient.account;
  const amountIn = parseUnits(String(kusdAmount), chainConfig.baseDecimals);

  const allowance = await publicClient.readContract({
    address: chainConfig.mockBaseAsset,
    abi: ABIS.mockUsdc,
    functionName: "allowance",
    args: [account.address, chainConfig.bondingCurve],
  });

  if (allowance < amountIn) {
    const approveHash = await walletClient.writeContract({
      address: chainConfig.mockBaseAsset,
      abi: ABIS.mockUsdc,
      functionName: "approve",
      args: [chainConfig.bondingCurve, amountIn * 100n],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveHash });
  }

  const buyHash = await walletClient.writeContract({
    address: chainConfig.bondingCurve,
    abi: ABIS.bondingCurve,
    functionName: "buy",
    args: [tokenAddress, amountIn, 0n, account.address],
  });
  await publicClient.waitForTransactionReceipt({ hash: buyHash });
  return { buyHash, tokenAddress, amountIn };
}
