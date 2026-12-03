# Kenomic Testnet Auto (EVM Wallet Only)

Automated Kenomic testnet & points farming system using **EVM wallet only** (no X or Google binding required).

## Automated Tasks
- **SIWE Wallet Login** (`wallet_connected` — 50 pts, once)
- **Referral Activation** (`referee_bonus` — 50 pts, once; Wallet #2+ automatically use Wallet #1's referral code)
- **Quick-Launch Token Design** (`activation` — 100 pts, once)
- **Generic Share Link** (`generic_share` — 25 pts × 3/day)
- **Keni Chat** (`keni_session` — 10 pts per 5 messages, 3×/day = 15 messages)
- **Redesign & Re-run Simulation** (`simulation_rerun` — 50 pts × 5/day)
- **Mint KUSD & Launch Token On-Chain** (`launch_testnet` — 500 pts × 3/day, requires testnet ETH for gas)
- **Trade ≥ 1 KUSD on Bonding Curve** (`first_trade` — 50 pts/token, requires testnet ETH for gas)

## Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
3. Copy `pkey.txt.example` to `pkey.txt` and add your EVM private keys or mnemonic (one per line; Wallet #1 is used as the referrer for Wallet #2+):
   ```bash
   cp pkey.txt.example pkey.txt
   ```
   *(Or set a single `PRIVATE_KEY` in `.env`.)*
4. Run:
   ```bash
   npm start
   ```

## Disclaimer
This project is provided strictly for **educational and research purposes** on public testnets. You are solely responsible for how you use it and for securing your own private keys and environment files. Never commit `.env` or `pkey.txt`.
