import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { formatEther } from "viem";
import { KenomicApi } from "./api.js";
import { getChainConfig } from "./config.js";
import {
  createClients,
  ensureKusdBalance,
  launchTokenOnChain,
  tradeOnBondingCurve,
} from "./onchain.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function askConfirm(question) {
  if (process.env.AUTO_CONFIRM_ONCHAIN === "true") return true;
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input, output });
  try {
    const ans = await rl.question(`${question} (y/N): `);
    return ans.trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

function randName() {
  const adj = ["Nova", "Pulse", "Aether", "Velo", "Kinetix", "Flux", "Zenith", "Orbit", "Nexus", "Prism"];
  const noun = ["Coin", "Protocol", "Labs", "Swap", "Net", "Fi", "Dao", "Core", "AI", "Verse"];
  const a = adj[Math.floor(Math.random() * adj.length)];
  const n = noun[Math.floor(Math.random() * noun.length)];
  const num = Math.floor(100 + Math.random() * 900);
  const name = `${a} ${n} ${num}`;
  const symbol = `${a.slice(0, 2)}${n.slice(0, 1)}${num}`.toUpperCase().slice(0, 5);
  return { name, symbol };
}

function buildSimPayload(tokenData) {
  const d = tokenData?.data ?? tokenData;
  const tok = d?.token ?? {};
  const name = tok.name || d?.name || "Kenomic Token";
  const maxSupply = Number(tok.max_supply ?? tok.maxSupply ?? 1000000000);
  const openingPrice = Number(d?.launch?.opening_price ?? 0.0001);
  return {
    token_id: tokenData.id,
    project_name: name,
    mode: "keni",
    system_params: {
      maxSupply,
      timeHorizonYears: 3,
      vestingFrequency: 2,
      creatorFeeBps: 0,
      initialBondingPrice: openingPrice,
      bondingCurveTradingAmount: Math.floor(maxSupply * 0.25),
      bondingVirtualReserveUsd: 100000,
      presaleEnabled: false,
      incentivesEnabled: false,
      stakingEnabled: false,
      buybackEnabled: false,
      burnEnabled: false,
      allocations: [
        {
          name: "Liquidity",
          category: "Liquidity",
          percentage: 2500,
          tgeBps: 10000,
          lockMonths: 0,
          vestingMonths: 0,
        },
        {
          name: "Treasury",
          category: "Treasury",
          percentage: 7480,
          tgeBps: 10000,
          lockMonths: 0,
          vestingMonths: 0,
        },
      ],
    },
    sweep_params: [],
    allocation_display_names: {},
  };
}

function loadAccounts() {
  const entries = [];
  for (const fname of ["pkey.txt", "wallets.txt"]) {
    const fpath = path.resolve(fname);
    if (fs.existsSync(fpath)) {
      const lines = fs
        .readFileSync(fpath, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !l.includes("YOUR_WALLET"));
      for (const l of lines) {
        if (!entries.includes(l)) entries.push(l);
      }
    }
  }
  if (process.env.PRIVATE_KEY && process.env.PRIVATE_KEY !== "0xYOUR_PRIVATE_KEY_HERE") {
    const pk = process.env.PRIVATE_KEY.trim();
    if (!entries.includes(pk)) entries.push(pk);
  }
  return entries.map((entry) => {
    if (entry.includes(" ")) {
      return mnemonicToAccount(entry);
    }
    const pk = entry.startsWith("0x") ? entry : `0x${entry}`;
    return privateKeyToAccount(pk);
  });
}

async function runForWallet(account, opts) {
  const chainConfig = getChainConfig(opts.chainId);
  const api = new KenomicApi();

  console.log(`\n==================================================`);
  console.log(`Wallet: ${account.address}`);
  console.log(`Chain : ${chainConfig.name} (${chainConfig.id})`);
  console.log(`==================================================`);

  // 1. SIWE Wallet Login
  console.log("[1/7] Signing in with EVM wallet...");
  await api.loginWithWallet(account, chainConfig.id);
  const me = await api.getMe();
  console.log(`  Logged in as user #${me?.pk ?? me?.id ?? "?"}`);

  // 2. Apply Referral
  if (opts.referralCode) {
    try {
      await api.applyReferral(opts.referralCode);
      console.log(`[2/7] Applied referral code: ${opts.referralCode}`);
    } catch (e) {
      console.log(`[2/7] Referral note: ${e.data?.detail || e.message}`);
    }
  }

  // Check current campaign status
  let campaign = await api.getCampaignMe().catch(() => null);
  if (campaign) {
    console.log(
      `  Current points: ${campaign.total_points ?? 0} | Rank: #${campaign.rank ?? "?"} | Multiplier: ${
        campaign.multiplier?.identity ?? 1
      }x | Ref: ${campaign.referral?.code ?? "?"}`
    );
  }

  const capMap = new Map(
    (campaign?.daily_caps ?? []).map((c) => [c.rule, c])
  );
  const isCapped = (rule) => {
    const c = capMap.get(rule);
    return c ? c.used >= c.cap : false;
  };

  // 3. Ensure at least one token design exists (creates quick_meme -> activation + referee_bonus)
  console.log("[3/7] Checking / creating quick-launch token design...");
  let tokensRes = await api.listTokens();
  let tokens = Array.isArray(tokensRes) ? tokensRes : tokensRes?.results ?? [];
  let activeToken = tokens.find((t) => t.mode === "keni" && t.data?.launch_ops?.status !== "launched");

  if (!activeToken) {
    const { name, symbol } = randName();
    activeToken = await api.createQuickLaunchToken({
      name,
      symbol,
      template: "meme",
      maxSupply: "1000000000",
      price: "0.001",
    });
    console.log(`  Created token design #${activeToken.id}: ${name} ($${symbol})`);
  } else {
    console.log(`  Reusing existing token design #${activeToken.id}`);
  }

  // 4. Generic Share Link (3/day)
  if (opts.doShare && !isCapped("generic_share")) {
    console.log("[4/7] Running generic share link quest (up to 3x)...");
    for (let i = 0; i < 3; i++) {
      try {
        const res = await api.createAndOpenShareLink();
        console.log(`  Share #${i + 1} opened: ${res?.url || res?.link || "ok"}`);
        await sleep(800);
      } catch (e) {
        console.log(`  Share #${i + 1} stopped: ${e.data?.detail || e.message}`);
        break;
      }
    }
  } else if (opts.doShare) {
    console.log("[4/7] Generic share already at daily cap, skipping.");
  }

  // 5. Keni Chat (every 5 messages = 10 pts, 3/day = 15 messages)
  if (opts.doChat && !isCapped("keni_session")) {
    console.log("[5/7] Chatting with Keni (15 messages for 3x daily cap)...");
    try {
      const conv = await api.createConversation(`Design ${activeToken.id}`);
      await api.attachTokenToConversation(conv.id, activeToken.id);
      const prompts = [
        "Summarize the current tokenomics design.",
        "What is the initial market cap at launch?",
        "Is 0.001 KUSD opening price good for a meme token?",
        "How much liquidity is allocated to the bonding curve?",
        "What happens when the bonding curve graduates?",
        "Compare this supply with standard meme tokens.",
        "Should we adjust creator fees or keep them at 0%?",
        "What is the virtual reserve in this bonding curve?",
        "How does the Uniswap v4 pool migration work?",
        "Give 3 tips for growing holders after launch.",
        "What risks should we watch for in early trading?",
        "How can we improve token distribution?",
        "Is the current FDV reasonable for testnet?",
        "Check if all launch parameters are valid.",
        "Thanks Keni, ready to simulate and launch!",
      ];
      for (let i = 0; i < prompts.length; i++) {
        await api.sendChatMessage(conv.id, prompts[i]);
        process.stdout.write(`  Sent message ${i + 1}/${prompts.length}\r`);
        await sleep(800);
      }
      console.log(`\n  Completed ${prompts.length} Keni messages.`);
    } catch (e) {
      console.log(`  Chat note: ${e.data?.detail || e.message}`);
    }
  } else if (opts.doChat) {
    console.log("[5/7] Keni chat already at daily cap, skipping.");
  }

  // 6. Simulations (simulation_rerun: 50 pts per re-run, 5/day)
  if (opts.doSimulation && !isCapped("simulation_rerun")) {
    console.log("[6/7] Running token simulations (redesign & re-run, up to 5x)...");
    for (let i = 0; i < 6; i++) {
      try {
        const fresh = await api.getToken(activeToken.id);
        const { name, symbol } = randName();
        const updated = await api.updateTokenSection(
          activeToken.id,
          "token_identity",
          { name, symbol },
          fresh.updated_at
        );
        activeToken = updated;
        const sim = await api.createSimulation(buildSimPayload(updated));
        const simId = sim.id ?? sim.pk;
        console.log(`  Simulation #${i + 1} queued: id=${simId}`);
        // Wait for simulation to finish before next re-run
        for (let w = 0; w < 45; w++) {
          await sleep(2000);
          const s = await api.getSimulation(simId).catch(() => null);
          const st = String(s?.status ?? "").toLowerCase();
          if (st === "completed" || st === "failed" || st === "error") break;
        }
      } catch (e) {
        console.log(`  Simulation #${i + 1} stopped: ${e.data?.detail || e.message}`);
        break;
      }
    }
  } else if (opts.doSimulation) {
    console.log("[6/7] Simulations already at daily cap, skipping.");
  }

  // 7. On-chain Launch & Trade
  if (opts.doOnchain) {
    console.log("[7/7] Checking testnet ETH balance for on-chain launch & trade...");
    const { publicClient, walletClient } = createClients(
      chainConfig,
      account,
      opts.rpcUrl
    );
    const ethBal = await publicClient.getBalance({ address: account.address });
    console.log(`  Gas balance: ${formatEther(ethBal)} ETH`);

    if (ethBal < 50000000000000n) {
      console.log(
        `  [!] Low ETH for gas on ${chainConfig.name}. Skipping on-chain tasks.`
      );
    } else {
      const gasPrice = await publicClient.getGasPrice().catch(() => 0n);
      console.log(
        `  Current gas price: ${(Number(gasPrice) / 1e9).toFixed(4)} gwei`
      );
      const ok = await askConfirm(
        `  Proceed with on-chain KUSD mint + ${opts.launchCount}x token launch + trade on ${chainConfig.name}?`
      );
      if (!ok) {
        console.log("  [Skipped] On-chain tasks skipped (confirmation not granted).");
      } else {
        const kusd = await ensureKusdBalance(publicClient, walletClient, chainConfig);
        console.log(
          `  KUSD balance: ${Number(kusd.balance) / 10 ** chainConfig.baseDecimals} KUSD${
            kusd.minted ? " (minted)" : ""
          }`
        );

        const launchedTokens = tokens.filter(
          (t) => t.data?.launch_ops?.status === "launched"
        );
        if (launchedTokens.length >= opts.launchCount) {
          console.log(
            `  Already launched ${launchedTokens.length} token(s), skipping duplicate launch.`
          );
        } else {
          for (let i = launchedTokens.length; i < opts.launchCount; i++) {
            try {
              let design =
                i === 0 &&
                activeToken &&
                activeToken.data?.launch_ops?.status !== "launched"
                  ? activeToken
                  : null;
              if (!design) {
                const { name, symbol } = randName();
                design = await api.createQuickLaunchToken({
                  name,
                  symbol,
                  template: "meme",
                  maxSupply: "1000000000",
                  price: "0.001",
                });
              }
              const dName = design.data?.token?.name || design.name || `#${design.id}`;
              const dSym = design.data?.token?.symbol || design.symbol || "";
              console.log(`  Launching #${i + 1}: ${dName} ($${dSym}) [design #${design.id}]...`);
              const launched = await launchTokenOnChain(
                api,
                publicClient,
                walletClient,
                chainConfig,
                design.id,
                design
              );
              console.log(`  Launched token: ${launched.tokenAddress}`);
              console.log(`    deploy tx: ${launched.deployHash}`);
              console.log(`    activate tx: ${launched.actHash}`);

              console.log(`  Trading 2 KUSD on bonding curve for ${launched.tokenAddress}...`);
              const trade = await tradeOnBondingCurve(
                publicClient,
                walletClient,
                chainConfig,
                launched.tokenAddress,
                "2"
              );
              console.log(`    buy tx: ${trade.buyHash}`);
            } catch (e) {
              console.log(`  On-chain launch #${i + 1} error: ${e.shortMessage || e.message}`);
              break;
            }
          }
        }
      }
    }
  }

  // Final Campaign Summary
  const finalCampaign = await api.getCampaignMe().catch(() => null);
  if (finalCampaign) {
    console.log(`\n--- Final Points Summary (${account.address}) ---`);
    console.log(`Total Points : ${finalCampaign.total_points ?? 0}`);
    console.log(`Rank         : #${finalCampaign.rank ?? "?"}`);
    console.log(`Multiplier   : ${finalCampaign.multiplier?.identity ?? 1}x`);
    console.log(`Referral Code: ${finalCampaign.referral?.code ?? "?"}`);
    const quests = finalCampaign.quests ?? [];
    for (const q of quests) {
      if (q.earned > 0 || q.done || q.times > 0) {
        console.log(
          `  [x] ${q.code}: ${q.earned ?? 0} pts (${q.times ?? 0}x) - ${q.title || ""}`
        );
      }
    }
  }
  return finalCampaign?.referral?.code ?? campaign?.referral?.code ?? null;
}

async function main() {
  const accounts = loadAccounts();
  if (accounts.length === 0) {
    console.error(
      "No private key or mnemonic found! Put keys in pkey.txt (one per line) or set PRIVATE_KEY in .env."
    );
    process.exit(1);
  }

  const baseOpts = {
    chainId: Number(process.env.CHAIN_ID || 84532),
    rpcUrl: process.env.RPC_URL || "",
    launchCount: Number(process.env.LAUNCH_COUNT || 1),
    doChat: process.env.DO_CHAT !== "false",
    doSimulation: process.env.DO_SIMULATION !== "false",
    doShare: process.env.DO_SHARE !== "false",
    doOnchain: process.env.DO_ONCHAIN !== "false",
  };

  const offset = Number(process.env.WALLET_OFFSET || 0);
  const limit = Number(process.env.WALLET_LIMIT || accounts.length);
  const sliceEnd = Math.min(accounts.length, offset + limit);

  let wallet1RefCode = process.env.REFERRAL_CODE || "";
  console.log(`Loaded ${accounts.length} wallet(s). Running index ${offset}..${sliceEnd - 1}...`);

  for (let i = offset; i < sliceEnd; i++) {
    const account = accounts[i];
    const refToUse = i === 0 ? (process.env.REFERRAL_CODE || "") : wallet1RefCode;
    if (i > 0 && wallet1RefCode) {
      console.log(`\n[Wallet #${i + 1}] Using Wallet #1 referral code: ${wallet1RefCode}`);
    }
    try {
      const myRefCode = await runForWallet(account, { ...baseOpts, referralCode: refToUse });
      if (i === 0 && myRefCode) {
        wallet1RefCode = myRefCode;
        console.log(`\n>>> Captured Wallet #1 Referral Code for next wallets: ${wallet1RefCode}`);
      }
    } catch (e) {
      console.error(`Wallet #${i + 1} run failed:`, e.message);
    }
  }
}

main();
