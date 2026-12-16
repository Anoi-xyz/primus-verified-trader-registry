# Verified Trader Registry (Sepolia)

On-chain zkTLS trading performance registry built on **Ethereum Sepolia** using **Primus zkTLS**. Traders prove **this month's spot PnL rate, a snapshot at proof time, valid for up to 30 days**, alongside Binance account ownership/KYC without exposing CEX API keys or storing exact PnL figures on-chain.

---

## Live Sepolia Addresses

- **TraderRegistryV2 (active frontend target):** `0x013D072f198775fe7e66c7EcD08F3655A9802253` (deploy block `12338650`, [Etherscan](https://sepolia.etherscan.io/address/0x013D072f198775fe7e66c7EcD08F3655A9802253))
- **TraderRegistry (v1, untouched):** `0xD1D6166b28240472dA3daD30056408F8801afD95` (deploy block `12325153`, [Etherscan](https://sepolia.etherscan.io/address/0xD1D6166b28240472dA3daD30056408F8801afD95))
- **PrimusZKTLS Verifier (standalone Sepolia):** `0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915` ([Etherscan](https://sepolia.etherscan.io/address/0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915))

---

## Architecture (`contracts/contracts/`)

- [`TraderRegistry.sol`](contracts/contracts/TraderRegistry.sol) — V1 registry (`spotPnlRate` decimal parsing + Account Ownership proof), soulbound ERC-721 (`Verified Trader Badge`), and `ITraderGate` implementation:
  - Calls `IPrimusZKTLS.verifyAttestation` through an owner-swappable `verifier` (`setVerifier(address)`).
  - Validates `recipient == msg.sender`, `request.url`, `request.header == ""`, `request.method`, `request.body`, single `reponseResolve[0].parsePath`, and `attConditions` against owner-configurable per-exchange specs (`EXCHANGE_BINANCE = keccak256("BINANCE")`).
  - Converts Primus millisecond timestamps to seconds, enforces proof freshness (`maxProofAge`, default `15 minutes`), pair closeness (`maxPairWindow`, default `10 minutes`), and canonical `encodeAttestation` digest replay protection (`usedProofDigests`).
  - Parses signed decimal `spotPnlRate` strings on-chain at `1e8` precision without storing or emitting the exact PnL.
  - Classifies `Tier` (`None`, `Bronze` > `0%`, `Silver` >= `5%`, `Gold` >= `15%`), expires records after `recordDuration` (default `30 days`), links `SHA256($.data.userId)` 1:1 to a wallet across all tiers, and mints a non-transferable soulbound ERC-721 badge only for `Bronze` or higher.
- [`TraderRegistryV2.sol`](contracts/contracts/TraderRegistryV2.sol) & [`ITraderGateV2.sol`](contracts/contracts/ITraderGateV2.sol) — V2 registry (new deployment; keeps `ITraderGate` / `TraderGated` compatibility):
  - Replaces plain PnL values with Primus `>` threshold proofs (`data == "{}"`, `keyName == ""`, `reveal_id: null`, exact `attConditions` constructed from `getTierThresholds()`, default `"0"`, `"0.05"`, `"0.15"` — no on-chain decimal parsing).
  - Replaces the separate Ownership proof with the Binance KYC proof (`current-kyc-status`), validating `kycStatus == "1"`, `passKycLevel` (1–32 bytes, e.g. `"INTERMEDIATE"`), and `SHA256($.data.userId)`.
  - Provides `registerKycOnly(exchangeId, kycAttestation)` as the `None` path (KYC proof only, no tier proof; if called by a wallet with an active record, replaces it with `Tier.None`; never mints a soulbound badge).
- [`ITraderGate.sol`](contracts/contracts/ITraderGate.sol) & [`TraderGated.sol`](contracts/contracts/TraderGated.sol) — Downstream protocol interface and abstract base contract exposing `onlyTier(Tier)` and `getTier` / `hasTier` / `isVerified`.
- [`libs/AttestationParser.sol`](contracts/contracts/libs/AttestationParser.sol) — Canonical attestation hashing, strict top-level JSON string extraction, `1e8` signed decimal parsing, and 64-hex `bytes32` parsing.

---

## Owner powers

The contract owner has five administrative powers (and cannot revoke/burn already-minted badges or edit existing users' linked hashes or active expiry times):

1. **Change the verifier (`setVerifier`):** Point the registry to a different `IPrimusZKTLS` contract (for example, moving from our standalone Sepolia verifier to Primus's official one once updated, or a permissive/reverting contract if an owner key is compromised).
2. **Change exchange rules (`setExchangeConfig`):** Enable or disable an exchange (such as pausing `BINANCE` for new verifications), add new exchanges, or change the expected URL, method, body, parse path, data key, and `attConditions` for future proofs.
3. **Change tier thresholds (`setTierThresholds`):** Adjust the PnL cutoffs for Bronze, Silver, and Gold for future verifications (existing verified traders keep their current tier until renewal).
4. **Change timing windows (`setTimingConfig`):** Adjust how old a proof can be (`maxProofAge`), how far apart the PnL and ownership proofs can be (`maxPairWindow`), and how long a registration lasts (`recordDuration`) for future submissions.
5. **Transfer or give up ownership (`transferOwnership` / `renounceOwnership`):** Hand admin control to another wallet or multisig, or lock all settings permanently by renouncing ownership.

---

## Known limits

- **KYC level is public on-chain:** In V2, your verified Binance KYC level (for example `INTERMEDIATE`) is stored publicly on-chain and emitted in `TraderVerifiedV2` next to your hashed Binance account ID (`SHA256($.data.userId)`).
- **PnL proof cannot be tied to the KYC / ownership Binance account:** Primus generates one proof per HTTPS request, so the Spot PnL proof and Binance KYC (or v1 Account Ownership) proof come from two separate sessions. Both registries require both proofs within a 10-minute window (`maxPairWindow`), which deters casual abuse, but a user switching Binance logins during that window cannot be prevented on-chain without multi-URL Primus support.
- **Snapshot validity (up to 30 days):** Verified PnL reflects this month's spot PnL rate as a snapshot at proof time and remains valid for up to 30 days unless renewed or replaced (in V2, calling `registerKycOnly` replaces an active record with `Tier.None`).
- **Lost wallet key keeps its Binance account linked forever:** Once a wallet links a `SHA256($.data.userId)` hash, there is no unlink or account-recovery function—if that wallet's private key is lost, that Binance account hash stays permanently bound to the lost wallet.
- **Self-deployed verifier on Sepolia:** Primus's official Sepolia `PrimusZKTLS` (`0x3760aB354507a29a9F5c65A66C74353fd86393FA`) does not trust Primus's current production attestor signer (`0x5Ed3176045F68617B0958a61ac1868875C98C14d`) yet. Until Primus updates Sepolia, both v1 and V2 use our standalone Sepolia `PrimusZKTLS` (`0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915`), and `setVerifier` lets the owner switch back later.
- **Proofs expire after 15 minutes (`maxProofAge = 15 minutes`):** The frontend must generate both proofs in one continuous flow and submit the transaction right away.

---

## Run it yourself

1. **Install dependencies:**
   ```powershell
   npm --prefix contracts install
   npm --prefix api install
   npm --prefix frontend install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your Primus Developer Hub `PRIMUS_APP_ID` / `VITE_PRIMUS_APP_ID`, `PRIMUS_APP_SECRET`, `VITE_TEMPLATE_PNL`, `VITE_TEMPLATE_KYC_BINANCE`, `VITE_REGISTRY_ADDRESS_V2=0x013D072f198775fe7e66c7EcD08F3655A9802253`, and `VITE_REGISTRY_V2_START_BLOCK=12338650` (keep `VITE_REGISTRY_ADDRESS` / `VITE_TEMPLATE_OWNERSHIP` for v1 reference).
3. **Run local dev server** (requires Chrome with the Primus extension `>= v0.3.15` and MetaMask on Ethereum Sepolia):
   ```powershell
   npm --prefix frontend run dev
   ```
   The frontend serves the editorial landing page at `/` (or `#/`) and lazy-loads the Sepolia verification app at `#/app` (while keeping the dev-only spike page at `/?spike=1`), so the landing bundle includes no wallet, `wagmi`, or `viem` code and never initiates a wallet connection.
4. **Run tests & builds:**
   ```powershell
   npm --prefix contracts run compile
   npm --prefix contracts test
   npm --prefix contracts run typecheck
   npm --prefix api run typecheck
   npm --prefix frontend run build
   ```
