import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseSepolia, arbitrumSepolia, sepolia } from "viem/chains";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ABIS = JSON.parse(
  fs.readFileSync(path.join(__dirname, "abis.json"), "utf8")
);

export const API_BASE_URL = "https://api.kenomic.ai";
export const APP_BASE_URL = "https://app.kenomic.ai";

export const CHAINS = {
  84532: {
    id: 84532,
    name: "Base Sepolia",
    viemChain: baseSepolia,
    defaultRpcUrl: "https://sepolia.base.org",
    baseDecimals: 6,
    launchOrchestrator: "0x6F9CA5693ca4caBa580b8039d5F65569Fc35d450",
    bondingCurve: "0x11935f80d8986cC9DEeEb97fa0D4C398A2504c81",
    tokenFactory: "0x1DD62E9988E4f69C8295622EA5d976177Bf996E4",
    baseAsset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    mockBaseAsset: "0xb03d2C243c315FC38CD865262618B596f9D5858A",
    deployBlock: 62982238n,
  },
  421614: {
    id: 421614,
    name: "Arbitrum Sepolia",
    viemChain: arbitrumSepolia,
    defaultRpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
    baseDecimals: 6,
    launchOrchestrator: "0x6F9CA5693ca4caBa580b8039d5F65569Fc35d450",
    bondingCurve: "0x11935f80d8986cC9DEeEb97fa0D4C398A2504c81",
    tokenFactory: "0x1DD62E9988E4f69C8295622EA5d976177Bf996E4",
    baseAsset: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    mockBaseAsset: "0xF096F2EA9D0B7C88Ab655c74315119B48fDf7164",
    deployBlock: 332264091n,
  },
  11155111: {
    id: 11155111,
    name: "Sepolia",
    viemChain: sepolia,
    defaultRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    baseDecimals: 6,
    launchOrchestrator: "0x6F9CA5693ca4caBa580b8039d5F65569Fc35d450",
    bondingCurve: "0x11935f80d8986cC9DEeEb97fa0D4C398A2504c81",
    tokenFactory: "0x1DD62E9988E4f69C8295622EA5d976177Bf996E4",
    baseAsset: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    mockBaseAsset: "0x2d2bF368a991ad05eA7c440D3Ed37999F1C0A001",
    deployBlock: 12202326n,
  },
};

export function getChainConfig(chainId) {
  const cfg = CHAINS[Number(chainId)];
  if (!cfg) {
    throw new Error(
      `Unsupported chainId ${chainId}. Supported: ${Object.keys(CHAINS).join(", ")}`
    );
  }
  return cfg;
}
